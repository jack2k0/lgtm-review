import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { cutForDisplay } from "../redact.js";
import type { GitCrosscheckResponse, GitFileEntry } from "../schema.js";

export type RunGit = (dir: string, args: readonly string[]) => Promise<string | null>;

/**
 * Fixed flags on every git spawn so a target repo's config cannot run a program
 * (`core.fsmonitor`, protocol helpers, `gpg.program` via `log.showSignature`).
 * `--no-optional-locks` stays first (read-only: no optional index.lock, no stat-cache refresh).
 */
export const GIT_SAFE_ARGS: readonly string[] = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.allow=never",
  "-c",
  "log.showSignature=false",
];

/** Env for every git spawn: blank protocol allow-list and no lazy fetch (overrides `protocol.<name>.allow`). */
export function gitSafeEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" };
}

/** `git ...GIT_SAFE_ARGS -C <dir> <args>` via execFile (read-only; repo config must not run programs) (fixed arguments, no shell, timeout 10 s, maxBuffer 32 MB, windowsHide, utf8, env from gitSafeEnv()); stdout, or null on any failure. */
export const runGit: RunGit = (dir, args) =>
  new Promise((resolve) => {
    try {
      execFile("git", [...GIT_SAFE_ARGS, "-C", dir, ...args], { timeout: 10_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8", env: gitSafeEnv() }, (err, stdout) =>
        resolve(err ? null : stdout),
      );
    } catch {
      resolve(null);
    }
  });

/**
 * Git toplevel of `dir` (`rev-parse --show-toplevel` via `runGit`), realpath'd.
 * Null when `dir` is not a repo or git is missing.
 */
export async function sessionRepoRoot(dir: string, run: RunGit = runGit): Promise<string | null> {
  const out = await run(dir, ["rev-parse", "--show-toplevel"]);
  if (out === null) return null;
  const top = out.trim();
  if (!top) return null;
  try {
    return realpathSync(top);
  } catch {
    return top;
  }
}

/** `git status --porcelain=v1 -z`: entries `XY path`; for renames and copies (`R`/`C` in X or Y) the next NUL field is the source path and is skipped. Status = XY with spaces removed (`M`, `MM`, `A`, `D`, `R`, `??`). */
export function parseStatusZ(out: string): { path: string; status: string }[] {
  if (out === "") return [];
  const entries: { path: string; status: string }[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i];
    if (!item) continue;
    if (item.length < 3) continue;
    const status = item.slice(0, 2).replace(/ /g, "");
    const path = item.slice(3);
    const isRenameOrCopy = item[0] === "R" || item[0] === "C" || item[1] === "R" || item[1] === "C";
    entries.push({ path, status });
    if (isRenameOrCopy) {
      i++;
    }
  }
  return entries;
}

/** `git log -z --name-status --format=%x01%H`: NUL-separated tokens; a token starting with \x01 starts a commit; file entries are `<status>\0<path>` or for renames/copies (`R`/`C`) `<status>\0<old>\0<new>` (the new path is taken, the first letter is the status). Status tokens may have leading newlines from the commit format separator. The first occurrence of a path (newest commit) wins. */
export function parseLogNameStatus(out: string): { commits: number; files: { path: string; status: string }[] } {
  if (out === "") return { commits: 0, files: [] };
  let commits = 0;
  const files: { path: string; status: string }[] = [];
  const seen = new Set<string>();

  const parts = out.split("\0");
  let i = 0;
  while (i < parts.length) {
    // The loop condition keeps `i` inside `parts`.
    const token = parts[i]!;
    if (token === "") {
      i++;
      continue;
    }
    if (token.startsWith("\x01")) {
      commits++;
      i++;
      continue;
    }
    const trimmed = token.replace(/^[\r\n]+/, "");
    if (trimmed === "") {
      i++;
      continue;
    }
    const status = trimmed.charAt(0);
    const isRenameOrCopy = status === "R" || status === "C";
    if (isRenameOrCopy) {
      i++; // skip status, move to old path
      if (i >= parts.length) break;
      i++; // move to new path
      if (i >= parts.length) break;
      const path = parts[i];
      i++; // move past new path
      if (path && !seen.has(path)) {
        seen.add(path);
        files.push({ path, status });
      }
    } else {
      i++; // skip status, move to path
      if (i >= parts.length) break;
      const path = parts[i];
      i++; // move past path
      if (path && !seen.has(path)) {
        seen.add(path);
        files.push({ path, status });
      }
    }
  }

  return { commits, files };
}

