import { ok } from "node:assert/strict";
import { createReadStream, appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { lstat, mkdir, rename, rmdir, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, test, vi } from "vitest";
import { archiveDirFor, archiveSessions, defaultArchiveRoot } from "./archive.js";
import { discoverAllSessions, discoverRootSessions } from "./discover.js";
import { analyzeFile } from "./read.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});

vi.mock("node:timers/promises", async (importOriginal) => {
  const timers = await importOriginal<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat), mkdir: vi.fn(fs.mkdir), rename: vi.fn(fs.rename), rmdir: vi.fn(fs.rmdir) };
});

function withTmp<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "lgtm-archive-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("defaultArchiveRoot", () => {
  test("uses env var when set and non-empty", () => {
    expect(defaultArchiveRoot({ LGTM_REVIEW_ARCHIVE: "/custom/archive" })).toBe("/custom/archive");
  });

  test("falls back when env var is missing or empty", () => {
    const expected = join(homedir(), ".lgtm-review", "archive");
    expect(defaultArchiveRoot({})).toBe(expected);
    expect(defaultArchiveRoot({ LGTM_REVIEW_ARCHIVE: "" })).toBe(expected);
    expect(defaultArchiveRoot({ LGTM_REVIEW_ARCHIVE: "   " })).toBe(expected);
  });
});

describe("archiveDirFor", () => {
  test("joins archiveRoot with basename of projectDir", () => {
    expect(archiveDirFor("/home/user/.claude/projects/-home-user-repo", "/home/user/.lgtm-review/archive")).toBe(
      "/home/user/.lgtm-review/archive/-home-user-repo",
    );
  });

  test("finds hashed archive dir for >200 char repo path when live projectDir is gone", () =>
    withTmp(async (dir) => {
      const archiveRoot = join(dir, "archiveRoot");
      mkdirSync(archiveRoot, { recursive: true });

      const longPrefix = "a".repeat(200);
      const hashedName = `${longPrefix}-hash9876`;
      mkdirSync(join(archiveRoot, hashedName));
      writeFileSync(join(archiveRoot, hashedName, "s.jsonl"), "{}\n");

      // projectDir does not exist, name is 200 chars prefix
      const nonExistentLive = join(dir, "projects", longPrefix);
      const resolvedArchive = archiveDirFor(nonExistentLive, archiveRoot);
      expect(resolvedArchive).toBe(join(archiveRoot, hashedName));
    }));
});

