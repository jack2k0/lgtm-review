import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  GIT_SAFE_ARGS,
  gitCrosscheck,
  gitSafeEnv,
  parseLogNameStatus,
  parseStatusZ,
  runGit,
  sessionRepoRoot,
  type GitCrosscheckInput,
  type RunGit,
} from "./git.js";

describe("parseStatusZ", () => {
  it("parses porcelain v1 -z output including renames and untracked", () => {
    const raw = " M a.txt\0?? c.txt\0R  e.txt\0d.txt\0A  new.ts\0";
    expect(parseStatusZ(raw)).toEqual([
      { path: "a.txt", status: "M" },
      { path: "c.txt", status: "??" },
      { path: "e.txt", status: "R" },
      { path: "new.ts", status: "A" },
    ]);
  });

  it("handles empty string", () => {
    expect(parseStatusZ("")).toEqual([]);
  });

  it("keeps paths with spaces whole", () => {
    const raw = " M path with/spaces.txt\0";
    expect(parseStatusZ(raw)).toEqual([
      { path: "path with/spaces.txt", status: "M" },
    ]);
  });
});

describe("parseLogNameStatus", () => {
  it("handles empty string", () => {
    expect(parseLogNameStatus("")).toEqual({ commits: 0, files: [] });
  });

  it("parses plain entries and newest commit wins for duplicates", () => {
    const raw =
      "\x01h2\0\nM\0src/a.ts\0A\0src/b.ts\0\x01h1\0\nA\0src/a.ts\0D\0gone.ts\0";
    expect(parseLogNameStatus(raw)).toEqual({
      commits: 2,
      files: [
        { path: "src/a.ts", status: "M" },
        { path: "src/b.ts", status: "A" },
        { path: "gone.ts", status: "D" },
      ],
    });
  });

  it("parses rename entries taking the new path", () => {
    const raw = "\x01h1\0\nR100\0old.ts\0new.ts\0";
    expect(parseLogNameStatus(raw)).toEqual({
      commits: 1,
      files: [{ path: "new.ts", status: "R" }],
    });
  });

  it("parses paths containing tabs without corruption", () => {
    const raw = "\x01h1\0\nM\0src/path\twith\ttab/file.ts\0";
    expect(parseLogNameStatus(raw)).toEqual({
      commits: 1,
      files: [{ path: "src/path\twith\ttab/file.ts", status: "M" }],
    });
  });

  it("parses paths containing quotes, backslashes, and newlines unquoted", () => {
    const raw = '\x01h1\0\nA\0src/"quoted"\\path\nwith\nnewlines.ts\0';
    expect(parseLogNameStatus(raw)).toEqual({
      commits: 1,
      files: [
        {
          path: 'src/"quoted"\\path\nwith\nnewlines.ts',
          status: "A",
        },
      ],
    });
  });
});

describe("runGit", () => {
  it("returns null for a missing directory", async () => {
    const missing = join(tmpdir(), `missing-git-${Date.now()}-${Math.random()}`);
    const res = await runGit(missing, ["status"]);
    expect(res).toBeNull();
  });
});

