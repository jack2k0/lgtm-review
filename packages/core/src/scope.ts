import { normalizePath } from "./shell-edits.js";

/** A check's resolved scope: where it ran and how to show it. */
export interface ResolvedScope {
  /** Absolute, normalised paths the check ran on. */
  roots: string[];
  /** Roots relative to the session root ("…/a/b" for roots outside it), at most two then "+N", <= 60 chars. */
  label: string;
  /** Root of the agent worktree the check ran in; it covers only files under that worktree. */
  worktree?: string;
  /** The check's scope could not be placed (a named package filter, an unknown `cd`): it covers no edited file. */
  unplaced?: true;
  /** Package names (without scope, lower case) the unplaced filter selects; a file in a package directory of that name is covered. */
  names?: string[];
}

/** Label of the scope of a check that could not be placed. */
export const UNPLACED_LABEL = "unplaced scope";

/** Reason / out-of-scope label for an edit the whole-project check did not cover because it is outside the session tree. */
export const OUTSIDE_TREE_NOTE = "outside the session tree";

/** Folder names that hold tests; a root made only of these is the whole test suite. */
const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e"]);
/** Folder names whose child is a workspace package or app (`packages/web`). */
const PACKAGE_CONTAINERS = new Set(["packages", "apps", "libs", "services"]);

export const SCOPE_LABEL_MAX = 60;

export const isAbs = (p: string): boolean => p.startsWith("/");

/** Prefix that every path inside `dir` starts with. */
const childPrefix = (dir: string): string => (dir.endsWith("/") ? dir : `${dir}/`);

/**
 * Resolves the raw roots of a check (as written in the command) against the working directory of
 * the tool call (`base`) and the session root. Returns `null` when the check cannot be placed or
 * when it covers the whole project (the session root, an ancestor of it, or the test suite).
 */
export function resolveScope(raw: readonly string[] | null, base: string | null, sessionRoot: string | null): ResolvedScope | null {
  if (raw === null || raw.length === 0) return null;
  if (base === null || !isAbs(base)) return null;
  if (sessionRoot === null || !isAbs(sessionRoot)) return null;
  const session = normalizePath(sessionRoot);
  const sessionPrefix = childPrefix(session);
  const roots: string[] = [];
  for (const r of raw) {
    const root = normalizePath(isAbs(r) ? r : `${base}/${r}`);
    if (root === "/" || root === session || session.startsWith(childPrefix(root))) return null;
    if (root.startsWith(sessionPrefix)) {
      const rel = root.slice(sessionPrefix.length).split("/");
      if (rel.every((seg) => TEST_DIRS.has(seg.toLowerCase()))) return null;
    }
    if (!roots.includes(root)) roots.push(root);
  }
  return { roots, label: labelOf(roots, sessionPrefix) };
}

/**
 * Scope of a check as `placeCheckScope` reported it, resolved against the working directory and the session
 * root. `null` is the whole project (a root-level run). A scope that cannot be placed is not the whole project:
 * it covers no edited file (S-37), and so is a root list that cannot be resolved because the directory is unknown.
 */
export function resolveCheckScope(placed: readonly string[] | "whole" | { unplaced: readonly string[] }, base: string | null, sessionRoot: string | null): ResolvedScope | null {
  if (placed === "whole") return null;
  if (!Array.isArray(placed)) return unplacedScope((placed as { unplaced: readonly string[] }).unplaced);
  const resolved = resolveScope(placed, base, sessionRoot);
  if (resolved !== null) return resolved;
  const known = base !== null && isAbs(base) && sessionRoot !== null && isAbs(sessionRoot);
  return known ? null : unplacedScope([]);
}

/** Scope of a check that selects packages by name: no roots; it covers a file only through `names`. */
export function unplacedScope(names: readonly string[], worktree?: string): ResolvedScope {
  const scope: ResolvedScope = { roots: [], label: UNPLACED_LABEL, unplaced: true, names: [...names] };
  if (worktree !== undefined) scope.worktree = worktree;
  return scope;
}

function labelOf(roots: readonly string[], sessionPrefix: string): string {
  const parts = roots.map((root) => (root.startsWith(sessionPrefix) ? root.slice(sessionPrefix.length) : outsideLabel(root)));
  const extra = parts.length - 2;
  let label = parts.slice(0, 2).join(", ");
  if (extra > 0) label += ` +${extra}`;
  if (label.length > SCOPE_LABEL_MAX) label = `${label.slice(0, SCOPE_LABEL_MAX - 1)}…`;
  return label;
}

