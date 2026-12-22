import { spawnSync } from "node:child_process";
import { symlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { archiveDirFor, projectDirFor } from "@lgtm/core/node";
import type { SessionAnalysis, SessionsResponse } from "@lgtm/core";
import { startServer, type RunningServer } from "./server.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "../dist/cli.js");
const PROJECT = "/home/user/myproject";

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("node", [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
}

/** GET with the server token. `json` is taken to be the response type the caller names. */
function get<T>(s: RunningServer, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, unknown>; json: T }> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = {
      Host: `127.0.0.1:${s.port}`,
      "X-Lgtm-Token": s.token,
      ...headers,
    };
    request({ host: "127.0.0.1", port: s.port, path, headers: reqHeaders }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: (b ? JSON.parse(b) : null) as T }));
    })
      .on("error", reject)
      .end();
  });
}

describe("CLI flag validation for archive", () => {
  test("empty --archive-dir errors with exit 1", () => {
    const r = run(["--archive-dir", ""]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("lgtm-review: --archive-dir needs a directory path");
  });

  test.each([
    ["--list"],
    ["--json"],
    ["--summary"],
    ["--export", "abc"],
    ["--session", "abc"],
    ["--out", "file.html"],
    ["--force"],
    ["--no-diffs"],
    ["--no-titles"],
    ["--port", "8080"],
    ["--no-open"],
  ])("--archive cannot be combined with %s (exit 1)", (...flag) => {
    const r = run(["--archive", ...flag]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("lgtm-review: --archive cannot be combined with");
  });
});

describe("E2E archive mirroring and reader integration", () => {
  test("mirrors sessions and subagents, readers see archived copies after live is deleted, ETags change", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "lgtm-archive-e2e-"));
    try {
      const projectsDir = join(tmp, "projects");
      const archiveRoot = join(tmp, "archive");
      const projectDir = projectDirFor(PROJECT, projectsDir);
      const archiveDir = archiveDirFor(projectDir, archiveRoot);
      mkdirSync(projectDir, { recursive: true });

      // 1. Setup a normal session and a session with subagents
      const s1Path = join(projectDir, "s1111111-normal.jsonl");
      writeFileSync(
        s1Path,
        JSON.stringify({ type: "user", message: { role: "user", content: "hello world" } }) + "\n",
      );

      const sSubDir = join(projectDir, "s2222222-sub", "subagents");
      mkdirSync(sSubDir, { recursive: true });
      const sSubPath = join(projectDir, "s2222222-sub.jsonl");
      writeFileSync(
        sSubPath,
        JSON.stringify({ type: "user", message: { role: "user", content: "call agent" } }) +
          "\n" +
          JSON.stringify({
            type: "assistant",
            message: {
              role: "assistant",
              content: [{ type: "tool_use", id: "toolu_e2e_1", name: "Agent", input: { prompt: "sub task" } }],
            },
          }) +
          "\n",
      );
      writeFileSync(
        join(sSubDir, "agent-sub1.jsonl"),
        JSON.stringify({ type: "user", message: { role: "user", content: "subagent inner work" } }) + "\n",
      );
      writeFileSync(
        join(sSubDir, "agent-sub1.meta.json"),
        JSON.stringify({ toolUseId: "toolu_e2e_1", description: "subagent description" }),
      );

      // Start a server while live files exist
      const srv = await startServer({
        dir: PROJECT,
        projectsDir,
        archiveDir,
        webRoot: join(tmp, "no-web"),
      });

      try {
        // Initial list fetch over API
        const initialRes = await get<SessionsResponse>(srv, "/api/sessions");
        expect(initialRes.status).toBe(200);
        expect(initialRes.json.sessions).toHaveLength(2);
        expect(initialRes.json.sessions.every((s) => !s.archived)).toBe(true);
        const liveEtag = initialRes.headers.etag as string;
        expect(liveEtag).toBeTruthy();

        // Check conditional 304 while live files are unchanged
        const cond304 = await get<SessionsResponse>(srv, "/api/sessions", { "if-none-match": liveEtag });
        expect(cond304.status).toBe(304);

        // 2. Run --archive
        const archRun = run([
          "--archive",
          "--dir",
          PROJECT,
          "--projects-dir",
          projectsDir,
          "--archive-dir",
          archiveRoot,
        ]);
        expect(archRun.status).toBe(0);
        expect(archRun.stdout).toContain("archived 4 new or updated, 0 unchanged");
        expect(archRun.stdout).toContain(`-> ${archiveDir}`);

        // Verify files exist in archiveDir
        expect(existsSync(join(archiveDir, "s1111111-normal.jsonl"))).toBe(true);
        expect(existsSync(join(archiveDir, "s2222222-sub.jsonl"))).toBe(true);
        expect(existsSync(join(archiveDir, "s2222222-sub", "subagents", "agent-sub1.jsonl"))).toBe(true);
        expect(existsSync(join(archiveDir, "s2222222-sub", "subagents", "agent-sub1.meta.json"))).toBe(true);

        // 3. Delete live files (simulate Claude Code cleanup)
        unlinkSync(s1Path);
        unlinkSync(sSubPath);
        rmSync(join(projectDir, "s2222222-sub"), { recursive: true, force: true });

        // 4. Verify API reflects archived sessions and list ETag changes (D5)
        const afterDeleteRes = await get<SessionsResponse>(srv, "/api/sessions");
        expect(afterDeleteRes.status).toBe(200);
        expect(afterDeleteRes.json.sessions).toHaveLength(2);
        for (const s of afterDeleteRes.json.sessions) {
          expect(s.archived).toBe(true);
        }
        const archivedEtag = afterDeleteRes.headers.etag as string;
        expect(archivedEtag).toBeTruthy();
        expect(archivedEtag).not.toBe(liveEtag);

        // Sending old live ETag gets 200 with new content
        const oldEtagReq = await get<SessionsResponse>(srv, "/api/sessions", { "if-none-match": liveEtag });
        expect(oldEtagReq.status).toBe(200);

        // Single session detail route carries archived: true
        const s1Detail = await get<SessionAnalysis>(srv, "/api/sessions/s1111111-normal");
        expect(s1Detail.status).toBe(200);
        expect(s1Detail.json.archived).toBe(true);

        // Subagent session detail route carries archived: true and still merges subagent
        const subDetail = await get<SessionAnalysis>(srv, "/api/sessions/s2222222-sub");
        expect(subDetail.status).toBe(200);
        expect(subDetail.json.archived).toBe(true);
        expect(subDetail.json.warnings).toEqual([]);

        // 5. Test CLI --list shows "(archived)"
        const listRun = run([
          "--list",
          "--dir",
          PROJECT,
          "--projects-dir",
          projectsDir,
          "--archive-dir",
          archiveRoot,
        ], { NO_COLOR: "1" });
        expect(listRun.status).toBe(0);
        expect(listRun.stdout).toContain("s1111111");
        expect(listRun.stdout).toContain("(archived)");
        expect(listRun.stdout).toContain("s2222222");

        // 6. Test CLI --json has archived: true
        const jsonRun = run([
          "--list",
          "--json",
          "--dir",
          PROJECT,
          "--projects-dir",
          projectsDir,
          "--archive-dir",
          archiveRoot,
        ]);
        expect(jsonRun.status).toBe(0);
        const parsed = JSON.parse(jsonRun.stdout) as SessionsResponse;
        expect(parsed.sessions).toHaveLength(2);
        expect(parsed.sessions.every((s) => s.archived === true)).toBe(true);

        // 7. Test CLI --export works on an archived session
        const exportPath = join(tmp, "exported-archive.html");
        const exportRun = run([
          "--export",
          "s1111111",
          "--out",
          exportPath,
          "--dir",
          PROJECT,
          "--projects-dir",
          projectsDir,
          "--archive-dir",
          archiveRoot,
        ]);
        expect(exportRun.status).toBe(0);
        expect(existsSync(exportPath)).toBe(true);
        expect(readFileSync(exportPath, "utf8")).toContain("<!doctype html>");

        // 8. Test CLI --summary works on an archived session
        const summaryRun = run([
          "--summary",
          "--session",
          "s1111111",
          "--dir",
          PROJECT,
          "--projects-dir",
          projectsDir,
          "--archive-dir",
          archiveRoot,
        ]);
        expect(summaryRun.status).toBe(0);
        expect(summaryRun.stdout).toContain("Review summary");
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("--archive refuses unsafe archive dirs", () => {
  test("archive dir inside the repository or the projects dir exits 1", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-unsafe-")));
    try {
      const repo = join(tmp, "repo");
      const projectsDir = join(tmp, "projects");
      mkdirSync(repo, { recursive: true });
      mkdirSync(projectDirFor(repo, projectsDir), { recursive: true });
      const base = ["--archive", "--no-worktrees", "--dir", repo, "--projects-dir", projectsDir];

      let r = run([...base, "--archive-dir", join(repo, "nested", "arch")]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("inside the repository");
      expect(existsSync(join(repo, "nested"))).toBe(false);

      r = run([...base, "--archive-dir", projectsDir]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("projects dir");

      // a symlink into the repo is resolved
      symlinkSync(repo, join(tmp, "link"));
      r = run([...base, "--archive-dir", join(tmp, "link", "arch")]);
      expect(r.status).toBe(1);

      r = run([...base, "--archive-dir", join(tmp, "ok-archive")]);
      expect(r.status).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("--archive refuses archive dirs inside the repository, '..' names included", () => {
  test("--archive-dir <repo>/..arch exits 1 and is not created", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-dots-")));
    try {
      const repo = join(tmp, "repo");
      const projectsDir = join(tmp, "projects");
      mkdirSync(repo, { recursive: true });
      mkdirSync(projectDirFor(repo, projectsDir), { recursive: true });
      const r = run(["--archive", "--no-worktrees", "--dir", repo, "--projects-dir", projectsDir, "--archive-dir", join(repo, "..arch")]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("inside the repository");
      expect(existsSync(join(repo, "..arch"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("a refusal for one worktree means no worktree is archived", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-wt-")));
    try {
      const repo = join(tmp, "repo");
      const wt = join(tmp, "wt");
      const projectsDir = join(tmp, "projects");
      mkdirSync(repo, { recursive: true });
      const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "init");
      git("worktree", "add", "-q", wt, "-b", "side");
      for (const d of [repo, wt]) {
        mkdirSync(projectDirFor(d, projectsDir), { recursive: true });
        writeFileSync(join(projectDirFor(d, projectsDir), "11111111-1111-4111-8111-111111111111.jsonl"), "{}\n");
      }
      // the archive root sits inside the second worktree only (as a '..' name)
      const root = join(wt, "..arch");
      const r = run(["--archive", "--dir", repo, "--projects-dir", projectsDir, "--archive-dir", root]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("inside the repository");
      expect(existsSync(root)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});


test("archive refuses a checkout sibling when --dir is a subdirectory", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-subdir-")));
  try {
    const repo = join(tmp, "repo");
    const subdir = join(repo, "sub");
    const projectsDir = join(tmp, "projects");
    const destination = join(repo, "archive");
    mkdirSync(subdir, { recursive: true });
    execFileSync("git", ["init", "-q", repo]);
    const project = projectDirFor(subdir, projectsDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session.jsonl"), "{}\n");

    const result = run(["--archive", "--no-worktrees", "--dir", subdir, "--projects-dir", projectsDir, "--archive-dir", destination]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("inside the repository");
    expect(existsSync(destination)).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test.each([
  { checkoutName: "checkout ", redirected: false },
  { checkoutName: "checkout", redirected: true },
].filter(({ redirected }) => redirected || process.platform !== "win32"))(
  "archive refuses a checkout sibling with checkout name $checkoutName and Git redirect $redirected",
  ({ checkoutName, redirected }) => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-checkout-")));
    try {
      const repo = join(tmp, checkoutName);
      const subdir = join(repo, "sub");
      const projectsDir = join(tmp, "projects");
      const destination = join(repo, "archive");
      mkdirSync(subdir, { recursive: true });
      execFileSync("git", ["init", "-q", repo]);
      const project = projectDirFor(subdir, projectsDir);
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "session.jsonl"), "{}\n");

      const env: Record<string, string> = {};
      if (redirected) {
        const other = join(tmp, "other");
        execFileSync("git", ["init", "-q", other]);
        env.GIT_DIR = join(other, ".git");
        env.GIT_WORK_TREE = other;
      }
      const result = run(["--archive", "--no-worktrees", "--dir", subdir, "--projects-dir", projectsDir, "--archive-dir", destination], env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("inside the repository");
      expect(existsSync(destination)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")("archive follows a symlinked --dir to the nearest worktree Git file", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-worktree-")));
  try {
    const outer = join(tmp, "outer");
    const worktree = join(outer, "linked");
    const subdir = join(worktree, "sub");
    const alias = join(tmp, "alias");
    const projectsDir = join(tmp, "projects");
    const gitDir = join(outer, ".git", "worktrees", "linked");
    mkdirSync(subdir, { recursive: true });
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    symlinkSync(subdir, alias);
    const project = projectDirFor(subdir, projectsDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session.jsonl"), "{}\n");
    const args = ["--archive", "--no-worktrees", "--dir", alias, "--projects-dir", projectsDir, "--archive-dir"];

    const forbidden = join(worktree, "archive");
    const denied = run([...args, forbidden]);
    expect(denied.status).toBe(1);
    expect(denied.stderr).toContain("inside the repository");
    expect(existsSync(forbidden)).toBe(false);

    const allowed = join(outer, "archive");
    expect(run([...args, allowed]).status).toBe(0);
    expect(readFileSync(join(archiveDirFor(project, allowed), "session.jsonl"), "utf8")).toBe("{}\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("archive protects a non-checkout --dir despite redirected Git lookup", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-redirect-")));
  try {
    const selected = join(tmp, "selected");
    const projectsDir = join(tmp, "projects");
    const other = join(tmp, "other");
    const forbidden = join(selected, "archive");
    const allowed = join(other, "archive");
    mkdirSync(selected);
    execFileSync("git", ["init", "-q", other]);
    const project = projectDirFor(selected, projectsDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session.jsonl"), "{}\n");

    const args = ["--archive", "--no-worktrees", "--dir", selected, "--projects-dir", projectsDir, "--archive-dir"];
    const env = { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other };
    const denied = run([...args, forbidden], env);
    expect(denied.status).toBe(1);
    expect(denied.stderr).toContain("inside the repository");
    expect(existsSync(forbidden)).toBe(false);

    expect(run([...args, allowed], env).status).toBe(0);
    expect(readFileSync(join(archiveDirFor(project, allowed), "session.jsonl"), "utf8")).toBe("{}\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("archive refuses to write when checkout marker inspection fails", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-guard-error-")));
  try {
    const selected = join(tmp, "file");
    const projectsDir = join(tmp, "projects");
    const destination = join(tmp, "archive");
    writeFileSync(selected, "");
    const project = projectDirFor(selected, projectsDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session.jsonl"), "{}\n");
    const result = run(["--archive", "--no-worktrees", "--dir", selected, "--projects-dir", projectsDir, "--archive-dir", destination]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot check checkout boundary");
    expect(existsSync(destination)).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("missing --dir with no sessions exits 1, prints the message, and creates no archive", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-archive-missing-")));
  try {
    const gone = join(tmp, "gone");
    const projectsDir = join(tmp, "projects");
    const archiveRoot = join(tmp, "archive");
    mkdirSync(projectsDir);
    const r = run(["--archive", "--dir", gone, "--projects-dir", projectsDir, "--archive-dir", archiveRoot]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`lgtm-review: directory does not exist: ${gone}`);
    expect(existsSync(archiveRoot)).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