describe("gitCrosscheck (mocked run)", () => {
  it("returns available: false when not a repository", async () => {
    const fakeRun: RunGit = async () => null;
    const res = await gitCrosscheck(
      {
        dir: "/not-a-repo",
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: 1700000000000,
        sessionFiles: ["/not-a-repo/a.ts"],
      },
      fakeRun,
    );
    expect(res).toEqual({
      available: false,
      ref: null,
      since: null,
      until: null,
      commitCount: 0,
      uncommitted: [],
      committed: [],
      notInGit: [],
      outsideRepo: 0,
      truncated: false,
      notes: ["Not a git repository, or git is not available."],
    });
  });

  it("falls back to ref: HEAD when branch is unknown or missing", async () => {
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (cmd === "status") return "";
      if (cmd === "check-ref-format") return null;
      if (cmd === "log") return "";
      return null;
    };

    const resUnknown = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "feature-missing",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [],
      },
      fakeRun,
    );
    expect(resUnknown.ref).toBe("HEAD");
    expect(resUnknown.notes).toContain(
      'Branch "feature-missing" was not found; commits of HEAD were read.',
    );

    const resNoBranch = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "unknown",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [],
      },
      fakeRun,
    );
    expect(resNoBranch.ref).toBe("HEAD");
    expect(resNoBranch.notes).toContain(
      "The log names no branch; commits of HEAD were read.",
    );
  });

  it("skips log when startedAt is null", async () => {
    let logCalled = false;
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (cmd === "status") return " M file.ts\0";
      if (cmd === "log") {
        logCalled = true;
        return "";
      }
      return null;
    };

    const res = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "main",
        startedAt: null,
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: ["/repo/file.ts"],
      },
      fakeRun,
    );

    expect(logCalled).toBe(false);
    expect(res.committed).toEqual([]);
    expect(res.commitCount).toBe(0);
    expect(res.since).toBeNull();
    expect(res.until).toBeNull();
    expect(res.ref).toBeNull();
    expect(res.notes).toContain(
      "The session start is unknown, so commits were not read.",
    );
  });

  it("ignores non-absolute paths like (shell edit) and counts outsideRepo", async () => {
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (cmd === "status") return "";
      if (cmd === "check-ref-format") return "";
      if (cmd === "rev-parse") return "abc\n";
      if (cmd === "log") return "";
      return null;
    };

    const res = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [
          "(shell edit)",
          "/elsewhere/x.ts",
          "/repo/in-repo.ts",
        ],
      },
      fakeRun,
    );

    expect(res.outsideRepo).toBe(1);
    expect(res.notInGit).toEqual(["in-repo.ts"]);
  });

  it("flags truncated when log reaches GIT_COMMITS_MAX", async () => {
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (cmd === "status") return "";
      if (cmd === "check-ref-format") return "";
      if (cmd === "rev-parse") return "abc\n";
      if (cmd === "log") {
        let commits = "";
        for (let i = 0; i < 500; i++) {
          commits += `\x01commit${i}\0`;
        }
        return commits;
      }
      return null;
    };

    const res = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [],
      },
      fakeRun,
    );

    expect(res.commitCount).toBe(500);
    expect(res.truncated).toBe(true);
  });
});