/** Root of the agent worktree (`<repo>/.claude/worktrees/<id>`) that contains `path`, or null outside every one. */
export function agentWorktreeRoot(path: string | null): string | null {
  if (path === null || !isAbs(path)) return null;
  const m = /^(.*?\/\.claude\/worktrees\/[^/]+)(?:\/|$)/.exec(normalizePath(path));
  return m === null ? null : (m[1] as string);
}

/**
 * Scope of a check that ran inside an agent worktree: the worktree root, or the directories inside
 * it the command named. The worktree never held the main checkout's files, so it covers none of them.
 */
export function resolveWorktreeScope(raw: readonly string[] | null, base: string, worktree: string, sessionRoot: string | null): ResolvedScope {
  const inner = resolveScope(raw, base, worktree);
  const prefix = childPrefix(worktree);
  const roots = inner === null ? [] : inner.roots.filter((r) => r.startsWith(prefix));
  if (roots.length === 0) roots.push(worktree);
  const session = sessionRoot !== null && isAbs(sessionRoot) ? childPrefix(normalizePath(sessionRoot)) : "/";
  return { roots, label: labelOf(roots, session), worktree };
}

/** Last two segments of a path outside the session root, shown with a leading ellipsis. */
function outsideLabel(root: string): string {
  const segs = root.split("/").filter((s) => s !== "");
  return `…/${segs.slice(-2).join("/")}`;
}

/** Stem of a file name: up to the first dot, lower-cased, without a `test_` prefix or `_test`/`_spec` suffix. */
function stemOf(name: string): string {
  // A split always has a first piece.
  let stem = name.split(".")[0]!.toLowerCase();
  if (stem.startsWith("test_")) stem = stem.slice("test_".length);
  stem = stem.replace(/_(test|spec)$/, "");
  return stem;
}

/** Does the file name follow a test naming convention (`cart.test.ts`, `test_cart.py`, `cart_test.go`, `CartTest.java`)? */
function isTestFileName(name: string): boolean {
  return (
    /\.(?:test|spec)\.[^.]*$/i.test(name) ||
    /^test_.+\.[^.]+$/i.test(name) ||
    /_(?:test|spec)\.[^.]+$/i.test(name) ||
    /(?:Test|Tests|Spec)\.[^.]+$/.test(name)
  );
}

/** Is this root a test file, or does it live under a test directory? */
function isTestRoot(root: string): boolean {
  const segs = root.split("/").filter((s) => s !== "");
  const last = segs[segs.length - 1];
  if (last !== undefined && isTestFileName(last)) return true;
  return segs.some((s) => TEST_DIRS.has(s.toLowerCase()));
}

/** Nearest `<container>/<name>` part of an absolute path, or null when it is outside every package container. */
function packageOf(path: string): string | null {
  const segs = path.split("/").filter((s) => s !== "");
  for (let i = segs.length - 2; i >= 0; i--) {
    if (PACKAGE_CONTAINERS.has((segs[i] as string).toLowerCase())) return `/${segs.slice(0, i + 2).join("/")}`;
  }
  return null;
}

/** The name a root is matched by when it is outside the file's own prefix, or null when it has none. */
function keyOf(root: string): string | null {
  const segs = root.split("/").filter((s) => s !== "");
  if (segs.length === 0) return null;
  const last = segs[segs.length - 1] as string;
  if (last.includes(".")) return stemOf(last);
  const lower = last.toLowerCase();
  const parent = segs[segs.length - 2];
  // `packages/e2e` is a test package, not the whole `packages` container.
  if (TEST_DIRS.has(lower) && parent !== undefined && PACKAGE_CONTAINERS.has(parent.toLowerCase())) return lower;
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = (segs[i] as string).toLowerCase();
    if (!TEST_DIRS.has(seg)) return seg;
  }
  return null;
}

function hasExtension(path: string): boolean {
  const segs = path.split("/").filter((s) => s !== "");
  const last = segs[segs.length - 1];
  return last !== undefined && last.includes(".");
}

