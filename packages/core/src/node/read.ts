import { realpathSync } from "node:fs";
import { createAnalyzer, type Analyzer, type AnalyzeOptions } from "../analyze.js";
import { isAbs } from "../scope.js";
import type { SessionAnalysis } from "../schema.js";
import { sessionRepoRoot } from "./git.js";
import { readSessionLines } from "./lines.js";
import { loadSubagents, noteAgentCalls } from "./subagents.js";

export { readSessionLines } from "./lines.js";

/** Only a found toplevel is cached (it does not move); a directory that is no repo yet is asked again. */
const REPO_ROOT_CACHE_MAX = 256;
const repoRootByDir = new Map<string, string>();

async function cachedSessionRepoRoot(dir: string): Promise<string | null> {
  const hit = repoRootByDir.get(dir);
  if (hit !== undefined) return hit;
  const root = await sessionRepoRoot(dir);
  if (root !== null) {
    if (repoRootByDir.size >= REPO_ROOT_CACHE_MAX) repoRootByDir.clear();
    repoRootByDir.set(dir, root);
  }
  return root;
}

/** First absolute `cwd` in the session file, or null. Stops at the first one, so it reads the whole file only when there is none. */
async function peekSessionCwd(file: string): Promise<string | null> {
  for await (const line of readSessionLines(file)) {
    if (!line.includes('"cwd"')) continue;
    try {
      const rec = JSON.parse(line) as { cwd?: unknown };
      if (typeof rec.cwd === "string" && isAbs(rec.cwd)) return rec.cwd;
    } catch {
      // skip a truncated or non-JSON line
    }
  }
  return null;
}

/** The toplevel as spelled through a symlinked parent of the session directory (`/link` for `/link/packages/web`), or null. */
function logicalRepoRoot(cwd: string, root: string): string | null {
  try {
    const real = realpathSync(cwd);
    if (real !== root && !real.startsWith(`${root}/`)) return null;
    const offset = real.slice(root.length);
    const logical = offset === "" ? cwd : cwd.endsWith(offset) ? cwd.slice(0, cwd.length - offset.length) : null;
    return logical === null || logical === "" || logical === root ? null : logical;
  } catch {
    return null;
  }
}

/** Fills `repoRoot` (and its logical spelling) from the session's own `cwd` unless the caller passed one (`null` included). */
async function withRepoRoot(file: string, opts: AnalyzeOptions): Promise<AnalyzeOptions> {
  if (opts.repoRoot !== undefined) return opts;
  const cwd = await peekSessionCwd(file);
  if (cwd === null) return opts;
  const root = await cachedSessionRepoRoot(cwd);
  if (root === null) return { ...opts, repoRoot: null };
  return { ...opts, repoRoot: root, repoRootLogical: logicalRepoRoot(cwd, root) };
}

/**
 * Streams a session file into `analyzer`, then, only if the file holds `Agent` calls, reads the session's
 * subagent transcripts (`<sessionId>/subagents/agent-*.jsonl`) into it. Returns the finished analysis.
 */
async function run(file: string, analyzer: Analyzer, opts: AnalyzeOptions): Promise<SessionAnalysis> {
  const agentIds = new Set<string>();
  let sawAgent = false;
  for await (const line of readSessionLines(file)) {
    analyzer.push(line);
    if (noteAgentCalls(line, agentIds)) sawAgent = true;
  }
  const warnings: string[] = [];
  if (sawAgent) {
    const loaded = await loadSubagents(file, agentIds, { detail: opts.detail === true });
    for (const [toolUseId, transcript] of loaded.transcripts) analyzer.addSubagent(toolUseId, transcript);
    warnings.push(...loaded.warnings);
  }
  const analysis = analyzer.finish();
  for (const reason of warnings) analysis.warnings.push(opts.file !== undefined ? { file: opts.file, line: 0, reason } : { line: 0, reason });
  return analysis;
}

/** Streams a session file (and its subagent transcripts) into the push-based analyzer. Dedupe by uuid is per file. */
export async function analyzeFile(file: string, opts: AnalyzeOptions = {}): Promise<SessionAnalysis> {
  const rest = { ...opts };
  delete rest.subagents;
  const o = await withRepoRoot(file, rest);
  return run(file, createAnalyzer(o), o);
}

/**
 * Like `analyzeFile` but with `detail: true`: returns the finished analyzer, so the caller can ask for
 * `details()` and `diffFor()` without a second pass over the file.
 */
export async function analyzeFileDetail(file: string, opts: Omit<AnalyzeOptions, "detail"> = {}): Promise<{ analysis: SessionAnalysis; analyzer: Analyzer }> {
  const rest = { ...opts };
  delete rest.subagents;
  const filled = await withRepoRoot(file, rest);
  const o = { ...filled, detail: true };
  const analyzer = createAnalyzer(o);
  return { analysis: await run(file, analyzer, o), analyzer };
}
