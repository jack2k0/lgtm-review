import { execFileSync, type execFile } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GIT_SAFE_ARGS } from "@lgtm/core/node";
import { listFiles } from "./map.js";

describe("listFiles", () => {
  it("passes --no-optional-locks as the first git argument", async () => {
    let seen: readonly string[] = [];
    const exec = ((_cmd: string, args: readonly string[], _opts: unknown, cb: (e: Error | null, out: string) => void) => {
      seen = args;
      cb(null, "a.ts\0");
    }) as unknown as typeof execFile;
    expect(await listFiles("/x", { exec })).toEqual(["a.ts"]);
    expect(seen[0]).toBe("--no-optional-locks");
  });

  it("passes GIT_SAFE_ARGS first", async () => {
    let seen: readonly string[] = [];
    const exec = ((_cmd: string, args: readonly string[], _opts: unknown, cb: (e: Error | null, out: string) => void) => {
      seen = args;
      cb(null, "a.ts\0");
    }) as unknown as typeof execFile;
    expect(await listFiles("/x", { exec })).toEqual(["a.ts"]);
    expect([...seen.slice(0, GIT_SAFE_ARGS.length)]).toEqual([
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "log.showSignature=false",
    ]);
  });

  it("does not run a configured fsmonitor and still lists files", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-lsfiles-fsm-")));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "a.ts"), "export {}\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      const marker = join(repo, "fsmonitor-ran");
      execFileSync("git", ["-C", repo, "config", "core.fsmonitor", `touch ${marker}; false`], { stdio: "ignore" });
      const listed = await listFiles(repo);
      expect(listed).toEqual(["a.ts"]);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
