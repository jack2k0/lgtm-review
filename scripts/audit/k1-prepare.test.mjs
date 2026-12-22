// Self-test of k1-prepare.py on synthetic logs (no real sessions).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { draw, start, week } from "../k1-sample.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, "k1-prepare.py");
const CUTOFF1 = "2026-12-18T22:33:49Z";
const CUTOFF2 = "2026-12-25T22:33:49Z";
const CUTOFF4 = "2027-01-08T22:33:49Z";
const AS_OF1 = start + week;
const AS_OF2 = start + 2 * week;
const AS_OF4 = start + 4 * week;
const IDLE = 1_800_000;
const DAY = 86_400_000;
const ENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };

const PROJ_A = "proj-alpha-k1";
const PROJ_B = "proj-beta-k1";
const SID_SOURCE = "sess-source-zzzz";
const SID_FORK = "sess-fork-aaaa";
const SID_CHAIN = "sess-chain-bbbb";
const SID_AGENT = "sess-agent-cccc";
const SID_TUNED = "sess-tuned-dddd";
const SID_HIST = "sess-hist-eeee";
const SID_ACTIVE = "sess-active-ffff";
const SID_EMPTY = "sess-empty-gggg";
const SID_SOLO = "sess-solo-hhhh";
const UUID_ROOT = "prompt-uuid-root-k1";
const UUID_NEW = "prompt-uuid-new-k1";
const UUID_CHAIN = "prompt-uuid-chain-k1";
const UUID_AGENT = "prompt-uuid-agent-k1";
const UUID_TUNED = "prompt-uuid-tuned-k1";
const UUID_SOLO = "prompt-uuid-solo-k1";
const UUID_HIST = "prompt-uuid-hist-k1";
const UUID_ACTIVE = "prompt-uuid-active-k1";
const PROMPT_TEXT = "secret-prompt-text-k1";
const TS_WINDOW = "2026-12-12T00:00:00Z";
const TS_WINDOW_MS = Date.parse(TS_WINDOW);
const TS_IDLE = "2026-12-18T22:00:00Z";
const TS_IDLE_MS = Date.parse(TS_IDLE);
const TS_HIST = "2026-12-01T00:00:00Z";
const FORBIDDEN = [
  PROJ_A,
  PROJ_B,
  SID_SOURCE,
  SID_FORK,
  SID_CHAIN,
  SID_AGENT,
  SID_TUNED,
  SID_HIST,
  SID_ACTIVE,
  SID_EMPTY,
  SID_SOLO,
  UUID_ROOT,
  UUID_NEW,
  UUID_CHAIN,
  UUID_AGENT,
  UUID_TUNED,
  UUID_SOLO,
  UUID_HIST,
  UUID_ACTIVE,
  PROMPT_TEXT,
  "/work/repo-k1",
];

function tmp() {
  return mkdtempSync(join(tmpdir(), "k1-prepare-"));
}

function touch(path, ms) {
  const sec = ms / 1000;
  utimesSync(path, sec, sec);
}

function rec(extra) {
  return {
    type: "user",
    message: { role: "user", content: PROMPT_TEXT },
    origin: { kind: "human" },
    uuid: UUID_SOLO,
    timestamp: TS_WINDOW,
    cwd: "/work/repo-k1",
    ...extra,
  };
}

function tool(name, extra = {}) {
  return {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: extra.id ?? "toolu_k1", name, input: extra.input ?? {} }],
    },
    uuid: extra.uuid ?? `tool-${name}-k1`,
    timestamp: extra.timestamp ?? TS_IDLE,
    cwd: "/work/repo-k1",
  };
}

function writeJsonl(path, records, mtimeMs) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""));
  if (mtimeMs != null) touch(path, mtimeMs);
}

function sessionPath(root, project, id) {
  return join(root, project, `${id}.jsonl`);
}

function writeSession(root, project, id, records, mtimeMs = TS_IDLE_MS) {
  writeJsonl(sessionPath(root, project, id), records, mtimeMs);
}

function writeSubagent(root, project, id, agent, records, mtimeMs = TS_IDLE_MS) {
  const path = join(root, project, id, "subagents", `agent-${agent}.jsonl`);
  writeJsonl(path, records, mtimeMs);
}