/** Does a check that ran on `root` cover the edited `file`? Both absolute. */
export function scopeCovers(root: string, file: string): boolean {
  // An agent worktree is its own tree: a root in it covers only files in the same worktree, and a root outside it none of its files.
  if (agentWorktreeRoot(root) !== agentWorktreeRoot(file)) return false;
  if (file === root || file.startsWith(childPrefix(root))) return true;
  const key = keyOf(root);
  if (key === null) return false;
  // Path-key matching (a stem, or a directory name such as `api`) never crosses into another package.
  if (packageOf(root) !== packageOf(file)) return false;
  const segs = file.split("/").filter((s) => s !== "");
  if (segs.length === 0) return false;
  const name = segs[segs.length - 1] as string;
  if (isTestRoot(root) && stemOf(name) === key) return true;
  if (!hasExtension(root) || isTestRoot(root)) {
    return segs.slice(0, -1).some((d) => d.toLowerCase() === key);
  }
  return false;
}

/**
 * Does a check with this scope cover the edited `file`? Only inside the tree it ran in (the main checkout, or its own agent
 * worktree); an unplaced filter covers the files of a package directory named like the package (`@acme/core` and `packages/core`).
 */
export function scopeCoversPath(scope: ResolvedScope, file: string): boolean {
  if (agentWorktreeRoot(file) !== (scope.worktree ?? null)) return false;
  if (scope.unplaced === true) {
    const pkg = packageOf(file);
    const dir = pkg === null ? undefined : pkg.slice(pkg.lastIndexOf("/") + 1).toLowerCase();
    return dir !== undefined && (scope.names ?? []).includes(dir);
  }
  return scope.roots.some((r) => scopeCovers(r, file));
}

/** Tree roots: the git toplevel (and its logical, symlinked spelling), or the session root. */
export type TreeRoots = string | null | undefined | readonly (string | null | undefined)[];

/** A path that starts with the home directory (`~`, `~/x`); `~tmp.ts` is an ordinary relative name. */
const isHomePath = (p: string): boolean => /^~(?:\/|$)/.test(p);

/**
 * Is `path` inside the session tree? `tree` is the git toplevel when known, otherwise the session root.
 * `sessionRoot` is kept as an extra prefix so a symlinked session dir still matches after `tree` is realpath'd.
 * An unknown tree (`null` / relative) does not create gaps. A `~/…` path never does either: the home directory is unknown.
 */
export function inSessionTree(path: string, tree: TreeRoots, sessionRoot?: string | null): boolean {
  const prefixes: string[] = [];
  const roots = Array.isArray(tree) ? tree : [tree];
  for (const x of [...roots, sessionRoot]) {
    if (x !== null && x !== undefined && isAbs(x)) {
      const n = normalizePath(x);
      if (!prefixes.includes(n)) prefixes.push(n);
    }
  }
  if (isHomePath(path)) return true;
  if (prefixes.length === 0) return true;
  if (!isAbs(path)) return true;
  const p = normalizePath(path);
  return prefixes.some((t) => p === t || p.startsWith(childPrefix(t)));
}

export interface ScopeCheck {
  /** Sequence number at which the check finished. */
  coveredSeq: number;
  passed: boolean;
  /** `null` when the check covers the whole project of the main tree (never a file in an agent worktree). */
  scope: ResolvedScope | null;
  /** Edited files the tree had reverted (stash, checkout, restore) when the check ran: it proves nothing about them. */
  reverted?: ReadonlySet<string>;
}

export interface EditedFile {
  path: string;
  /** Sequence number of the file's last edit. */
  lastSeq: number;
}

/**
 * Paths of edited files that no passing check finishing after their last edit covers, in input order.
 * Relative paths (for example the shell-edit placeholder) are never gaps.
 */
export function scopeGaps(
  files: readonly EditedFile[],
  checks: readonly ScopeCheck[],
  tree?: TreeRoots,
  sessionRoot?: string | null,
): string[] {
  const gaps: string[] = [];
  for (const f of files) {
    if (!isAbs(f.path) && !isHomePath(f.path)) continue;
    const covered = checks.some(
      (c) =>
        c.passed &&
        c.coveredSeq > f.lastSeq &&
        c.reverted?.has(f.path) !== true &&
        (c.scope === null
          ? agentWorktreeRoot(f.path) === null && inSessionTree(f.path, tree, sessionRoot)
          : scopeCoversPath(c.scope, f.path)),
    );
    if (!covered) gaps.push(f.path);
  }
  return gaps;
}