export interface GitCrosscheckInput {
  /** The session's directory (its worktree root, `file.root ?? --dir`). */
  dir: string;
  /** `SessionAnalysis.branch` ("unknown" or "" when the log has none). */
  branch: string;
  /** `SessionAnalysis.startedAt`. */
  startedAt: string | null;
  /** Last write of the session log (`SessionFile.mtimeMs`). */
  endedAtMs: number;
  /** Paths edited by the session's own (non-inherited) prompts, as in `PromptAnalysis.files[].path`. */
  sessionFiles: readonly string[];
}

export const GIT_FILES_MAX = 2000;
export const GIT_COMMITS_MAX = 500;
export const GIT_WINDOW_MARGIN_MS = 10 * 60 * 1000;

type FilterOverrideResult =
  | { status: "ok"; args: string[] }
  | { status: "unreadable" }
  | { status: "unusable" };

/** `-c` overrides that empty every filter driver named in repo config, or refuse status. */
async function filterOverrides(dir: string, run: RunGit): Promise<FilterOverrideResult> {
  const out = await run(dir, ["config", "--list", "--name-only", "-z"]);
  if (out === null) return { status: "unreadable" };
  const names: string[] = [];
  const seen = new Set<string>();
  for (const key of out.split("\0")) {
    if (!key.startsWith("filter.")) continue;
    const firstDot = key.indexOf(".");
    const lastDot = key.lastIndexOf(".");
    if (lastDot <= firstDot) continue;
    const name = key.slice(firstDot + 1, lastDot);
    // "\uFFFD": runGit decodes --name-only -z as utf8, so a non-UTF-8 subsection becomes U+FFFD
    // and `-c filter.�.clean=` would not match the real driver.
    if (name.includes("=") || name.includes("\n") || name.includes("\0") || name.includes("\uFFFD")) {
      return { status: "unusable" };
    }
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  const args: string[] = [];
  for (const name of names) {
    args.push(
      "-c",
      `filter.${name}.clean=`,
      "-c",
      `filter.${name}.smudge=`,
      "-c",
      `filter.${name}.process=`,
      "-c",
      `filter.${name}.required=false`,
    );
  }
  return { status: "ok", args };
}

export async function gitCrosscheck(
  input: GitCrosscheckInput,
  run: RunGit = runGit,
): Promise<Omit<GitCrosscheckResponse, "sessionId">> {
  const dir = input.dir;
  const notes: string[] = [];
  let truncated = false;

  // 1. rev-parse --show-toplevel
  const topOut = await run(dir, ["rev-parse", "--show-toplevel"]);
  if (topOut === null) {
    return {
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
    };
  }
  const top = topOut.trim();
  if (!top) {
    return {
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
    };
  }

  // 2. status --porcelain=v1 -z (disable repo filter drivers first; refuse if config is unusable)
  const overrides = await filterOverrides(dir, run);
  let rawUncommitted: { path: string; status: string }[] = [];
  if (overrides.status === "unreadable") {
    notes.push("git status skipped: could not read the repository config.");
  } else if (overrides.status === "unusable") {
    notes.push("git status skipped: the repository config defines a filter that cannot be disabled.");
  } else {
    const statusOut = await run(dir, [...overrides.args, "-c", "core.quotePath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty"]);
    if (statusOut === null) {
      notes.push("git status failed.");
    } else {
      rawUncommitted = parseStatusZ(statusOut);
    }
  }

  // 3. Window & 4. Ref and log
  let ref: string | null = null;
  let since: string | null = null;
  let until: string | null = null;
  let commitCount = 0;
  let rawCommitted: { path: string; status: string }[] = [];

  const startParsed = input.startedAt !== null ? Date.parse(input.startedAt) : NaN;
  if (Number.isNaN(startParsed)) {
    notes.push("The session start is unknown, so commits were not read.");
  } else {
    since = new Date(startParsed - GIT_WINDOW_MARGIN_MS).toISOString();
    until = new Date(input.endedAtMs + GIT_WINDOW_MARGIN_MS).toISOString();

    let refArg: string;
    const branchCandidate = input.branch.trim();
    const hasBranch = branchCandidate !== "" && branchCandidate !== "unknown" && branchCandidate !== "HEAD";

    if (hasBranch) {
      const dashBranch = branchCandidate.startsWith("-");
      const checkFmt = dashBranch ? null : await run(dir, ["check-ref-format", "--branch", branchCandidate]);
      const verifyRef = !dashBranch && checkFmt !== null
        ? await run(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branchCandidate}^{commit}`])
        : null;

      if (!dashBranch && checkFmt !== null && verifyRef !== null) {
        ref = branchCandidate;
        refArg = `refs/heads/${branchCandidate}`;
      } else {
        ref = "HEAD";
        refArg = "HEAD";
        notes.push(`Branch "${cutForDisplay(branchCandidate, 60)}" was not found; commits of HEAD were read.`);
      }
    } else {
      ref = "HEAD";
      refArg = "HEAD";
      notes.push("The log names no branch; commits of HEAD were read.");
    }

    const logOut = await run(dir, [
      "-c",
      "core.quotePath=false",
      "log",
      "-z",
      "--no-merges",
      "--name-status",
      "--format=%x01%H",
      `--max-count=${GIT_COMMITS_MAX}`,
      `--since=${since}`,
      `--until=${until}`,
      "--end-of-options",
      refArg,
      "--",
    ]);

    if (logOut === null) {
      notes.push("git log failed.");
    } else {
      const parsedLog = parseLogNameStatus(logOut);
      commitCount = parsedLog.commits;
      if (commitCount === GIT_COMMITS_MAX) {
        truncated = true;
      }
      rawCommitted = parsedLog.files;
    }
  }

  // 5. Session paths
  const roots = [top];
  try {
    const real = realpathSync(top);
    if (real !== top) {
      roots.push(real);
    }
  } catch {
    // keep top
  }
  try {
    const realTop = realpathSync(top);
    const realDir = realpathSync(input.dir);
    const rel = relative(realTop, realDir);
    if (!rel.startsWith("..") && !isAbsolute(rel)) {
      const normDir = input.dir === "/" ? "/" : input.dir.replace(/\/+$/, "");
      if (rel === "") {
        if (!roots.includes(normDir)) {
          roots.push(normDir);
        }
      } else if (normDir.endsWith("/" + rel)) {
        const logicalTop = normDir.slice(0, -("/" + rel).length) || "/";
        if (!roots.includes(logicalTop)) {
          roots.push(logicalTop);
        }
      } else if (normDir === rel) {
        const logicalTop = "/";
        if (!roots.includes(logicalTop)) {
          roots.push(logicalTop);
        }
      }
    }
  } catch {
    // keep existing roots
  }

  let outsideRepo = 0;
  const sessionSet = new Set<string>();

  for (const sessionPath of input.sessionFiles) {
    if (!isAbsolute(sessionPath)) {
      continue;
    }
    let matched = false;
    for (const r of roots) {
      const prefix = r === "/" ? "/" : r + "/";
      if (sessionPath.startsWith(prefix)) {
        sessionSet.add(sessionPath.slice(prefix.length));
        matched = true;
        break;
      }
    }
    if (!matched) {
      outsideRepo++;
    }
  }

  // 6. Entries
  let uncommitted: GitFileEntry[] = rawUncommitted
    .map((item) => ({
      path: item.path,
      status: item.status,
      inLog: sessionSet.has(item.path),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  if (uncommitted.length > GIT_FILES_MAX) {
    truncated = true;
    uncommitted = uncommitted.slice(0, GIT_FILES_MAX);
  }

  let committed: GitFileEntry[] = rawCommitted
    .map((item) => ({
      path: item.path,
      status: item.status,
      inLog: sessionSet.has(item.path),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  if (committed.length > GIT_FILES_MAX) {
    truncated = true;
    committed = committed.slice(0, GIT_FILES_MAX);
  }

  const gitPaths = new Set<string>();
  for (const item of rawUncommitted) {
    gitPaths.add(item.path);
  }
  for (const item of rawCommitted) {
    gitPaths.add(item.path);
  }

  let notInGit: string[] = [];
  for (const sp of sessionSet) {
    if (!gitPaths.has(sp)) {
      notInGit.push(sp);
    }
  }
  notInGit.sort((a, b) => a.localeCompare(b));

  if (notInGit.length > GIT_FILES_MAX) {
    truncated = true;
    notInGit = notInGit.slice(0, GIT_FILES_MAX);
  }

  // 7. Return
  return {
    available: true,
    ref,
    since,
    until,
    commitCount,
    uncommitted,
    committed,
    notInGit,
    outsideRepo,
    truncated,
    notes,
  };
}