function writeTuned(dir, lines) {
  const path = join(dir, "tuned.txt");
  writeFileSync(path, lines);
  return path;
}

function loadPrepare() {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("k1prepare", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
argv = sys.argv[2:-1]
now = int(sys.argv[-1])
sys.exit(mod.main(argv, now_ms=now))
`;
  return code;
}

function spawnPrepare({ args, nowMs, cwd }) {
  const pyArgs = nowMs == null
    ? ["-I", SCRIPT, ...args]
    : ["-I", "-c", loadPrepare(), SCRIPT, ...args, String(nowMs)];
  return spawnSync("python3", pyArgs, { encoding: "utf8", env: ENV, cwd });
}

function assertPrivate(r, extraForbidden = []) {
  const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  for (const s of [...FORBIDDEN, ...extraForbidden]) {
    assert.equal(text.includes(s), false, `leaked ${s}`);
  }
}

function snapshotKeys(obj) {
  return Object.keys(obj).sort();
}

function readSnap(out) {
  return JSON.parse(readFileSync(out, "utf8"));
}

function baseProjects(root) {
  writeSession(root, PROJ_A, SID_SOURCE, [
    rec({ uuid: UUID_ROOT, timestamp: TS_WINDOW }),
    tool("Read", { timestamp: TS_IDLE }),
  ]);
  writeSession(root, PROJ_B, SID_FORK, [
    rec({ uuid: UUID_ROOT, timestamp: TS_WINDOW }),
    rec({ uuid: UUID_NEW, timestamp: TS_WINDOW }),
    tool("Edit", { timestamp: TS_IDLE, input: { file_path: "/work/repo-k1/src/a.ts" } }),
  ]);
  writeSession(root, PROJ_A, SID_CHAIN, [
    rec({ uuid: UUID_ROOT, timestamp: TS_WINDOW }),
    rec({ uuid: UUID_NEW, timestamp: TS_WINDOW }),
    rec({ uuid: UUID_CHAIN, timestamp: "2026-12-13T00:00:00Z" }),
    tool("Bash", { timestamp: TS_IDLE }),
  ]);
  writeSession(root, PROJ_A, SID_AGENT, [
    rec({ uuid: UUID_AGENT, timestamp: TS_WINDOW }),
    tool("Read", { timestamp: TS_IDLE }),
  ]);
  writeSubagent(root, PROJ_A, SID_AGENT, "only", [
    tool("Agent", { timestamp: TS_IDLE, id: "toolu_agent_only" }),
  ]);
  writeSession(root, PROJ_A, SID_TUNED, [
    rec({ uuid: UUID_TUNED, timestamp: TS_WINDOW }),
  ]);
  writeSession(root, PROJ_A, SID_HIST, [
    rec({ uuid: UUID_HIST, timestamp: TS_HIST }),
    rec({ uuid: UUID_SOLO, timestamp: TS_WINDOW }),
  ]);
  writeSession(root, PROJ_B, SID_SOLO, [
    rec({ uuid: UUID_SOLO, timestamp: TS_WINDOW }),
  ]);
  writeSession(root, PROJ_A, SID_EMPTY, [], TS_IDLE_MS);
  writeJsonl(sessionPath(root, PROJ_A, "sess-noprompt-iiii"), [tool("Read", { timestamp: TS_IDLE })], TS_IDLE_MS);
}

test("fork chain, copied prompts, Agent in subagent, tuned, historical relative, empty session; draw() keeps the source", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    baseProjects(projects);
    const tuned = writeTuned(dir, `# comment\n${SID_TUNED}\n`);
    const out = join(dir, "snapshot.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 3_600_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assertPrivate(r, [projects, out, dir]);
    assert.match(r.stdout, /cTarget omitted \(full census of stratum C\)/);
    assert.doesNotMatch(r.stdout, /more than 24 hours late/);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const snap = readSnap(out);
    assert.deepEqual(snapshotKeys(snap), ["asOf", "capturedAt", "sessions"]);
    assert.equal(snap.asOf, AS_OF1);
    assert.equal(snap.capturedAt, AS_OF1 + 3_600_000);
    assert.equal("cTarget" in snap, false);
    for (const s of snap.sessions) {
      assert.deepEqual(snapshotKeys(s), [...["copied", "family", "id", "project", "prompts", "started", "tools", "tuned", "written"]]);
    }
    const byId = Object.fromEntries(snap.sessions.map((s) => [s.id, s]));
    assert.equal(byId[SID_SOURCE].family, SID_SOURCE);
    assert.equal(byId[SID_FORK].family, SID_SOURCE);
    assert.equal(byId[SID_CHAIN].family, SID_SOURCE);
    assert.equal(byId[SID_FORK].project, PROJ_A);
    assert.equal(byId[SID_CHAIN].project, PROJ_A);
    assert.deepEqual(byId[SID_FORK].copied, [UUID_ROOT]);
    assert.deepEqual(byId[SID_CHAIN].copied, [UUID_ROOT, UUID_NEW]);
    assert.deepEqual(byId[SID_SOURCE].copied, []);
    assert.equal(byId[SID_SOURCE].started, TS_WINDOW_MS);
    assert.ok(byId[SID_AGENT].tools.includes("Agent"));
    assert.equal(byId[SID_AGENT].tools.includes("Agent"), true);
    assert.equal(byId[SID_TUNED].tuned, true);
    assert.equal(byId[SID_SOURCE].tuned, false);
    assert.equal(byId[SID_HIST].started, Date.parse(TS_HIST));
    assert.equal(byId[SID_SOLO].family, SID_HIST);
    assert.equal(byId[SID_EMPTY], undefined);
    assert.equal(byId["sess-noprompt-iiii"], undefined);
    assert.match(r.stdout, /exclusions 2/);
    const drawn = draw(snap);
    assert.deepEqual(drawn.aggregate.counts, {
      A: { families: 1, prompts: 3, sampledFamilies: 1, sampledPrompts: 3 },
      C: { families: 1, prompts: 1, sampledFamilies: 1, sampledPrompts: 1 },
    });
    const sampled = [...drawn.selected.A, ...drawn.selected.C].flatMap((g) => g.members);
    for (const out of [SID_TUNED, SID_HIST, SID_SOLO]) assert.equal(sampled.includes(out), false);
    const forkFamily = drawn.selected.A.find((g) => g.members.includes(SID_SOURCE));
    assert.ok(forkFamily);
    assert.deepEqual(forkFamily.originals.find((row) => row[0] === UUID_ROOT), [UUID_ROOT, SID_SOURCE]);
    const agentFamily = drawn.selected.C.find((g) => g.members.includes(SID_AGENT));
    assert.ok(agentFamily);
    assert.deepEqual(agentFamily.originals, [[UUID_AGENT, SID_AGENT]]);
    const sourceOriginal = snap.sessions.find((s) => s.id === SID_SOURCE);
    const fork = { ...byId[SID_FORK] };
    const src = { ...sourceOriginal };
    const isolated = draw({
      asOf: AS_OF1,
      capturedAt: snap.capturedAt,
      sessions: [fork, src],
    });
    assert.deepEqual(
      isolated.selected.A[0].originals.find((row) => row[0] === UUID_ROOT),
      [UUID_ROOT, SID_SOURCE],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown tuned id exits 1 and writes nothing", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = writeTuned(dir, "no-such-tuned-id\n");
    const out = join(dir, "snapshot.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assertPrivate(r, ["no-such-tuned-id"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("active session is captured and draw() drops its family", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec({ uuid: UUID_SOLO, timestamp: TS_WINDOW })]);
    writeSession(projects, PROJ_A, SID_ACTIVE, [
      rec({ uuid: UUID_ACTIVE, timestamp: TS_WINDOW }),
      rec({ uuid: UUID_ACTIVE + "-late", timestamp: "2026-12-18T22:30:00Z" }),
    ], AS_OF1 - 60_000);
    writeSession(projects, PROJ_A, SID_SOURCE, [rec({ uuid: UUID_ROOT, timestamp: TS_WINDOW })], AS_OF1 + 500);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snapshot.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 0, r.stderr);
    const snap = readSnap(out);
    const byId = Object.fromEntries(snap.sessions.map((s) => [s.id, s]));
    assert.ok(byId[SID_ACTIVE].written > AS_OF1 - IDLE);
    assert.ok(byId[SID_SOURCE].written > snap.asOf);
    assert.ok(byId[SID_SOURCE].written <= snap.capturedAt);
    const drawn = draw(snap);
    assert.equal(drawn.selected.A.some((g) => g.members.includes(SID_SOURCE)), false);
    assert.equal(drawn.selected.A.some((g) => g.members.includes(SID_ACTIVE)), false);
    assert.equal(drawn.selected.A.some((g) => g.members.includes(SID_SOLO)), true);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repeated session id exits 1 and writes nothing", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    writeSession(projects, PROJ_B, SID_SOLO, [rec({ uuid: UUID_NEW })]);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snapshot.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed last line of an active file is counted; malformed middle line stops", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    const lastPath = sessionPath(projects, PROJ_A, SID_SOLO);
    mkdirSync(dirname(lastPath), { recursive: true });
    writeFileSync(lastPath, `${JSON.stringify(rec())}\n{not-json\n`);
    touch(lastPath, AS_OF1 - 60_000);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "ok.json");
    const ok = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /malformed 1/);
    assertPrivate(ok, [projects, out]);

    const mid = sessionPath(projects, PROJ_A, SID_SOURCE);
    writeFileSync(mid, `${JSON.stringify(rec({ uuid: UUID_ROOT }))}\n{not-json\n${JSON.stringify(rec({ uuid: UUID_NEW }))}\n`);
    touch(mid, AS_OF1 - 60_000);
    const out2 = join(dir, "fail.json");
    const bad = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out2, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(bad.status, 1);
    assert.equal(existsSync(out2), false);
    assertPrivate(bad, [projects, out2]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file mode 0600, no overwrite, refusal inside a checkout", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const ok = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const again = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(again.status, 1);
    const inRepo = join(here, "must-not-write-k1.json");
    const repo = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", inRepo, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(repo.status, 1);
    assert.equal(existsSync(inRepo), false);
    assertPrivate(ok, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unregistered cutoff exits 1", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", "2026-12-19T22:33:49Z", "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refusal of --out inside the projects directory and through a symlink", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = writeTuned(dir, "");
    const inside = join(projects, "inside.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", inside, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(inside), false);
    const link = join(dir, "proj-link");
    symlinkSync(projects, link);
    const via = join(link, "via.json");
    const r2 = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", via, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r2.status, 1);
    assert.equal(existsSync(via), false);
    const checkoutLink = join(dir, "repo-link");
    symlinkSync(join(here, "..", ".."), checkoutLink);
    const viaRepo = join(checkoutLink, "via-repo.json");
    const r3 = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", viaRepo, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r3.status, 1);
    assert.equal(existsSync(viaRepo), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unreadable file exits 1 and writes nothing", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const locked = sessionPath(projects, PROJ_A, SID_SOLO);
    chmodSync(locked, 0);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    try {
      const r = spawnPrepare({
        args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
        nowMs: AS_OF1 + 1000,
      });
      assert.equal(r.status, 1);
      assert.equal(existsSync(out), false);
      assertPrivate(r, [projects, out, locked]);
    } finally {
      chmodSync(locked, 0o600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prompts without a timestamp stop the run", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec({ timestamp: undefined })]);
    const path = sessionPath(projects, PROJ_A, SID_SOLO);
    writeFileSync(path, `${JSON.stringify({ type: "user", message: { role: "user", content: PROMPT_TEXT }, origin: { kind: "human" }, uuid: UUID_SOLO })}\n`);
    touch(path, TS_IDLE_MS);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session without prompts is excluded and counted", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    writeSession(projects, PROJ_A, SID_EMPTY, []);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 0, r.stderr);
    const snap = readSnap(out);
    assert.equal(snap.sessions.length, 1);
    assert.equal(snap.sessions[0].id, SID_SOLO);
    assert.match(r.stdout, /exclusions 1/);
    draw(snap);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("internal now_ms covers a future cutoff and both sides of the 24-hour limit", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()], TS_IDLE_MS);
    const tuned = writeTuned(dir, "");
    const futureOut = join(dir, "future.json");
    const tooSoon = spawnPrepare({
      args: ["--as-of", CUTOFF4, "--tuned", tuned, "--out", futureOut, "--projects-dir", projects],
      nowMs: AS_OF4 - 1,
    });
    assert.equal(tooSoon.status, 1);
    assert.equal(existsSync(futureOut), false);

    const okFuture = spawnPrepare({
      args: ["--as-of", CUTOFF2, "--tuned", tuned, "--out", join(dir, "c2.json"), "--projects-dir", projects],
      nowMs: AS_OF2,
    });
    assert.equal(okFuture.status, 0, okFuture.stderr);
    assert.doesNotMatch(okFuture.stdout, /more than 24 hours late/);

    const at24 = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", join(dir, "at24.json"), "--projects-dir", projects],
      nowMs: AS_OF1 + DAY,
    });
    assert.equal(at24.status, 0, at24.stderr);
    assert.doesNotMatch(at24.stdout, /more than 24 hours late/);
    assert.match(at24.stdout, /lateness 24h/);

    const over24 = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", join(dir, "over24.json"), "--projects-dir", projects],
      nowMs: AS_OF1 + DAY + 1,
    });
    assert.equal(over24.status, 0, over24.stderr);
    assert.match(over24.stdout, /more than 24 hours late; the preregistration asks for a review before use/);
    assertPrivate(okFuture);
    assertPrivate(at24);
    assertPrivate(over24);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a human prompt without a uuid stops the run", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [{
      type: "user",
      message: { role: "user", content: PROMPT_TEXT },
      origin: { kind: "human" },
      timestamp: TS_WINDOW,
    }]);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("written later than capturedAt stops the run", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()], AS_OF1 + 50_000);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assertPrivate(r, [projects, out]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capturedAt is read after the last file, so a session written during the scan is kept", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()], AS_OF1 + 50_000);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const code = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("k1prepare", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
clock = [int(sys.argv[2])]
mod._now_ms = lambda: clock[0]
read = mod.discover
def discover(*a):
    found = read(*a)
    clock[0] += 60000
    return found
mod.discover = discover
sys.exit(mod.main(sys.argv[3:]))
`;
    const r = spawnSync(
      "python3",
      ["-I", "-c", code, SCRIPT, String(AS_OF1 + 1000), "--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects],
      { encoding: "utf8", env: ENV },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readSnap(out).capturedAt, AS_OF1 + 61_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI with python3 -I and empty tuned file; snapshot has no extra keys", () => {
  const dir = tmp();
  try {
    const projects = join(dir, "projects");
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = writeTuned(dir, "");
    const out = join(dir, "snap.json");
    const r = spawnSync("python3", ["-I", SCRIPT, "--as-of", CUTOFF1, "--tuned", tuned, "--out", out, "--projects-dir", projects], { encoding: "utf8", env: ENV });
    assert.equal(r.status, 0, r.stderr);
    const snap = readSnap(out);
    assert.deepEqual(snapshotKeys(snap), ["asOf", "capturedAt", "sessions"]);
    assert.ok(snap.capturedAt >= snap.asOf);
    draw(snap);
    assertPrivate(r, [projects, out, dir]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function withTmp(fn) {
  const dir = tmp();
  try {
    fn(dir, join(dir, "projects"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Always passes --projects-dir, so no run can fall back to the default directory.
function prepare(dir, projects, { tuned = "", out = join(dir, "snap.json") } = {}) {
  const r = spawnPrepare({
    args: ["--as-of", CUTOFF1, "--tuned", writeTuned(dir, tuned), "--out", out, "--projects-dir", projects],
    nowMs: AS_OF1 + 1000,
  });
  return { ...r, out };
}

function assertStops(r, message) {
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.split("\n")[0], message);
  assert.match(r.stderr, /^k1-prepare: files /m);
  assert.equal(r.stderr.includes("Traceback"), false, r.stderr);
  assert.equal(existsSync(r.out), false);
  assertPrivate(r, [r.out, dirname(r.out)]);
}

test("--out with symlink/.. cannot reach a checkout or the projects directory", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "sub"));
    mkdirSync(join(dir, "safe"));
    symlinkSync(join(repo, "sub"), join(dir, "safe", "to-repo"));
    symlinkSync(join(projects, PROJ_A), join(dir, "safe", "to-projects"));
    for (const [link, target] of [["to-repo", repo], ["to-projects", projects]]) {
      // String concatenation: join() would collapse ".." before the script sees it.
      const r = prepare(dir, projects, { out: `${dir}/safe/${link}/../leak.json` });
      assert.equal(r.status, 1, r.stderr);
      assert.equal(existsSync(join(target, "leak.json")), false);
    }
  });
});

test("--out that is a dangling symlink is refused", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const out = join(dir, "link.json");
    symlinkSync(join(dir, "target.json"), out);
    const r = prepare(dir, projects, { out });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(existsSync(join(dir, "target.json")), false);
  });
});

test("a different letter case does not hide the projects directory from the --out check", (t) => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const upper = projects.toUpperCase();
    const other = join(dirname(projects), upper.slice(upper.lastIndexOf("/") + 1));
    if (!existsSync(other)) return t.skip("case-sensitive file system");
    const out = join(other, "snap.json");
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", writeTuned(dir, ""), "--out", out, "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
  });
});

test("an --out path that ends with a slash is refused", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const r = spawnPrepare({
      args: ["--as-of", CUTOFF1, "--tuned", writeTuned(dir, ""), "--out", join(dir, "snap.json") + "/", "--projects-dir", projects],
      nowMs: AS_OF1 + 1000,
    });
    assert.equal(r.status, 1);
    assert.equal(existsSync(join(dir, "snap.json")), false);
  });
});

test("is_under is right for root /", () => {
  const code = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("k1prepare", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
assert mod.is_under("/a/b", "/")
assert mod.is_under("/a", "/a")
assert not mod.is_under("/ab", "/a")
`;
  const r = spawnSync("python3", ["-I", "-c", code, SCRIPT], { encoding: "utf8", env: ENV });
  assert.equal(r.status, 0, r.stderr);
});

