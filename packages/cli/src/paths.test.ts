import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isInside, realResolve, repoDirOpts } from "./paths.js";

const canChmod = process.platform !== "win32" && process.getuid?.() !== 0;

describe("isInside", () => {
  const repo = "/work/repo";

  test("equal path and plain children are inside", () => {
    expect(isInside(repo, repo)).toBe(true);
    expect(isInside(`${repo}/src/a.ts`, repo)).toBe(true);
  });

  test("a child whose name starts with '..' is inside", () => {
    expect(isInside(`${repo}/..name`, repo)).toBe(true);
    expect(isInside(`${repo}/..cache/x`, repo)).toBe(true);
    expect(isInside(`${repo}/...`, repo)).toBe(true);
  });

  test("parents, '..' and siblings are outside", () => {
    expect(isInside(`${repo}/../x`, repo)).toBe(false);
    expect(isInside("/work", repo)).toBe(false);
    expect(isInside("/work/repo2", repo)).toBe(false);
    expect(isInside("/elsewhere/repo", repo)).toBe(false);
  });

  test("a different Windows drive is outside", () => {
    expect(isInside("D:\\path\\file", "C:\\path")).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a colon in a POSIX child name is ordinary", () => {
    expect(isInside(`${repo}/a:b/file`, repo)).toBe(true);
  });
});

describe("realResolve", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const t of temps.splice(0)) {
      try {
        chmodSync(join(t, "locked"), 0o700);
      } catch {
        // not created
      }
      rmSync(t, { recursive: true, force: true });
    }
  });
  function scratch(): string {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-paths-")));
    temps.push(d);
    return d;
  }

  test("a missing tail resolves through the nearest existing parent", () => {
    const d = scratch();
    expect(realResolve(join(d, "a", "b"))).toBe(join(d, "a", "b"));
  });

  test("a symlink loop (ELOOP) is rethrown, not walked past", () => {
    const d = scratch();
    symlinkSync(join(d, "b"), join(d, "a"));
    symlinkSync(join(d, "a"), join(d, "b"));
    expect(() => realResolve(join(d, "a", "x"))).toThrow(/ELOOP/);
  });

  test("a file in the middle of the path (ENOTDIR) is rethrown", () => {
    const d = scratch();
    writeFileSync(join(d, "file"), "x");
    expect(() => realResolve(join(d, "file", "sub"))).toThrow(/ENOTDIR/);
  });

  test.skipIf(!canChmod)("an unreadable parent (EACCES) is rethrown", () => {
    const d = scratch();
    mkdirSync(join(d, "locked"));
    chmodSync(join(d, "locked"), 0o000);
    expect(() => realResolve(join(d, "locked", "child"))).toThrow(/EACCES/);
  });

  test.skipIf(process.platform !== "darwin")("a different case spelling resolves to the canonical one (macOS)", () => {
    const d = scratch();
    mkdirSync(join(d, "MixedCase"));
    expect(realResolve(join(d, "mixedcase"))).toBe(join(d, "MixedCase"));
  });

  test("a symlink to the repo resolves to the repo, so isInside sees through it", () => {
    const d = scratch();
    mkdirSync(join(d, "repo"));
    symlinkSync(join(d, "repo"), join(d, "link"));
    expect(isInside(realResolve(join(d, "link", "..c")), realResolve(join(d, "repo")))).toBe(true);
  });

  test("repoDirOpts does not throw on a path that cannot be resolved", () => {
    const d = scratch();
    symlinkSync(join(d, "b"), join(d, "a"));
    symlinkSync(join(d, "a"), join(d, "b"));
    expect(repoDirOpts(join(d, "a", "x"))).toEqual({ repoDir: join(d, "a", "x") });
  });
});
