import { debuglog, types } from "node:util";
import { analyzeFile, analyzeFileDetail, loadRepoScripts, type SessionFile } from "@lgtm/core/node";
import type { RepoScripts, SessionAnalysis } from "@lgtm/core";

function readerOptions(file: SessionFile, repo: RepoScripts) {
  return { repo, sessionId: file.id, file: `${file.id}.jsonl` };
}

function annotateSession(analysis: SessionAnalysis, file: SessionFile): void {
  if (file.archived) analysis.archived = true;
  if (file.worktree !== undefined) analysis.worktree = file.worktree;
}

export async function readSession(file: SessionFile, repo: RepoScripts): Promise<SessionAnalysis> {
  const analysis = await analyzeFile(file.path, readerOptions(file, repo));
  annotateSession(analysis, file);
  return analysis;
}

export async function readSessionDetail(file: SessionFile, repo: RepoScripts) {
  const detail = await analyzeFileDetail(file.path, readerOptions(file, repo));
  annotateSession(detail.analysis, file);
  return detail;
}

type OnReadError = (file: SessionFile, error: unknown) => void;

/** CLI list and export share repository scripts within a single invocation. */
export function createSessionReader(dir: string, reportSummaryFailure?: (error: unknown) => void) {
  const repos = new Map<string, Promise<RepoScripts>>();
  const reportedRepoLoads = new WeakSet<Promise<RepoScripts>>();
  function repoFor(file: SessionFile): Promise<RepoScripts> {
    const root = file.root ?? dir;
    let pending = repos.get(root);
    if (!pending) {
      pending = loadRepoScripts(root);
      repos.set(root, pending);
    }
    return pending;
  }

  return {
    async detail(file: SessionFile) {
      return readSessionDetail(file, await repoFor(file));
    },
    async summaries(files: readonly SessionFile[], onError?: OnReadError): Promise<SessionAnalysis[]> {
      const sessions: SessionAnalysis[] = [];
      for (const file of files) {
        let pendingRepo: Promise<RepoScripts> | undefined;
        try {
          pendingRepo = repoFor(file);
          const repo = await pendingRepo;
          pendingRepo = undefined; // Only the repository load is shared across files.
          sessions.push(await readSession(file, repo));
        } catch (error) {
          onError?.(file, error);
          if (reportSummaryFailure && (pendingRepo === undefined || !reportedRepoLoads.has(pendingRepo))) {
            if (pendingRepo !== undefined) reportedRepoLoads.add(pendingRepo);
            reportSummaryFailure(error);
          }
        }
      }
      return sessions;
    },
  };
}

export async function analyzeSessions(
  files: readonly SessionFile[],
  dir: string,
  onError?: OnReadError,
): Promise<SessionAnalysis[]> {
  return createSessionReader(dir).summaries(files, onError);
}

const debug = debuglog("lgtm-session");
type ReadOperation = "api-summary" | "api-detail" | "export-sibling-summary";

export function debugSessionReadFailure(operation: ReadOperation, error: unknown): void {
  if (!debug.enabled) return;
  let code: unknown;
  if (typeof error === "object" && error !== null && !types.isProxy(error)) {
    // Read a data property without invoking an accessor on the rejection value.
    try {
      code = Object.getOwnPropertyDescriptor(error, "code")?.value;
    } catch {
      // Exotic rejection objects can still throw during property inspection.
    }
  }
  const category = code === "ENOENT" || code === "EACCES" || code === "EPERM" || code === "EIO" ? code : "UNKNOWN";
  debug("%s %s", operation, category);
}
