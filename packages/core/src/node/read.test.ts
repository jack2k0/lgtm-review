import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { bash, edit, prompt, resetIds } from "../testing/records.js";
import { analyzeFile } from "./read.js";

const workspaceRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../../../.."));

function stampCwd(lines: string[], cwd: string): string[] {
  return lines.map((l) => {
    const o = JSON.parse(l) as Record<string, unknown>;
    o.cwd = cwd;
    return JSON.stringify(o);
  });
}

function initRepo(dir: string): void {
  const git = (...a: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", dir, ...a], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
}

describe("analyzeFile session tree (H2)", () => {
  test("a session started in packages/web covers a core edit after a whole check when git toplevel is injected", async () => {
    const repo = realpathSync(mkdtempSync(join(workspaceRoot, ".tmp-h2-")));
    try {
      initRepo(repo);
      const web = join(repo, "packages", "web");
      mkdirSync(web, { recursive: true });
      mkdirSync(join(repo, "packages", "core"), { recursive: true });
      resetIds();
      const file = join(repo, "s.jsonl");
      const core = join(repo, "packages", "core", "a.ts");
      writeFileSync(file, stampCwd([prompt("q"), ...edit("e1", core), ...bash("b1", "pnpm -r test")], web).join("\n") + "\n");
      const a = await analyzeFile(file, { sessionId: "s", file: "s.jsonl" });
      expect(a.prompts[0]?.status).toBe("checked");
      expect(a.prompts[0]?.hints.filter((h) => h.rule === "check-scope")).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("a symlinked session dir is covered after realpath of the git toplevel", async () => {
    const realRepo = realpathSync(mkdtempSync(join(workspaceRoot, ".tmp-h2-real-")));
    const linkParent = mkdtempSync(join(workspaceRoot, ".tmp-h2-sym-"));
    const link = join(linkParent, "session");
    try {
      initRepo(realRepo);
      mkdirSync(join(realRepo, "src"), { recursive: true });
      symlinkSync(realRepo, link);
      resetIds();
      const file = join(realRepo, "s.jsonl");
      const edited = join(realRepo, "src", "a.ts");
      writeFileSync(file, stampCwd([prompt("q"), ...edit("e1", edited), ...bash("b1", "pnpm test")], link).join("\n") + "\n");
      const a = await analyzeFile(file, { sessionId: "s", file: "s.jsonl" });
      expect(a.prompts[0]?.status).toBe("checked");
      expect(a.prompts[0]?.hints.filter((h) => h.rule === "check-scope")).toEqual([]);
      expect(a.prompts[0]?.reason).toBe("pnpm test passed after last edit");
    } finally {
      rmSync(realRepo, { recursive: true, force: true });
      rmSync(linkParent, { recursive: true, force: true });
    }
  });
});

describe("analyzeFile repoRoot plumbing (S-43 review round 1)", () => {
  const scopeHints = (a: Awaited<ReturnType<typeof analyzeFile>>) => a.prompts[0]?.hints.filter((h) => h.rule === "check-scope") ?? [];

  test("a cwd that first appears after line 20 still yields the git toplevel (F5)", async () => {
    const repo = realpathSync(mkdtempSync(join(workspaceRoot, ".tmp-h2-late-")));
    try {
      initRepo(repo);
      const web = join(repo, "packages", "web");
      mkdirSync(web, { recursive: true });
      mkdirSync(join(repo, "packages", "core"), { recursive: true });
      resetIds();
      const file = join(repo, "s.jsonl");
      const core = join(repo, "packages", "core", "a.ts");
      const junk = Array.from({ length: 25 }, () => JSON.stringify({ type: "summary", summary: "x" }));
      const body = stampCwd([prompt("q"), ...edit("e1", core), ...bash("b1", "pnpm -r test")], web);
      writeFileSync(file, [...junk, ...body].join("\n") + "\n");
      const a = await analyzeFile(file, { sessionId: "s", file: "s.jsonl" });
      expect(a.prompts[0]?.status).toBe("checked");
      expect(scopeHints(a)).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("a directory that was not a repo is looked up again once it is one (F5)", async () => {
    const dir = join(workspaceRoot, `.tmp-h2-null-${process.pid}`);
    const web = join(dir, "packages", "web");
    const file = join(workspaceRoot, `.tmp-h2-null-${process.pid}.jsonl`);
    try {
      resetIds();
      const core = join(dir, "packages", "core", "a.ts");
      writeFileSync(file, stampCwd([prompt("q"), ...edit("e1", core), ...bash("b1", "pnpm -r test")], web).join("\n") + "\n");
      expect(scopeHints(await analyzeFile(file, { sessionId: "s", file: "s.jsonl" }))).toHaveLength(1); // no such dir: no repo
      mkdirSync(web, { recursive: true });
      initRepo(dir);
      expect(scopeHints(await analyzeFile(file, { sessionId: "s", file: "s.jsonl" }))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(file, { force: true });
    }
  });

  test("a session in a subdirectory of a symlinked repo keeps the symlinked spelling in the tree (F7)", async () => {
    const realRepo = realpathSync(mkdtempSync(join(workspaceRoot, ".tmp-h2-sub-real-")));
    const linkParent = mkdtempSync(join(workspaceRoot, ".tmp-h2-sub-sym-"));
    const link = join(linkParent, "session");
    try {
      initRepo(realRepo);
      mkdirSync(join(realRepo, "packages", "web"), { recursive: true });
      mkdirSync(join(realRepo, "packages", "core"), { recursive: true });
      symlinkSync(realRepo, link);
      resetIds();
      const file = join(realRepo, "s.jsonl");
      const core = join(link, "packages", "core", "a.ts");
      writeFileSync(file, stampCwd([prompt("q"), ...edit("e1", core), ...bash("b1", "pnpm -r test")], join(link, "packages", "web")).join("\n") + "\n");
      const a = await analyzeFile(file, { sessionId: "s", file: "s.jsonl" });
      expect(a.prompts[0]?.status).toBe("checked");
      expect(scopeHints(a)).toEqual([]);
    } finally {
      rmSync(realRepo, { recursive: true, force: true });
      rmSync(linkParent, { recursive: true, force: true });
    }
  });
});