describe("archiveSessions", () => {
  test("first copy copies files, second run skips unchanged (C4), grown file recopies", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir, { recursive: true });

      const sessionFile = join(projectDir, "sess-1.jsonl");
      writeFileSync(sessionFile, '{"type":"session","id":"sess-1"}\n');
      utimesSync(sessionFile, 1000, 1000);

      // 1. First copy
      const r1 = await archiveSessions(projectDir, archiveDir);
      expect(r1.copied).toBe(1);
      expect(r1.unchanged).toBe(0);
      expect(r1.bytes).toBeGreaterThan(0);
      expect(r1.warnings).toEqual([]);
      expect(readFileSync(join(archiveDir, "sess-1.jsonl"), "utf8")).toBe('{"type":"session","id":"sess-1"}\n');

      // 2. Unchanged second run
      const r2 = await archiveSessions(projectDir, archiveDir);
      expect(r2.copied).toBe(0);
      expect(r2.unchanged).toBe(1);
      expect(r2.bytes).toBe(0);
      expect(r2.warnings).toEqual([]);

      // 3. Grown file recopied
      appendFileSync(sessionFile, '{"type":"prompt","text":"next"}\n');
      utimesSync(sessionFile, 2000, 2000);
      const r3 = await archiveSessions(projectDir, archiveDir);
      expect(r3.copied).toBe(1);
      expect(r3.unchanged).toBe(0);
      expect(readFileSync(join(archiveDir, "sess-1.jsonl"), "utf8")).toContain('"text":"next"');
    }));

  test("refuses a source shortened after stat and allows retry", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const source = join(projectDir, "session.jsonl");
      const destination = join(archiveDir, "session.jsonl");
      const prior = '{"old":true}\n';
      const complete = prior + '{"new":true}\n';
      writeFileSync(destination, prior);
      writeFileSync(source, complete);
      const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
      vi.mocked(createReadStream).mockImplementationOnce((path, options) => {
        writeFileSync(source, "{}\n");
        return fs.createReadStream(path, options);
      });

      const failed = await archiveSessions(projectDir, archiveDir);
      expect(failed.copied).toBe(0);
      expect(failed.bytes).toBe(0);
      expect(failed.warnings).toEqual([expect.stringContaining("source shortened during copy")]);
      expect(readFileSync(destination, "utf8")).toBe(prior);
      expect(readdirSync(archiveDir)).toEqual(["session.jsonl"]);

      writeFileSync(source, complete);
      const retried = await archiveSessions(projectDir, archiveDir);
      expect(retried.copied).toBe(1);
      expect(retried.bytes).toBe(Buffer.byteLength(complete));
      expect(readFileSync(destination, "utf8")).toBe(complete);
    }));

  test("archives the observed length when the source grows and picks up appended bytes on retry", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      const source = join(projectDir, "session.jsonl");
      const destination = join(archiveDir, "session.jsonl");
      const start = '{"first":true}\n';
      const appended = '{"second":true}\n';
      writeFileSync(source, start);
      const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
      vi.mocked(createReadStream).mockImplementationOnce((path, options) => {
        appendFileSync(source, appended);
        return fs.createReadStream(path, options);
      });

      const first = await archiveSessions(projectDir, archiveDir);
      expect(first.bytes).toBe(Buffer.byteLength(start));
      expect(readFileSync(destination, "utf8")).toBe(start);
      const retry = await archiveSessions(projectDir, archiveDir);
      expect(retry.bytes).toBe(Buffer.byteLength(start + appended));
      expect(readFileSync(destination, "utf8")).toBe(start + appended);
    }));

  test("a short writer finishing last preserves the longer concurrent copy", () =>
    withTmp(async (dir) => {
      const shortDir = join(dir, "short");
      const longDir = join(dir, "long");
      const archiveDir = join(dir, "archive");
      for (const path of [shortDir, longDir]) mkdirSync(path);
      const name = "session.jsonl";
      const head = '{"old":true}\n';
      const full = head + '{"new":true}\n';
      writeFileSync(join(shortDir, name), head);
      writeFileSync(join(longDir, name), full);

      const paused = new PassThrough();
      const copying = new Promise<void>((resolve) => {
        vi.mocked(createReadStream).mockImplementationOnce(() => {
          resolve();
          return paused as unknown as ReturnType<typeof createReadStream>;
        });
      });
      const shorter = archiveSessions(shortDir, archiveDir);
      await Promise.race([copying, shorter]);
      try {
        const longer = await archiveSessions(longDir, archiveDir);
        expect(longer.copied).toBe(1);
        expect(longer.bytes).toBe(Buffer.byteLength(full));
      } finally {
        paused.end(head);
      }
      const result = await shorter;
      expect(result.copied).toBe(0);
      expect(result.bytes).toBe(0);
      expect(readFileSync(join(archiveDir, name), "utf8")).toBe(full);
      expect(readdirSync(archiveDir)).toEqual([name]);
    }));

  test("a held publication lock preserves the archive, cleans up and allows retry", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const name = "session.jsonl";
      const destination = join(archiveDir, name);
      const lockName = `${name}.publish-lock`;
      const lock = join(archiveDir, lockName);
      const prior = '{"old":true}\n';
      const complete = prior + '{"new":true}\n';
      writeFileSync(destination, prior);
      writeFileSync(join(projectDir, name), complete);
      mkdirSync(lock);

      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(delay).mockImplementation(async () => { now += 1_000; });
      try {
        const blocked = await archiveSessions(projectDir, archiveDir);
        expect(blocked.copied).toBe(0);
        expect(blocked.bytes).toBe(0);
        expect(delay).toHaveBeenCalled();
        expect(blocked.warnings).toEqual([expect.stringContaining("archive publication lock is busy")]);
        expect(readFileSync(destination, "utf8")).toBe(prior);
        expect(readdirSync(archiveDir).sort()).toEqual([name, lockName].sort());
        expect((await lstat(lock)).isDirectory()).toBe(true);
      } finally {
        clock.mockRestore();
        vi.mocked(delay).mockReset();
      }

      rmdirSync(lock);
      const retried = await archiveSessions(projectDir, archiveDir);
      expect(retried.copied).toBe(1);
      expect(retried.bytes).toBe(Buffer.byteLength(complete));
      expect(retried.warnings).toEqual([]);
      expect(readFileSync(destination, "utf8")).toBe(complete);
      expect(readdirSync(archiveDir)).toEqual([name]);
    }));

  test("an old nonempty lock stays in place", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const lock = join(archive, "s.jsonl.publish-lock");
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(dir, "s.jsonl"), "data");
      writeFileSync(join(lock, "keep"), "intact");
      utimesSync(lock, 0, 0);
      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(delay).mockImplementation(async () => { now += 1000; });
      try {
        const result = await archiveSessions(dir, archive);
        expect(result.copied).toBe(0);
        expect(result.warnings).toEqual([expect.stringContaining("archive publication lock is busy")]);
        expect(readFileSync(join(lock, "keep"), "utf8")).toBe("intact");
      } finally {
        clock.mockRestore();
        vi.mocked(delay).mockReset();
      }
    }));

  test("cleans abandoned staging directories without following links or deleting other contents", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const lock = join(archive, "s.jsonl.publish-lock");
      const marker = "12345-" + "c".repeat(24);
      const pending = lock + ".owner-" + marker;
      const moved = lock + ".stale-12345-12345678";
      const other = lock + ".stale-12345-12345679";
      const outside = join(dir, "outside");
      mkdirSync(join(pending, marker), { recursive: true });
      mkdirSync(moved);
      mkdirSync(other);
      writeFileSync(join(other, "keep"), "intact");
      mkdirSync(join(outside, marker), { recursive: true });
      symlinkSync(outside, lock + ".stale-12345-12345670");
      writeFileSync(join(dir, "s.jsonl"), "data");
      const probe = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      });
      try {
        expect((await archiveSessions(dir, archive)).copied).toBe(1);
        expect(existsSync(pending)).toBe(false);
        expect(existsSync(moved)).toBe(false);
        expect(readFileSync(join(other, "keep"), "utf8")).toBe("intact");
        expect(readdirSync(outside)).toEqual([marker]);
      } finally {
        probe.mockRestore();
      }
    }));

  test("recovers a previous owner when the OS reuses our PID", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const lock = join(archive, "s.jsonl.publish-lock.owner");
      mkdirSync(join(lock, process.pid + "-" + "a".repeat(24)), { recursive: true });
      writeFileSync(join(dir, "s.jsonl"), "data");
      const result = await archiveSessions(dir, archive);
      expect(result.copied).toBe(1);
      expect(readdirSync(archive)).toEqual(["s.jsonl"]);
    }));

  test.runIf(process.platform === "linux")("recognizes an earlier Linux process with the current PID", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const lock = join(archive, "s.jsonl.publish-lock.owner");
      const previous = process.pid + "-" + "0".repeat(24) + "-" + "b".repeat(24);
      mkdirSync(join(lock, previous), { recursive: true });
      writeFileSync(join(dir, "s.jsonl"), "data");
      expect((await archiveSessions(dir, archive)).copied).toBe(1);
      expect(readdirSync(archive)).toEqual(["s.jsonl"]);
    }));

  test("reports owner release failure separately from the completed copy", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      writeFileSync(join(dir, "s.jsonl"), "data");
      vi.mocked(rmdir).mockRejectedValueOnce(new Error("release failed"));
      const result = await archiveSessions(dir, archive);
      expect(result.copied).toBe(1);
      expect(result.warnings).toEqual([expect.stringContaining("cannot release archive owner")]);
      expect(readFileSync(join(archive, "s.jsonl"), "utf8")).toBe("data");
    }));

  test.each(["empty", "dead"])("recovers an abandoned %s owner directory", (kind) =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const path = join(archive, "s.jsonl.publish-lock.owner");
      mkdirSync(path, { recursive: true });
      writeFileSync(join(dir, "s.jsonl"), "data");
      if (kind === "dead") mkdirSync(join(path, "12345-" + "a".repeat(24)));
      const probe = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      });
      try {
        expect((await archiveSessions(dir, archive)).copied).toBe(1);
        if (kind === "dead") expect(probe).toHaveBeenCalledWith(12345, 0);
        expect(readdirSync(archive)).toEqual(["s.jsonl"]);
      } finally {
        probe.mockRestore();
      }
    }));

  test("a paused publisher cannot lose its lock to a larger copy", () =>
    withTmp(async (dir) => {
      const archive = join(dir, "archive");
      const small = join(dir, "small");
      const large = join(dir, "large");
      for (const folder of [small, large, archive]) mkdirSync(folder);
      const dest = join(archive, "paused.jsonl");
      writeFileSync(join(small, "paused.jsonl"), "small");
      writeFileSync(join(large, "paused.jsonl"), "larger");
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let paused = false;
      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(delay).mockImplementation(async () => { now += 1000; });
      vi.mocked(rename).mockImplementation(async (from, to) => {
        if (to === dest && !paused) {
          paused = true;
          utimesSync(dest + ".publish-lock", 0, 0);
          expect((await archiveSessions(large, archive)).copied).toBe(0);
        }
        await fs.rename(from, to);
      });
      try {
        expect((await archiveSessions(small, archive)).copied).toBe(1);
        expect((await archiveSessions(large, archive)).copied).toBe(1);
        expect(readFileSync(dest, "utf8")).toBe("larger");
        expect(readdirSync(archive)).toEqual(["paused.jsonl"]);
      } finally {
        vi.mocked(rename).mockReset();
        vi.mocked(delay).mockReset();
        clock.mockRestore();
      }
    }));

  test("a stale publication lock is removed, the copy is published and a warning names the lock", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const name = "session.jsonl";
      const lockName = `${name}.publish-lock`;
      const prior = '{"old":true}\n';
      const complete = prior + '{"new":true}\n';
      writeFileSync(join(archiveDir, name), prior);
      writeFileSync(join(projectDir, name), complete);
      // Left behind by a process that died two minutes ago, between creating the lock and removing it
      mkdirSync(join(archiveDir, lockName));
      const twoMinutesAgo = (Date.now() - 120_000) / 1000;
      utimesSync(join(archiveDir, lockName), twoMinutesAgo, twoMinutesAgo);

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(1);
      expect(r.bytes).toBe(Buffer.byteLength(complete));
      expect(r.warnings).toEqual([expect.stringContaining(lockName)]);
      expect(readFileSync(join(archiveDir, name), "utf8")).toBe(complete);
      expect(readdirSync(archiveDir)).toEqual([name]);
    }));

  test("two concurrent runs against one stale lock publish once and leave no lock entry", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const name = "session.jsonl";
      const lockName = `${name}.publish-lock`;
      const complete = '{"type":"session"}\n{"type":"prompt"}\n';
      writeFileSync(join(projectDir, name), complete);
      mkdirSync(join(archiveDir, lockName));
      const twoMinutesAgo = (Date.now() - 120_000) / 1000;
      utimesSync(join(archiveDir, lockName), twoMinutesAgo, twoMinutesAgo);

      const [a, b] = await Promise.all([archiveSessions(projectDir, archiveDir), archiveSessions(projectDir, archiveDir)]);
      expect(a.copied + b.copied).toBe(1);
      expect(a.unchanged + b.unchanged).toBe(1);
      expect([...a.warnings, ...b.warnings].filter((w) => w.includes(lockName))).toHaveLength(1);
      expect(readFileSync(join(archiveDir, name), "utf8")).toBe(complete);
      expect(readdirSync(archiveDir)).toEqual([name]);
    }));

  test("a late taker that moved a fresh lock puts it back and waits for it", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const name = "session.jsonl";
      const lock = join(archiveDir, `${name}.publish-lock`);
      const destination = join(archiveDir, name);
      const complete = '{"type":"session"}\n';
      writeFileSync(join(projectDir, name), complete);
      mkdirSync(lock);
      const twoMinutesAgo = (Date.now() - 120_000) / 1000;
      utimesSync(lock, twoMinutesAgo, twoMinutesAgo);

      // Two runs see the stale lock: the first move of the lock path waits until both have looked at it. The second
      // move waits until the first run holds its own new lock and compares the destination under it, so it moves
      // that fresh lock instead of the stale one. The first run publishes only once the second has put it back.
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let looks = 0;
      let moves = 0;
      let taken = false;
      let bothLooked: () => void = () => {};
      let comparing: () => void = () => {};
      let putBack: () => void = () => {};
      const looked = new Promise<void>((resolve) => {
        bothLooked = resolve;
      });
      const compare = new Promise<void>((resolve) => {
        comparing = resolve;
      });
      const restored = new Promise<void>((resolve) => {
        putBack = resolve;
      });
      vi.mocked(lstat).mockImplementation(async (path, options) => {
        try {
          return await fs.lstat(path, options);
        } finally {
          if (path === lock && ++looks === 2) bothLooked();
          if (path === destination && taken) comparing();
        }
      });
      vi.mocked(mkdir).mockImplementation(async (path, options) => {
        const made = await fs.mkdir(path, options);
        if (path === lock) taken = true;
        return made;
      });
      vi.mocked(rename).mockImplementation(async (from, to) => {
        if (from === lock) await (++moves === 1 ? looked : compare);
        if (to === destination && moves === 2) await restored;
        await fs.rename(from, to);
        if (to === lock) putBack();
      });
      try {
        const [first, second] = await Promise.all([archiveSessions(projectDir, archiveDir), archiveSessions(projectDir, archiveDir)]);
        expect(moves).toBe(2);
        expect(first.copied + second.copied).toBe(1);
        expect(first.unchanged + second.unchanged).toBe(1);
        expect([...first.warnings, ...second.warnings]).toEqual([expect.stringContaining("stale publication lock")]);
        expect(readFileSync(destination, "utf8")).toBe(complete);
        expect(readdirSync(archiveDir)).toEqual([name]);
      } finally {
        vi.mocked(lstat).mockReset();
        vi.mocked(mkdir).mockReset();
        vi.mocked(rename).mockReset();
      }
    }));

  test("a stale lock path that is a file is left alone and the run stays busy", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir);
      mkdirSync(archiveDir);
      const name = "session.jsonl";
      const lock = join(archiveDir, `${name}.publish-lock`);
      writeFileSync(lock, "not a directory");
      const twoMinutesAgo = (Date.now() - 120_000) / 1000;
      utimesSync(lock, twoMinutesAgo, twoMinutesAgo);
      writeFileSync(join(projectDir, name), '{"type":"session"}\n');

      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(delay).mockImplementation(async () => {
        now += 1_000;
      });
      try {
        const blocked = await archiveSessions(projectDir, archiveDir);
        expect(blocked.copied).toBe(0);
        expect(blocked.warnings).toEqual([expect.stringContaining("archive publication lock is busy")]);
        expect((await lstat(lock)).isFile()).toBe(true);
        expect(readFileSync(lock, "utf8")).toBe("not a directory");
        expect(readdirSync(archiveDir)).toEqual([`${name}.publish-lock`]);
      } finally {
        clock.mockRestore();
        vi.mocked(delay).mockReset();
      }
    }));

  test("a stale lock path that is a symlink to a directory is left alone and not followed", () =>
    withTmp(async (dir) => {
      const outside = join(dir, "outside");
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      for (const path of [outside, projectDir, archiveDir]) mkdirSync(path);
      const name = "session.jsonl";
      const lock = join(archiveDir, `${name}.publish-lock`);
      writeFileSync(join(outside, "keep.jsonl"), "keep\n");
      const twoMinutesAgo = (Date.now() - 120_000) / 1000;
      utimesSync(outside, twoMinutesAgo, twoMinutesAgo);
      symlinkSync(outside, lock);
      writeFileSync(join(projectDir, name), '{"type":"session"}\n');

      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(delay).mockImplementation(async () => {
        now += 1_000;
      });
      try {
        const blocked = await archiveSessions(projectDir, archiveDir);
        expect(blocked.copied).toBe(0);
        expect(blocked.warnings).toEqual([expect.stringContaining("archive publication lock is busy")]);
        expect((await lstat(lock)).isSymbolicLink()).toBe(true);
        expect(readlinkSync(lock)).toBe(outside);
        expect(readdirSync(outside)).toEqual(["keep.jsonl"]);
        expect(readdirSync(archiveDir)).toEqual([`${name}.publish-lock`]);
      } finally {
        clock.mockRestore();
        vi.mocked(delay).mockReset();
      }
    }));

  test("skips symlinks with warnings", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir, { recursive: true });

      const realFile = join(dir, "outside.jsonl");
      writeFileSync(realFile, '{"type":"session"}\n');
      symlinkSync(realFile, join(projectDir, "linked.jsonl"));

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(0);
      expect(r.warnings.some((w) => w.includes("symlink skipped"))).toBe(true);
      expect(readdirSync(archiveDir).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
    }));

  test("mirrors subagent transcripts and meta.json (C1) and reads clean after live deleted", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      const subDir = join(projectDir, "sess-sub", "subagents");
      mkdirSync(subDir, { recursive: true });

      // Session file that calls an agent
      const sessionFile = join(projectDir, "sess-sub.jsonl");
      const promptLine = JSON.stringify({
        type: "user",
        message: { role: "user", content: "run subagent" },
      });
      const agentCallLine = JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_01",
              name: "Agent",
              input: { prompt: "research something" },
            },
          ],
        },
      });
      writeFileSync(sessionFile, `${promptLine}\n${agentCallLine}\n`);

      // Subagent files: transcript and meta
      writeFileSync(
        join(subDir, "agent-sub1.jsonl"),
        JSON.stringify({ type: "user", message: { role: "user", content: "inner" } }) + "\n",
      );
      writeFileSync(
        join(subDir, "agent-sub1.meta.json"),
        JSON.stringify({ toolUseId: "toolu_01", description: "subagent task" }),
      );

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(3); // sess-sub.jsonl, agent-sub1.jsonl, agent-sub1.meta.json
      expect(r.warnings).toEqual([]);

      // Delete live directory to simulate Claude Code cleanup
      rmSync(projectDir, { recursive: true, force: true });

      // The archived session should analyze cleanly and include the subagent without warnings
      const archivedSessionPath = join(archiveDir, "sess-sub.jsonl");
      const analysis = await analyzeFile(archivedSessionPath, { sessionId: "sess-sub", file: "sess-sub.jsonl" });
      expect(analysis.warnings).toEqual([]);
      expect(analysis.prompts).toHaveLength(1);
    }));

  test("creates directories 0700 and files 0600 (POSIX)", () =>
    withTmp(async (dir) => {
      if (process.platform === "win32") return;
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir, { recursive: true });

      writeFileSync(join(projectDir, "sess.jsonl"), '{"type":"session"}\n');
      await archiveSessions(projectDir, archiveDir);

      const dirSt = await stat(archiveDir);
      const fileSt = await stat(join(archiveDir, "sess.jsonl"));
      expect(dirSt.mode & 0o777).toBe(0o700);
      expect(fileSt.mode & 0o777).toBe(0o600);
    }));

  test("cleans up temporary *.tmp-* files on error (C5)", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(projectDir, { recursive: true });

      const unreadable = join(projectDir, "unreadable.jsonl");
      writeFileSync(unreadable, '{"type":"session"}\n');
      if (process.platform !== "win32") {
        chmodSync(unreadable, 0o000);
      }

      try {
        const r = await archiveSessions(projectDir, archiveDir);
        if (process.platform !== "win32") {
          expect(r.warnings.length).toBeGreaterThan(0);
        }
        // Verify no leftover .tmp- files in archiveDir
        const entries = readdirSync(archiveDir);
        expect(entries.filter((e) => e.includes(".tmp-"))).toEqual([]);
      } finally {
        if (process.platform !== "win32") {
          chmodSync(unreadable, 0o600);
        }
      }
    }));
});