for (const locked of [[SID_SOLO], [SID_SOLO, "subagents"]]) {
  test(`unreadable ${locked.length === 1 ? "session" : "subagents"} directory stops the run`, () => {
    withTmp((dir, projects) => {
      writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
      writeSubagent(projects, PROJ_A, SID_SOLO, "a", [tool("Agent")]);
      const path = join(projects, PROJ_A, ...locked);
      chmodSync(path, 0);
      try {
        assertStops(prepare(dir, projects), "unreadable");
      } finally {
        chmodSync(path, 0o700);
      }
    });
  });
}

for (const [what, parts] of [
  ["project", ["proj-broken-k1"]],
  ["session file", [PROJ_A, "sess-broken.jsonl"]],
  ["session directory", [PROJ_A, SID_SOLO]],
  ["subagents directory", [PROJ_A, SID_SOLO, "subagents"]],
  ["subagent file", [PROJ_A, SID_SOLO, "subagents", "agent-broken.jsonl"]],
]) {
  test(`dangling ${what} symlink stops the run`, () => {
    withTmp((dir, projects) => {
      writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
      const link = join(projects, ...parts);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(join(dir, "nowhere"), link);
      assertStops(prepare(dir, projects), "unreadable");
    });
  });
}

test("dangling symlinks with non-matching names are ignored", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    writeSubagent(projects, PROJ_A, SID_SOLO, "a", [tool("Agent")]);
    for (const parts of [["notes.txt"], [SID_SOLO, "subagents", "other.jsonl"], [SID_SOLO, "subagents", "agent-a.meta"]]) {
      symlinkSync(join(dir, "nowhere"), join(projects, PROJ_A, ...parts));
    }
    const r = prepare(dir, projects);
    assert.equal(r.status, 0, r.stderr);
  });
});

