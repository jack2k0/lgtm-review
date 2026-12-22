#!/usr/bin/env python3
"""Build a private K1 metadata snapshot from Claude Code session logs.

Metadata only: no prompt text, commands, edited paths, statuses or predictions.
Python 3 standard library. Start with `python3 -I`.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import sys
import time
from datetime import datetime, timezone

sys.dont_write_bytecode = True

CUTOFFS = (
    "2026-12-18T22:33:49Z",
    "2026-12-25T22:33:49Z",
    "2027-01-01T22:33:49Z",
    "2027-01-08T22:33:49Z",
)
IDLE_MS = 30 * 60 * 1000
DAY_MS = 24 * 60 * 60 * 1000
HOUR_MS = 60 * 60 * 1000

SESSION_KEYS = ("project", "family", "id", "started", "written", "tuned", "tools", "prompts", "copied")
SNAPSHOT_KEYS = ("asOf", "capturedAt", "sessions")


def _now_ms():
    return time.time_ns() // 1_000_000


def iso_to_ms(value):
    dt = datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return int(dt.timestamp()) * 1000


CUTOFF_MS = {s: iso_to_ms(s) for s in CUTOFFS}


def parse_ts(value):
    if not isinstance(value, str) or not value:
        return None
    s = value.strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    utc = dt.astimezone(timezone.utc)
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    delta = utc - epoch
    return delta.days * 86400000 + delta.seconds * 1000 + delta.microseconds // 1000


def mtime_ms(path):
    st = os.stat(path)
    return st.st_mtime_ns // 1_000_000


def load_user_prompt_kind():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "truth.py")
    spec = importlib.util.spec_from_file_location("_k1_truth", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.user_prompt_kind


user_prompt_kind = load_user_prompt_kind()


class PrepareError(Exception):
    def __init__(self, message, stats=None):
        super().__init__(message)
        self.public = message
        self.stats = stats or {}


def empty_stats():
    return {
        "files": 0,
        "sessions": 0,
        "families": 0,
        "prompts": 0,
        "tuned": 0,
        "exclusions": 0,
        "malformed": 0,
        "lateness_h": 0,
        "sha256": "",
        "late_review": False,
    }


def print_counts(stats, stream=None):
    stream = stream or sys.stdout
    parts = [
        f"files {stats.get('files', 0)}",
        f"sessions {stats.get('sessions', 0)}",
        f"families {stats.get('families', 0)}",
        f"prompts {stats.get('prompts', 0)}",
        f"tuned {stats.get('tuned', 0)}",
        f"exclusions {stats.get('exclusions', 0)}",
        f"malformed {stats.get('malformed', 0)}",
        f"lateness {stats.get('lateness_h', 0)}h",
    ]
    digest = stats.get("sha256") or ""
    if digest:
        parts.append(f"sha256 {digest}")
    print("k1-prepare: " + ", ".join(parts), file=stream)
    print("k1-prepare: cTarget omitted (full census of stratum C)", file=stream)
    if stats.get("late_review"):
        print("k1-prepare: capture is more than 24 hours late; the preregistration asks for a review before use", file=stream)


def is_under(path, root):
    path = os.path.realpath(path)
    root = os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def in_git_checkout(path):
    cur = os.path.realpath(path)
    if not os.path.isdir(cur):
        cur = os.path.dirname(cur)
    while True:
        if os.path.lexists(os.path.join(cur, ".git")):
            return True
        parent = os.path.dirname(cur)
        if parent == cur:
            return False
        cur = parent


def refuse_out(out_path, projects_dir):
    real = os.path.realpath(os.path.abspath(out_path))
    if in_git_checkout(real):
        raise PrepareError("refused --out")
    if is_under(real, projects_dir):
        raise PrepareError("refused --out")


def write_out(out_path, payload, projects_dir):
    refuse_out(out_path, projects_dir)
    parent = os.path.dirname(os.path.abspath(out_path))
    if parent and not os.path.isdir(parent):
        raise PrepareError("refused --out")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    try:
        fd = os.open(out_path, flags, 0o600)
    except FileExistsError:
        raise PrepareError("refused --out")
    except OSError:
        raise PrepareError("refused --out")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(payload)
            fd = None
    finally:
        if fd is not None:
            os.close(fd)


def read_tuned(path):
    ids = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                s = line.split("#", 1)[0].strip()
                if s:
                    ids.append(s)
    except OSError:
        raise PrepareError("unreadable")
    return ids


def read_jsonl(path, as_of_ms, stats):
    try:
        mt = mtime_ms(path)
    except OSError:
        raise PrepareError("unreadable", stats)
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            lines = [line.rstrip("\n") for line in fh]
    except OSError:
        raise PrepareError("unreadable", stats)
    last = -1
    for i, line in enumerate(lines):
        if line.strip():
            last = i
    recs = []
    for i, line in enumerate(lines):
        if not line.strip():
            continue
        obj = None
        bad = False
        try:
            obj = json.loads(line)
        except ValueError:
            bad = True
        if not bad and not isinstance(obj, dict):
            bad = True
        if bad:
            active = mt > as_of_ms - IDLE_MS
            if active and i == last:
                stats["malformed"] += 1
                continue
            raise PrepareError("malformed line", stats)
        recs.append(obj)
    return recs, mt


def collect_tools(recs, tools):
    for o in recs:
        if o.get("type") != "assistant":
            continue
        content = (o.get("message") or {}).get("content") if isinstance(o.get("message"), dict) else None
        if not isinstance(content, list):
            continue
        for b in content:
            if not isinstance(b, dict) or b.get("type") != "tool_use":
                continue
            name = b.get("name")
            if isinstance(name, str) and name.strip() and name not in tools:
                tools.append(name)


def collect_prompts(recs):
    prompts = []
    seen = set()
    for o in recs:
        msg = o.get("message")
        if not isinstance(msg, dict):
            continue
        ok, _slash = user_prompt_kind(o)
        if not ok:
            continue
        uid = o.get("uuid")
        if not isinstance(uid, str) or not uid.strip():
            raise PrepareError("missing prompt id")
        if uid in seen:
            continue
        seen.add(uid)
        prompts.append(uid)
    return prompts


def timestamps(recs):
    out = []
    for o in recs:
        ms = parse_ts(o.get("timestamp"))
        if ms is not None:
            out.append(ms)
    return out


def scan_subagents(session_dir, as_of_ms, stats):
    subdir = os.path.join(session_dir, "subagents")
    try:
        exists = os.path.isdir(subdir)
    except OSError:
        raise PrepareError("unreadable", stats)
    if not exists:
        return [], []
    try:
        entries = list(os.scandir(subdir))
    except OSError:
        raise PrepareError("unreadable", stats)
    recs_all = []
    mtimes = []
    for ent in sorted(entries, key=lambda e: e.name):
        try:
            is_file = ent.is_file(follow_symlinks=True)
        except OSError:
            raise PrepareError("unreadable", stats)
        if not is_file or not ent.name.endswith(".jsonl") or not ent.name.startswith("agent-"):
            continue
        stats["files"] += 1
        recs, mt = read_jsonl(ent.path, as_of_ms, stats)
        recs_all.extend(recs)
        mtimes.append(mt)
    return recs_all, mtimes


def discover(projects_dir, as_of_ms, stats):
    try:
        entries = list(os.scandir(projects_dir))
    except OSError:
        raise PrepareError("unreadable", stats)
    found = []
    seen_ids = set()
    for ent in sorted(entries, key=lambda e: e.name):
        try:
            is_dir = ent.is_dir(follow_symlinks=True)
        except OSError:
            raise PrepareError("unreadable", stats)
        if not is_dir:
            continue
        project = ent.name
        try:
            files = list(os.scandir(ent.path))
        except OSError:
            raise PrepareError("unreadable", stats)
        for f in sorted(files, key=lambda e: e.name):
            try:
                is_file = f.is_file(follow_symlinks=True)
            except OSError:
                raise PrepareError("unreadable", stats)
            if not is_file or not f.name.endswith(".jsonl") or f.name.startswith("."):
                continue
            sid = f.name[: -len(".jsonl")]
            if sid in seen_ids:
                raise PrepareError("duplicate session", stats)
            seen_ids.add(sid)
            stats["files"] += 1
            recs, mt = read_jsonl(f.path, as_of_ms, stats)
            sub_recs, sub_mts = scan_subagents(os.path.join(ent.path, sid), as_of_ms, stats)
            found.append(
                {
                    "project": project,
                    "id": sid,
                    "recs": recs,
                    "sub_recs": sub_recs,
                    "mtimes": [mt, *sub_mts],
                }
            )
    return found


def ownership_ranks(sessions):
    sets = {s["id"]: set(s["prompts"]) for s in sessions}
    by_start = sorted(sessions, key=lambda s: (s["started"], s["id"]))
    ranks = {}
    i = 0
    while i < len(by_start):
        j = i + 1
        while j < len(by_start) and by_start[j]["started"] == by_start[i]["started"]:
            j += 1
        rest = by_start[i:j]
        while rest:
            idx = next(
                k
                for k, c in enumerate(rest)
                if not any(o is not c and sets[o["id"]] < sets[c["id"]] for o in rest)
            )
            pick = rest.pop(idx)
            if pick["id"] not in ranks:
                ranks[pick["id"]] = len(ranks)
        i = j
    return ranks


class UnionFind:
    def __init__(self, ids):
        self.parent = {i: i for i in ids}

    def find(self, x):
        p = self.parent
        while p[x] != x:
            p[x] = p[p[x]]
            x = p[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def assign_families(sessions):
    uf = UnionFind([s["id"] for s in sessions])
    owners = {}
    for s in sessions:
        for u in s["prompts"]:
            prev = owners.get(u)
            if prev is None:
                owners[u] = s["id"]
            else:
                uf.union(prev, s["id"])
    ranks = ownership_ranks(sessions)
    groups = {}
    for s in sessions:
        groups.setdefault(uf.find(s["id"]), []).append(s)
    for members in groups.values():
        members.sort(key=lambda s: ranks[s["id"]])
        root = members[0]
        seen = set()
        for s in members:
            s["family"] = root["id"]
            s["project"] = root["project"]
            s["copied"] = [u for u in s["prompts"] if u in seen]
            seen.update(s["prompts"])
    return len(groups)


def build(projects_dir, as_of_ms, tuned_ids, now_ms=None):
    stats = empty_stats()
    found = discover(projects_dir, as_of_ms, stats)
    sessions = []
    discovered_ids = {row["id"] for row in found}
    unknown = [i for i in tuned_ids if i not in discovered_ids]
    if unknown:
        raise PrepareError("unknown tuned id", stats)
    tuned_set = set(tuned_ids)
    for row in found:
        try:
            prompts = collect_prompts(row["recs"])
        except PrepareError as e:
            e.stats = stats
            raise
        tools = []
        collect_tools(row["recs"], tools)
        collect_tools(row["sub_recs"], tools)
        ts_main = timestamps(row["recs"])
        ts_all = ts_main + timestamps(row["sub_recs"])
        if not prompts:
            stats["exclusions"] += 1
            continue
        if not ts_main:
            raise PrepareError("missing timestamp", stats)
        started = min(ts_main)
        written = max(ts_all + row["mtimes"])
        sessions.append(
            {
                "project": row["project"],
                "id": row["id"],
                "started": started,
                "written": written,
                "tuned": row["id"] in tuned_set,
                "tools": tools,
                "prompts": prompts,
            }
        )
    nfam = assign_families(sessions) if sessions else 0
    # After the last read: a session written during the scan is still before the capture.
    captured_at = now_ms if now_ms is not None else _now_ms()
    for s in sessions:
        if s["written"] > captured_at:
            raise PrepareError("written after capture", stats)
    stats["sessions"] = len(sessions)
    stats["families"] = nfam
    stats["prompts"] = sum(len(s["prompts"]) for s in sessions)
    stats["tuned"] = sum(1 for s in sessions if s["tuned"])
    lateness = captured_at - as_of_ms
    stats["lateness_h"] = lateness // HOUR_MS
    stats["late_review"] = lateness > DAY_MS
    snapshot = {
        "asOf": as_of_ms,
        "capturedAt": captured_at,
        "sessions": [
            {k: s[k] for k in SESSION_KEYS}
            for s in sorted(sessions, key=lambda x: (x["project"], x["id"]))
        ],
    }
    return snapshot, stats


def parse_args(argv):
    ap = argparse.ArgumentParser(description="Build a private K1 metadata snapshot.")
    ap.add_argument("--as-of", required=True)
    ap.add_argument("--tuned", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument(
        "--projects-dir",
        default=os.path.join(os.path.expanduser("~"), ".claude", "projects"),
    )
    return ap.parse_args(argv)


def run(args, now_ms=None):
    stats = empty_stats()
    if args.as_of not in CUTOFF_MS:
        raise PrepareError("unregistered cutoff", stats)
    as_of_ms = CUTOFF_MS[args.as_of]
    clock = now_ms if now_ms is not None else _now_ms()
    if as_of_ms > clock:
        raise PrepareError("cutoff is in the future", stats)
    tuned_ids = read_tuned(args.tuned)
    refuse_out(args.out, args.projects_dir)
    snapshot, stats = build(args.projects_dir, as_of_ms, tuned_ids, now_ms)
    payload = json.dumps(snapshot, sort_keys=True, separators=(",", ":")) + "\n"
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    stats["sha256"] = digest
    write_out(args.out, payload, args.projects_dir)
    return snapshot, stats


def main(argv=None, now_ms=None):
    argv = sys.argv[1:] if argv is None else argv
    try:
        args = parse_args(argv)
    except SystemExit as e:
        return int(e.code) if isinstance(e.code, int) else 1
    try:
        _snapshot, stats = run(args, now_ms=now_ms)
    except PrepareError as e:
        print(e.public, file=sys.stderr)
        print_counts(e.stats or empty_stats(), stream=sys.stderr)
        return 1
    print_counts(stats, stream=sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