describe("discoverAllSessions", () => {
  test("live wins when session exists in both live and archive", () =>
    withTmp(async (dir) => {
      const liveDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(liveDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });

      writeFileSync(join(liveDir, "sess-a.jsonl"), "live-data");
      writeFileSync(join(archiveDir, "sess-a.jsonl"), "archive");
      utimesSync(join(liveDir, "sess-a.jsonl"), 2000, 2000);
      utimesSync(join(archiveDir, "sess-a.jsonl"), 1000, 1000);

      const found = await discoverAllSessions(liveDir, archiveDir);
      expect(found).toHaveLength(1);
      ok(found[0]);
      expect(found[0].id).toBe("sess-a");
      expect(found[0].path).toBe(join(liveDir, "sess-a.jsonl"));
      expect(found[0].archived).toBeUndefined();
    }));

  test("archived copy wins when session exists in both live and archive and archive is larger", () =>
    withTmp(async (dir) => {
      const liveDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(liveDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });

      writeFileSync(join(liveDir, "sess-a.jsonl"), "short");
      writeFileSync(join(archiveDir, "sess-a.jsonl"), "longer-archived-content");

      const found = await discoverAllSessions(liveDir, archiveDir);
      expect(found).toHaveLength(1);
      ok(found[0]);
      expect(found[0].id).toBe("sess-a");
      expect(found[0].path).toBe(join(archiveDir, "sess-a.jsonl"));
      expect(found[0].archived).toBe(true);
    }));

  test("marks archive-only session with archived: true", () =>
    withTmp(async (dir) => {
      const liveDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(liveDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });

      writeFileSync(join(liveDir, "sess-live.jsonl"), "live");
      writeFileSync(join(archiveDir, "sess-archived.jsonl"), "archive");
      utimesSync(join(liveDir, "sess-live.jsonl"), 1000, 1000);
      utimesSync(join(archiveDir, "sess-archived.jsonl"), 2000, 2000);

      const found = await discoverAllSessions(liveDir, archiveDir);
      expect(found).toHaveLength(2);
      ok(found[0]);
      expect(found[0].id).toBe("sess-archived");
      expect(found[0].archived).toBe(true);
      expect(found[0].path).toBe(join(archiveDir, "sess-archived.jsonl"));
      ok(found[1]);
      expect(found[1].id).toBe("sess-live");
      expect(found[1].archived).toBeUndefined();
    }));

  test("both missing throws error identical to discoverSessions", () =>
    withTmp(async (dir) => {
      const missingLive = join(dir, "nonexistent-live");
      const missingArchive = join(dir, "nonexistent-archive");

      await expect(discoverAllSessions(missingLive, missingArchive)).rejects.toThrow();
      await expect(discoverAllSessions(missingLive, null)).rejects.toThrow();
    }));

  test("project dir missing but archive present returns archive sessions without throw", () =>
    withTmp(async (dir) => {
      const missingLive = join(dir, "nonexistent-live");
      const archiveDir = join(dir, "archive");
      mkdirSync(archiveDir, { recursive: true });

      writeFileSync(join(archiveDir, "old-sess.jsonl"), "old");

      const found = await discoverAllSessions(missingLive, archiveDir);
      expect(found).toHaveLength(1);
      ok(found[0]);
      expect(found[0].id).toBe("old-sess");
      expect(found[0].archived).toBe(true);
    }));

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("returns archived sessions with warning when live projectDir is unreadable (EACCES)", () =>
    withTmp(async (dir) => {
      const liveDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(liveDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });
      writeFileSync(join(archiveDir, "sess-arch.jsonl"), "content");
      chmodSync(liveDir, 0o000);
      try {
        const warnings: string[] = [];
        const found = await discoverAllSessions(liveDir, archiveDir, warnings);
        expect(found).toHaveLength(1);
        ok(found[0]);
        expect(found[0].id).toBe("sess-arch");
        expect(found[0].archived).toBe(true);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(`${liveDir}: unreadable`);
        expect(warnings[0]).toContain("showing archived sessions only");

        // without archive, keeps throwing
        await expect(discoverAllSessions(liveDir, null)).rejects.toThrow();
      } finally {
        chmodSync(liveDir, 0o755);
      }
    }));

  test("skips dotfiles and 0-byte files in live and archive directories", () =>
    withTmp(async (dir) => {
      const liveDir = join(dir, "live");
      const archiveDir = join(dir, "archive");
      mkdirSync(liveDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });

      writeFileSync(join(liveDir, "empty-live.jsonl"), "");
      writeFileSync(join(liveDir, ".dot-live.jsonl"), "content");
      writeFileSync(join(liveDir, "valid-live.jsonl"), "content");

      writeFileSync(join(archiveDir, "empty-arch.jsonl"), "");
      writeFileSync(join(archiveDir, ".dot-arch.jsonl"), "content");
      writeFileSync(join(archiveDir, "valid-arch.jsonl"), "content");

      const found = await discoverAllSessions(liveDir, archiveDir);
      expect(found.map((f) => f.id).sort()).toEqual(["valid-arch", "valid-live"]);
    }));
});