for (const [what, record] of [
  ["null text block", rec({ message: { role: "user", content: [{ type: "text", text: null }] } })],
  ["out-of-range timestamp", rec({ timestamp: "0001-01-01T00:00:00+05:00" })],
]) {
  test(`${what} ends cleanly`, () => {
    withTmp((dir, projects) => {
      writeSession(projects, PROJ_A, SID_SOLO, [record]);
      assertStops(prepare(dir, projects), "unexpected error");
    });
  });
}

test("a failed write ends cleanly and leaves no partial file", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const out = join(dir, "snap.json");
    const code = `
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("k1prepare", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
def full(*a):
    raise OSError(28, "No space left on device", sys.argv[2])
os.fchmod = full
sys.exit(mod.main(sys.argv[3:], now_ms=${AS_OF1 + 1000}))
`;
    const r = spawnSync(
      "python3",
      ["-I", "-c", code, SCRIPT, out, "--as-of", CUTOFF1, "--tuned", writeTuned(dir, ""), "--out", out, "--projects-dir", projects],
      { encoding: "utf8", env: ENV },
    );
    assertStops({ ...r, out }, "unexpected error");
    assert.doesNotMatch(r.stderr, /sha256/);
  });
});

for (const [what, record] of [
  ["prompt id", rec({ uuid: "u-BAD" })],
  ["tool name", tool("AgentBAD", { uuid: "tool-utf8-k1" })],
]) {
  test(`invalid UTF-8 in a ${what} is a malformed line`, () => {
    withTmp((dir, projects) => {
      const path = sessionPath(projects, PROJ_A, SID_SOLO);
      mkdirSync(dirname(path), { recursive: true });
      const [head, tail] = JSON.stringify(record).split("BAD");
      const bad = Buffer.concat([Buffer.from(head), Buffer.from([0xff, 0xfe]), Buffer.from(`${tail}\n`)]);
      writeFileSync(path, Buffer.concat([bad, Buffer.from(`${JSON.stringify(rec())}\n`)]));
      touch(path, TS_IDLE_MS);
      assertStops(prepare(dir, projects), "malformed line");

      writeFileSync(path, Buffer.concat([Buffer.from(`${JSON.stringify(rec())}\n`), bad]));
      touch(path, AS_OF1 - 60_000);
      const r = prepare(dir, projects);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /malformed 1/);
    });
  });
}