describe("gitCrosscheck (real git integration)", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-git-")));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("computes crosscheck against real git repository", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...args], {
        stdio: "ignore",
      });

    // 1. git init -q -b main
    git("init", "-q", "-b", "main");

    // 2. Commit a.txt and d.txt dated 2026-01-01T08:00:00Z
    writeFileSync(join(repo, "a.txt"), "a 1");
    writeFileSync(join(repo, "d.txt"), "d 1");
    git("add", ".");
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, "commit", "-q", "-m", "first"],
      {
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2026-01-01T08:00:00Z",
          GIT_COMMITTER_DATE: "2026-01-01T08:00:00Z",
        },
        stdio: "ignore",
      },
    );

    // 3. Commit b.txt dated 2026-01-01T10:05:00Z
    writeFileSync(join(repo, "b.txt"), "b 1");
    git("add", "b.txt");
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, "commit", "-q", "-m", "second"],
      {
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2026-01-01T10:05:00Z",
          GIT_COMMITTER_DATE: "2026-01-01T10:05:00Z",
        },
        stdio: "ignore",
      },
    );

    // 4. Working tree changes: modify a.txt, create untracked c.txt, git mv d.txt e.txt
    writeFileSync(join(repo, "a.txt"), "a 2");
    writeFileSync(join(repo, "c.txt"), "c 1");
    git("mv", "d.txt", "e.txt");

    // 5. Input
    const input: GitCrosscheckInput = {
      dir: repo,
      branch: "main",
      startedAt: "2026-01-01T10:00:00Z",
      endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
      sessionFiles: [
        join(repo, "a.txt"),
        join(repo, "b.txt"),
        join(repo, "x.txt"),
        "/elsewhere/y.txt",
      ],
    };

    const res = await gitCrosscheck(input);

    expect(res.available).toBe(true);
    expect(res.ref).toBe("main");
    expect(res.commitCount).toBe(1);
    expect(res.committed).toEqual([{ path: "b.txt", status: "A", inLog: true }]);
    expect(res.uncommitted).toEqual([
      { path: "a.txt", status: "M", inLog: true },
      { path: "c.txt", status: "??", inLog: false },
      { path: "e.txt", status: "R", inLog: false },
    ]);
    expect(res.notInGit).toEqual(["x.txt"]);
    expect(res.outsideRepo).toBe(1);
    expect(res.truncated).toBe(false);
  });

  it("detects a committed file with a tab in its filename", async () => {
    const tabRepo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-git-tab-")));
    try {
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", tabRepo, "init", "-q", "-b", "main"],
        { stdio: "ignore" },
      );
      const tabFile = "tab\tfile.txt";
      writeFileSync(join(tabRepo, tabFile), "tab content");
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", tabRepo, "add", "."],
        { stdio: "ignore" },
      );
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", tabRepo, "commit", "-q", "-m", "add tab file"],
        {
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: "2026-01-01T10:05:00Z",
            GIT_COMMITTER_DATE: "2026-01-01T10:05:00Z",
          },
          stdio: "ignore",
        },
      );

      const res = await gitCrosscheck({
        dir: tabRepo,
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [join(tabRepo, tabFile)],
      });

      expect(res.available).toBe(true);
      expect(res.committed).toEqual([{ path: tabFile, status: "A", inLog: true }]);
      expect(res.outsideRepo).toBe(0);
    } finally {
      rmSync(tabRepo, { recursive: true, force: true });
    }
  });

  it("handles dir being a symlink to the repository", async () => {
    const realRepo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-real-repo-")));
    const symDir = mkdtempSync(join(tmpdir(), "lgtm-sym-root-"));
    const symRepo = join(symDir, "sym-repo");
    symlinkSync(realRepo, symRepo);

    try {
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "init", "-q", "-b", "main"],
        { stdio: "ignore" },
      );
      writeFileSync(join(realRepo, "app.ts"), "export const x = 1;");
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "add", "."],
        { stdio: "ignore" },
      );
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "commit", "-q", "-m", "init"],
        {
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: "2026-01-01T10:05:00Z",
            GIT_COMMITTER_DATE: "2026-01-01T10:05:00Z",
          },
          stdio: "ignore",
        },
      );

      const res = await gitCrosscheck({
        dir: symRepo,
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [join(symRepo, "app.ts")],
      });

      expect(res.available).toBe(true);
      expect(res.committed).toEqual([{ path: "app.ts", status: "A", inLog: true }]);
      expect(res.outsideRepo).toBe(0);
    } finally {
      rmSync(realRepo, { recursive: true, force: true });
      rmSync(symDir, { recursive: true, force: true });
    }
  });

  it("handles dir being a symlink to a subdirectory", async () => {
    const realRepo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-real-sub-")));
    const realSub = join(realRepo, "pkg");
    mkdirSync(realSub);

    const symDir = mkdtempSync(join(tmpdir(), "lgtm-sym-subroot-"));
    const symSub = join(symDir, "pkg");
    symlinkSync(realSub, symSub);

    try {
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "init", "-q", "-b", "main"],
        { stdio: "ignore" },
      );
      writeFileSync(join(realSub, "subfile.ts"), "export const sub = true;");
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "add", "."],
        { stdio: "ignore" },
      );
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-C", realRepo, "commit", "-q", "-m", "sub commit"],
        {
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: "2026-01-01T10:05:00Z",
            GIT_COMMITTER_DATE: "2026-01-01T10:05:00Z",
          },
          stdio: "ignore",
        },
      );

      const res = await gitCrosscheck({
        dir: symSub,
        branch: "main",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [join(symSub, "subfile.ts")],
      });

      expect(res.available).toBe(true);
      expect(res.committed).toEqual([{ path: "pkg/subfile.ts", status: "A", inLog: true }]);
      expect(res.outsideRepo).toBe(0);
    } finally {
      rmSync(realRepo, { recursive: true, force: true });
      rmSync(symDir, { recursive: true, force: true });
    }
  });
});