describe("archiveSessions safety", () => {
  const setup = (dir: string) => {
    const projectDir = join(dir, "live");
    const archiveDir = join(dir, "archive");
    mkdirSync(projectDir, { recursive: true });
    return { projectDir, archiveDir };
  };

  test("skips a symlinked <id> directory and a symlinked subagents directory", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      const outside = join(dir, "outside");
      mkdirSync(join(outside, "subagents"), { recursive: true });
      writeFileSync(join(outside, "subagents", "agent-x.jsonl"), "secret\n");
      writeFileSync(join(projectDir, "a1.jsonl"), "{}\n");
      symlinkSync(outside, join(projectDir, "a1"));
      writeFileSync(join(projectDir, "b1.jsonl"), "{}\n");
      mkdirSync(join(projectDir, "b1"));
      symlinkSync(join(outside, "subagents"), join(projectDir, "b1", "subagents"));

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(2);
      expect(r.warnings.some((w) => w.includes("a1: symlink skipped"))).toBe(true);
      expect(r.warnings.some((w) => w.includes("b1/subagents: symlink skipped"))).toBe(true);
      expect(readdirSync(archiveDir).sort()).toEqual(["a1.jsonl", "b1.jsonl"]);
    }));

  test("never replaces a larger archived copy with a smaller source", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "s.jsonl"), "line1\nline2\nline3\n");
      await archiveSessions(projectDir, archiveDir);
      writeFileSync(join(projectDir, "s.jsonl"), "line1\n");
      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(0);
      expect(r.warnings.some((w) => w.includes("larger than the source"))).toBe(true);
      expect(readFileSync(join(archiveDir, "s.jsonl"), "utf8")).toBe("line1\nline2\nline3\n");
    }));

  test("skips invalid session ids and subagent names", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "bad@1.jsonl"), "{}\n");
      writeFileSync(join(projectDir, "bad#2.jsonl"), "{}\n");
      writeFileSync(join(projectDir, "a b.jsonl"), "{}\n");
      writeFileSync(join(projectDir, "ok-1_x.jsonl"), "{}\n");
      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(1);
      expect(r.warnings.filter((w) => w.includes("invalid session id"))).toHaveLength(3);
      expect(readdirSync(archiveDir)).toEqual(["ok-1_x.jsonl"]);
      expect(readdirSync(dir).sort()).toEqual(["archive", "live"]);
    }));

  test("refuses to write through symlinked destination directories and files", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      const outside = join(dir, "outside");
      mkdirSync(outside);
      mkdirSync(archiveDir);
      for (const id of ["d1", "d2"]) {
        writeFileSync(join(projectDir, `${id}.jsonl`), "{}\n");
        mkdirSync(join(projectDir, id, "subagents"), { recursive: true });
        writeFileSync(join(projectDir, id, "subagents", "agent-a.jsonl"), "x\n");
        writeFileSync(join(projectDir, id, "subagents", "agent-a.meta.json"), "{}\n");
      }
      symlinkSync(outside, join(archiveDir, "d1"));
      mkdirSync(join(archiveDir, "d2"));
      symlinkSync(outside, join(archiveDir, "d2", "subagents"));
      writeFileSync(join(dir, "target.jsonl"), "keep\n");
      writeFileSync(join(projectDir, "f1.jsonl"), "{}\n");
      symlinkSync(join(dir, "target.jsonl"), join(archiveDir, "f1.jsonl"));

      const r = await archiveSessions(projectDir, archiveDir);
      expect(readdirSync(outside)).toEqual([]);
      expect(readFileSync(join(dir, "target.jsonl"), "utf8")).toBe("keep\n");
      expect(r.warnings.filter((w) => w.includes("symlink")).length).toBeGreaterThanOrEqual(3);
    }));

  test.skipIf(process.platform === "win32")("a symlinked per-project archive directory is skipped, nothing written or chmod-ed through it", () =>
    withTmp(async (dir) => {
      const projectDir = join(dir, "live");
      const archiveRoot = join(dir, "archive");
      const outside = join(dir, "outside");
      mkdirSync(projectDir);
      mkdirSync(archiveRoot);
      mkdirSync(outside, { mode: 0o755 });
      chmodSync(outside, 0o755);
      writeFileSync(join(outside, "keep.txt"), "keep\n");
      writeFileSync(join(projectDir, "s.jsonl"), "{}\n");
      const archiveDir = join(archiveRoot, "proj");
      symlinkSync(outside, archiveDir);

      const r = await archiveSessions(projectDir, archiveDir);
      expect(readdirSync(outside)).toEqual(["keep.txt"]);
      expect((await stat(outside)).mode & 0o777).toBe(0o755);
      expect(r.copied).toBe(0);
      expect(r.warnings.some((w) => w.includes("is a symlink, skipped"))).toBe(true);
    }));

  test.skipIf(process.platform === "win32")("temp file is created 0600 (not chmod'ed afterwards)", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "s.jsonl"), "{}\n", { mode: 0o644 });
      const oldMask = process.umask(0);
      try {
        await archiveSessions(projectDir, archiveDir);
      } finally {
        process.umask(oldMask);
      }
      expect((await lstat(join(archiveDir, "s.jsonl"))).mode & 0o777).toBe(0o600);
      // the temp file must already be 0600 when created: umask 0 would make copyFile produce 0644
      const src = readFileSync(new URL("./archive.ts", import.meta.url), "utf8");
      expect(src).toContain("0o600)");
      expect(src).not.toContain("copyFile");
    }));

  test("does not archive a subagent transcript whose meta.json cannot be copied, copies metas", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "s.jsonl"), "{}\n");
      const sub = join(projectDir, "s", "subagents");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(sub, "agent-a.jsonl"), "a\n");
      writeFileSync(join(sub, "agent-a.meta.json"), "{}");
      writeFileSync(join(sub, "agent-b.jsonl"), "b\n");
      writeFileSync(join(sub, "agent-b.meta.json"), "{}");
      // block agent-b's meta copy: archive-side symlink
      mkdirSync(join(archiveDir, "s", "subagents"), { recursive: true });
      writeFileSync(join(dir, "t"), "x");
      symlinkSync(join(dir, "t"), join(archiveDir, "s", "subagents", "agent-b.meta.json"));

      const r = await archiveSessions(projectDir, archiveDir);
      const got = readdirSync(join(archiveDir, "s", "subagents")).sort();
      expect(got).toEqual(["agent-a.jsonl", "agent-a.meta.json", "agent-b.meta.json"]);
      expect(r.warnings.some((w) => w.includes("agent-b.jsonl: meta.json not archived"))).toBe(true);
    }));

  test("skips subagent transcript when meta.json is absent from source", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "sess.jsonl"), "{}\n");
      const sub = join(projectDir, "sess", "subagents");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(sub, "agent-orphan.jsonl"), "orphan transcript\n");

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(1);
      expect(r.warnings.some((w) => w.includes("agent-orphan.jsonl: meta.json not archived, transcript skipped"))).toBe(true);
      expect(existsSync(join(archiveDir, "sess", "subagents", "agent-orphan.jsonl"))).toBe(false);
    }));

  test("only archives agent-*.jsonl and agent-*.meta.json from subagents, skipping extraneous files", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "sess.jsonl"), "{}\n");
      const sub = join(projectDir, "sess", "subagents");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(sub, "agent-1.jsonl"), "t1\n");
      writeFileSync(join(sub, "agent-1.meta.json"), "{}\n");
      writeFileSync(join(sub, "notes.txt"), "some notes\n");
      writeFileSync(join(sub, ".DS_Store"), "binary\n");
      writeFileSync(join(sub, "agent-1.tmp"), "temp data\n");

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(3);
      const archivedFiles = readdirSync(join(archiveDir, "sess", "subagents")).sort();
      expect(archivedFiles).toEqual(["agent-1.jsonl", "agent-1.meta.json"]);
    }));

  test("skips dotfiles silently and skips 0-byte top-level session files", () =>
    withTmp(async (dir) => {
      const { projectDir, archiveDir } = setup(dir);
      writeFileSync(join(projectDir, "valid.jsonl"), "session data\n");
      writeFileSync(join(projectDir, ".hidden.jsonl"), "secret\n");
      writeFileSync(join(projectDir, "empty.jsonl"), "");

      const r = await archiveSessions(projectDir, archiveDir);
      expect(r.copied).toBe(1);
      expect(r.warnings).toEqual([]);
      expect(readdirSync(archiveDir)).toEqual(["valid.jsonl"]);
    }));
});