test("invalid UTF-8 in --tuned stops the run", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
    const tuned = Buffer.concat([Buffer.from(`${SID_SOLO} # `), Buffer.from([0xff, 0xfe, 0x0a])]);
    assertStops(prepare(dir, projects, { tuned }), "unreadable");
  });
});

test("--tuned is split on every line boundary", () => {
  for (const sep of ["\n", "\r", "\r\n", "\v", "\f", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029"]) {
    withTmp((dir, projects) => {
      writeSession(projects, PROJ_A, SID_SOLO, [rec()]);
      const r = prepare(dir, projects, { tuned: `# note${sep}${SID_SOLO}\n` });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readSnap(r.out).sessions[0].tuned, true, `separator ${JSON.stringify(sep)}`);
    });
  }
});

test("a tuned id with inner whitespace or control characters is rejected", () => {
  for (const id of ["sess k1", "sess\tk1", "sess\x1fk1", "sess\x7fk1", "sess\xa0k1"]) {
    withTmp((dir, projects) => {
      writeSession(projects, PROJ_A, id, [rec()]);
      assertStops(prepare(dir, projects, { tuned: `${id}\n` }), "invalid tuned id");
    });
  }
});

for (const [what, project, id, uuid] of [
  ["blank project name", "   ", SID_SOLO, UUID_SOLO],
  ["BOM-only project name", "\ufeff", SID_SOLO, UUID_SOLO],
  ["blank session id", PROJ_A, "   ", UUID_SOLO],
  ["BOM-only session id", PROJ_A, "\ufeff", UUID_SOLO],
  ["BOM-only prompt id", PROJ_A, SID_SOLO, "\ufeff"],
]) {
  test(`${what} stops the run`, () => {
    withTmp((dir, projects) => {
      writeSession(projects, project, id, [rec({ uuid })]);
      assertStops(prepare(dir, projects), uuid === UUID_SOLO ? "blank name" : "missing prompt id");
    });
  });
}

test("blank and BOM-only tool names are left out; what draw() accepts is kept", () => {
  withTmp((dir, projects) => {
    writeSession(projects, PROJ_A, SID_SOLO, [rec({ uuid: "\x85" }), tool("   "), tool("\ufeff"), tool("\x85")]);
    const r = prepare(dir, projects);
    assert.equal(r.status, 0, r.stderr);
    const snap = readSnap(r.out);
    assert.deepEqual(snap.sessions[0].prompts, ["\x85"]);
    assert.deepEqual(snap.sessions[0].tools, ["\x85"]);
    draw(snap);
  });
});