describe("read-only git (no optional locks)", () => {
  it("does not rewrite .git/index when status would refresh the stat cache", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-nolock-")));
    try {
      const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "f.txt"), "same\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      writeFileSync(join(repo, "f.txt"), "same\n");
      const t = new Date(Date.now() + 5000);
      utimesSync(join(repo, "f.txt"), t, t);
      const idx = join(repo, ".git", "index");
      const before = readFileSync(idx);
      const mtime = statSync(idx).mtimeMs;
      await gitCrosscheck({ dir: repo, branch: "main", startedAt: null, endedAtMs: 0, sessionFiles: [] });
      await runGit(repo, ["status", "--porcelain=v1", "-z"]);
      expect(readFileSync(idx).equals(before)).toBe(true);
      expect(statSync(idx).mtimeMs).toBe(mtime);
      expect(existsSync(join(repo, ".git", "index.lock"))).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("GIT_SAFE_ARGS and gitSafeEnv", () => {
  it("keeps --no-optional-locks first and disables program-running config", () => {
    expect(GIT_SAFE_ARGS).toEqual([
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "log.showSignature=false",
    ]);
  });

  it("blanks GIT_ALLOW_PROTOCOL and sets GIT_NO_LAZY_FETCH", () => {
    const env = gitSafeEnv();
    expect(env.GIT_ALLOW_PROTOCOL).toBe("");
    expect(env.GIT_NO_LAZY_FETCH).toBe("1");
  });
});

describe("gitCrosscheck status flags", () => {
  it("passes --ignore-submodules=dirty to git status", async () => {
    let statusArgs: readonly string[] = [];
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "";
      if (cmd === "status") {
        statusArgs = args;
        return "";
      }
      return null;
    };
    await gitCrosscheck(
      { dir: "/repo", branch: "unknown", startedAt: null, endedAtMs: 0, sessionFiles: [] },
      fakeRun,
    );
    expect(statusArgs).toContain("--ignore-submodules=dirty");
  });
});

describe("gitCrosscheck R19 inert branch names", () => {
  it("does not pass a branch starting with - to git and falls back to HEAD", async () => {
    const calls: string[][] = [];
    const fakeRun: RunGit = async (_dir, args) => {
      calls.push([...args]);
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "";
      if (cmd === "status") return "";
      if (cmd === "log") return "";
      return null;
    };
    const res = await gitCrosscheck(
      {
        dir: "/repo",
        branch: "-c=x",
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [],
      },
      fakeRun,
    );
    expect(res.ref).toBe("HEAD");
    expect(calls.some((a) => a.includes("-c=x"))).toBe(false);
    expect(calls.some((a) => a.includes("check-ref-format"))).toBe(false);
  });

  it("cuts a high-entropy missing-branch note without keeping an 8-character token prefix", async () => {
    const token = "k7Qm2Lp9Vx4Rn8Tw1Zc6Yb3Hj5Df0Ga8Hs1JuPqZk7Qm2Lp9Vx4Rn8Tw1Zc6Yb3Hj5Df0G";
    expect(token).toHaveLength(70);
    const branch = `feature-${token}`;
    const fakeRun: RunGit = async (_dir, args) => {
      const cmd = args[0] === "-c" ? args[2] : args[0];
      if (cmd === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "";
      if (cmd === "status") return "";
      if (cmd === "check-ref-format") return null;
      if (cmd === "log") return "";
      return null;
    };
    const res = await gitCrosscheck(
      {
        dir: "/repo",
        branch,
        startedAt: "2026-01-01T10:00:00Z",
        endedAtMs: Date.parse("2026-01-01T11:00:00Z"),
        sessionFiles: [],
      },
      fakeRun,
    );
    expect(res.ref).toBe("HEAD");
    const note = res.notes.join("\n");
    expect(note).toMatch(/was not found; commits of HEAD were read/);
    expect(note).not.toContain(token.slice(0, 8));
  });
});

describe("gitCrosscheck ignores core.fsmonitor from repo config", () => {
  it("does not run a configured fsmonitor on status", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-fsmonitor-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "f.txt"), "one\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      writeFileSync(join(repo, "f.txt"), "two\n");
      const marker = join(repo, "fsmonitor-ran");
      execFileSync("git", ["-C", repo, "config", "core.fsmonitor", `touch ${marker}; false`], { stdio: "ignore" });
      const res = await gitCrosscheck({
        dir: repo,
        branch: "main",
        startedAt: null,
        endedAtMs: 0,
        sessionFiles: [],
      });
      expect(existsSync(marker)).toBe(false);
      expect(res.available).toBe(true);
      expect(res.notes).not.toContain("git status failed.");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

function statDirtySameContent(path: string, content: string): void {
  writeFileSync(path, content);
  const t = new Date(Date.now() + 5000);
  utimesSync(path, t, t);
}

describe("gitCrosscheck ignores filter drivers from repo config", () => {
  it("does not run filter.x.clean or filter.y.process on stat-dirty same-content files", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-filter-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "f.txt"), "same-f\n");
      writeFileSync(join(repo, "g.txt"), "same-g\n");
      writeFileSync(join(repo, ".gitattributes"), "f.txt filter=x\ng.txt filter=y\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      const marker1 = join(repo, "filter-x-clean-ran");
      const marker2 = join(repo, "filter-y-process-ran");
      execFileSync("git", ["-C", repo, "config", "filter.x.clean", `touch ${marker1}; cat`], { stdio: "ignore" });
      execFileSync("git", ["-C", repo, "config", "filter.y.process", `touch ${marker2}; false`], { stdio: "ignore" });
      statDirtySameContent(join(repo, "f.txt"), "same-f\n");
      statDirtySameContent(join(repo, "g.txt"), "same-g\n");
      const res = await gitCrosscheck({
        dir: repo,
        branch: "main",
        startedAt: null,
        endedAtMs: 0,
        sessionFiles: [],
      });
      expect(existsSync(marker1)).toBe(false);
      expect(existsSync(marker2)).toBe(false);
      expect(res.available).toBe(true);
      expect(res.notes).not.toContain("git status failed.");
      expect(res.uncommitted.map((e) => e.path)).not.toContain("f.txt");
      expect(res.uncommitted.map((e) => e.path)).not.toContain("g.txt");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("succeeds when filter.z.required is true", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-filter-req-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "z.txt"), "same-z\n");
      writeFileSync(join(repo, ".gitattributes"), "z.txt filter=z\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      execFileSync("git", ["-C", repo, "config", "filter.z.required", "true"], { stdio: "ignore" });
      statDirtySameContent(join(repo, "z.txt"), "same-z\n");
      const res = await gitCrosscheck({
        dir: repo,
        branch: "main",
        startedAt: null,
        endedAtMs: 0,
        sessionFiles: [],
      });
      expect(res.available).toBe(true);
      expect(res.notes).not.toContain("git status failed.");
      expect(res.uncommitted.map((e) => e.path)).not.toContain("z.txt");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("skips status when a filter subsection name is not valid UTF-8", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-filter-ff-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "f.txt"), "same-f\n");
      writeFileSync(join(repo, ".gitattributes"), Buffer.concat([Buffer.from("f.txt filter="), Buffer.from([0xff, 0x0a])]));
      git("add", ".");
      git("commit", "-q", "-m", "init");
      const marker = join(repo, "filter-ff-clean-ran");
      const cfgPath = join(repo, ".git", "config");
      writeFileSync(
        cfgPath,
        Buffer.concat([
          readFileSync(cfgPath),
          Buffer.from('[filter "'),
          Buffer.from([0xff]),
          Buffer.from(`"]\n\tclean = touch ${marker}; cat\n`),
        ]),
      );
      statDirtySameContent(join(repo, "f.txt"), "same-f\n");
      const res = await gitCrosscheck({
        dir: repo,
        branch: "main",
        startedAt: null,
        endedAtMs: 0,
        sessionFiles: [],
      });
      expect(existsSync(marker)).toBe(false);
      expect(res.available).toBe(true);
      expect(res.uncommitted).toEqual([]);
      expect(res.notes).toContain("git status skipped: the repository config defines a filter that cannot be disabled.");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("gitCrosscheck filterOverrides (fake run)", () => {
  const skipNote = "git status skipped: the repository config defines a filter that cannot be disabled.";
  const unreadNote = "git status skipped: could not read the repository config.";

  it("yields overrides for filter.a and filter.b.c only", async () => {
    let statusArgs: readonly string[] = [];
    const fakeRun: RunGit = async (_dir, args) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "filter.a.clean\0filter.b.c.process\0core.bare\0";
      if (args.includes("status")) {
        statusArgs = args;
        return "";
      }
      return null;
    };
    const res = await gitCrosscheck(
      { dir: "/repo", branch: "unknown", startedAt: null, endedAtMs: 0, sessionFiles: [] },
      fakeRun,
    );
    expect(res.notes).not.toContain(skipNote);
    expect(statusArgs).toEqual([
      "-c",
      "filter.a.clean=",
      "-c",
      "filter.a.smudge=",
      "-c",
      "filter.a.process=",
      "-c",
      "filter.a.required=false",
      "-c",
      "filter.b.c.clean=",
      "-c",
      "filter.b.c.smudge=",
      "-c",
      "filter.b.c.process=",
      "-c",
      "filter.b.c.required=false",
      "-c",
      "core.quotePath=false",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=dirty",
    ]);
  });

  it("skips status when a filter name contains =", async () => {
    let statusCalled = false;
    const fakeRun: RunGit = async (_dir, args) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "filter.a=b.clean\0";
      if (args.includes("status")) {
        statusCalled = true;
        return "";
      }
      return null;
    };
    const res = await gitCrosscheck(
      { dir: "/repo", branch: "unknown", startedAt: null, endedAtMs: 0, sessionFiles: [] },
      fakeRun,
    );
    expect(statusCalled).toBe(false);
    expect(res.uncommitted).toEqual([]);
    expect(res.available).toBe(true);
    expect(res.notes).toContain(skipNote);
  });

  it("skips status when the config list read is null", async () => {
    let statusCalled = false;
    const fakeRun: RunGit = async (_dir, args) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return null;
      if (args.includes("status")) {
        statusCalled = true;
        return "";
      }
      return null;
    };
    const res = await gitCrosscheck(
      { dir: "/repo", branch: "unknown", startedAt: null, endedAtMs: 0, sessionFiles: [] },
      fakeRun,
    );
    expect(statusCalled).toBe(false);
    expect(res.uncommitted).toEqual([]);
    expect(res.available).toBe(true);
    expect(res.notes).toContain(unreadNote);
    expect(res.notes).not.toContain(skipNote);
  });

  it("skips status when a filter name contains a UTF-8 replacement character", async () => {
    let statusCalled = false;
    const fakeRun: RunGit = async (_dir, args) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return "/repo\n";
      if (args[0] === "config") return "filter.\uFFFD.clean\0";
      if (args.includes("status")) {
        statusCalled = true;
        return "";
      }
      return null;
    };
    const res = await gitCrosscheck(
      { dir: "/repo", branch: "unknown", startedAt: null, endedAtMs: 0, sessionFiles: [] },
      fakeRun,
    );
    expect(statusCalled).toBe(false);
    expect(res.uncommitted).toEqual([]);
    expect(res.available).toBe(true);
    expect(res.notes).toContain(skipNote);
    expect(res.notes).not.toContain(unreadNote);
  });
});

describe("sessionRepoRoot", () => {
  it("calls runGit with rev-parse --show-toplevel and realpaths the result", async () => {
    const calls: { dir: string; args: readonly string[] }[] = [];
    const fakeRun: RunGit = async (dir, args) => {
      calls.push({ dir, args });
      return "/tmp/not-the-real-path\n";
    };
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-session-root-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "f.txt"), "x\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      const sub = join(repo, "packages", "web");
      mkdirSync(sub, { recursive: true });
      const root = await sessionRepoRoot(sub);
      expect(root).toBe(repo);
      const mocked = await sessionRepoRoot(sub, fakeRun);
      expect(calls).toEqual([{ dir: sub, args: ["rev-parse", "--show-toplevel"] }]);
      expect(mocked).toBe("/tmp/not-the-real-path");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("returns null when git is missing or the directory is not a repo", async () => {
    expect(await sessionRepoRoot("/not-a-repo", async () => null)).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), "lgtm-not-git-"));
    try {
      expect(await sessionRepoRoot(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