describe("discoverRootSessions live vs archived", () => {
  test("a live session in a later root wins over an archived copy in an earlier root", () =>
    withTmp(async (dir) => {
      const mk = (n: string) => ({ dir: join(dir, n), worktree: n, projectDir: join(dir, "pd", n), archiveDir: join(dir, "ad", n) });
      const a = mk("a");
      const b = mk("b");
      mkdirSync(a.archiveDir, { recursive: true });
      mkdirSync(b.projectDir, { recursive: true });
      writeFileSync(join(a.archiveDir, "s1.jsonl"), "{}\n");
      writeFileSync(join(b.projectDir, "s1.jsonl"), "{}\n");
      mkdirSync(a.projectDir, { recursive: true });
      const r = await discoverRootSessions([a, b]);
      expect(r).toHaveLength(1);
      expect(r[0]?.root).toBe(b.dir);
      expect(r[0]?.archived).toBeUndefined();
    }));

  test("for the same id across roots, the larger copy wins even if the earlier root is archived", () =>
    withTmp(async (dir) => {
      const mk = (n: string) => ({ dir: join(dir, n), worktree: n, projectDir: join(dir, "pd", n), archiveDir: join(dir, "ad", n) });
      const a = mk("a");
      const b = mk("b");
      mkdirSync(a.archiveDir, { recursive: true });
      mkdirSync(b.projectDir, { recursive: true });
      writeFileSync(join(a.archiveDir, "s1.jsonl"), "long-intact-archived-content");
      writeFileSync(join(b.projectDir, "s1.jsonl"), "short");
      const r = await discoverRootSessions([a, b]);
      expect(r).toHaveLength(1);
      expect(r[0]?.root).toBe(a.dir);
      expect(r[0]?.archived).toBe(true);
      expect(r[0]?.path).toBe(join(a.archiveDir, "s1.jsonl"));
    }));
});
