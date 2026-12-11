import { randomBytes } from "node:crypto";
import { constants, createReadStream, existsSync, readdirSync } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rmdir, unlink, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

export interface ArchiveResult {
  copied: number;
  unchanged: number;
  bytes: number;
  warnings: string[];
}

/**
 * Returns the default archive root directory:
 * env `LGTM_REVIEW_ARCHIVE` when set and non-empty, otherwise `~/.lgtm-review/archive`.
 */
export function defaultArchiveRoot(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.LGTM_REVIEW_ARCHIVE;
  if (custom && custom.trim() !== "") {
    return custom;
  }
  return join(homedir(), ".lgtm-review", "archive");
}

/**
 * Computes `<archiveRoot>/<basename(projectDir)>`.
 * When `projectDir` has no live match (does not exist) and its name is >= 200 chars,
 * looks in `archiveRoot` for a single entry starting with `<name.slice(0, 200)}-`.
 */
export function archiveDirFor(projectDir: string, archiveRoot: string): string {
  const base = basename(projectDir);
  if (!existsSync(projectDir) && base.length >= 200) {
    const prefix = `${base.slice(0, 200)}-`;
    let matches: string[] = [];
    try {
      matches = readdirSync(archiveRoot).filter((e) => e.startsWith(prefix));
    } catch {
      // archiveRoot missing or unreadable
    }
    if (matches.length === 1) {
      return join(archiveRoot, matches[0]!);
    }
  }
  return join(archiveRoot, base);
}

/** Hold the cross-process lock only while comparing and publishing an already complete copy. */
async function acquireDestinationLock(lockPath: string): Promise<void> {
  const end = performance.now() + 2000;
  for (;;) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (performance.now() >= end) throw new Error(`archive publication lock is busy: ${lockPath}`, { cause: error });
      await delay(20);
    }
  }
}

const SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

function isSafeName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

/**
 * Copies new and updated session files from `projectDir` to `archiveDir`.
 * Mirrors non-empty `*.jsonl` directly in `projectDir` and Claude Code subagent files
 * (`agent-*.jsonl` and `agent-*.meta.json`) in `<id>/subagents/` for each session id found.
 *
 * Session ids must match `[A-Za-z0-9_-]+`; other names are skipped. Skips symlinks (files and the
 * `<id>` / `subagents` source directories) and refuses to write through symlinks in the archive, a symlinked `archiveDir` included
 * (all with warnings). Logs are append-only: a destination larger than its source is never overwritten.
 * Unchanged files (same size, destination mtime within 1000ms of the source) are skipped. Atomic copies
 * use a temporary file created 0600 and cleaned up on error. Best-effort POSIX permissions 0700 for directories.
 */
export async function archiveSessions(projectDir: string, archiveDir: string): Promise<ArchiveResult> {
  const entries = await readdir(projectDir, { withFileTypes: true });
  const result: ArchiveResult = {
    copied: 0,
    unchanged: 0,
    bytes: 0,
    warnings: [],
  };

  // The leaf is lstat-ed before any mkdir/chmod/write: a symlinked archiveDir would redirect them elsewhere.
  // (A symlinked archive root above it is deliberately left alone.)
  try {
    const leafSt = await lstat(archiveDir);
    if (leafSt.isSymbolicLink() || !leafSt.isDirectory()) {
      result.warnings.push(`archive path ${archiveDir} is ${leafSt.isSymbolicLink() ? "a symlink" : "not a directory"}, skipped`);
      return result;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      result.warnings.push(`archive path ${archiveDir} unreadable (${err instanceof Error ? err.message : String(err)})`);
      return result;
    }
  }

  await mkdir(archiveDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(archiveDir, 0o700).catch(() => undefined);
  }

  /** Creates each directory between `archiveDir` and `dir`; false when one is a symlink or not a directory. */
  async function ensureDestDir(dir: string, relDesc: string): Promise<boolean> {
    const parts = relative(archiveDir, dir).split(sep).filter((p) => p !== "");
    let cur = archiveDir;
    for (const part of parts) {
      cur = join(cur, part);
      try {
        try {
          await mkdir(cur, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        const st = await lstat(cur);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          result.warnings.push(`${relDesc}: archive path ${cur} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"}, skipped`);
          return false;
        }
      } catch (err) {
        result.warnings.push(`${relDesc}: archive path ${cur} unreadable (${err instanceof Error ? err.message : String(err)})`);
        return false;
      }
      if (process.platform !== "win32") {
        await chmod(cur, 0o700).catch(() => undefined);
      }
    }
    return true;
  }

  /** True when the archive holds a usable copy afterwards (copied or already up to date). */
  async function copyOrSkip(srcPath: string, destPath: string, relDesc: string): Promise<boolean> {
    let srcSt;
    try {
      srcSt = await lstat(srcPath);
    } catch (err) {
      result.warnings.push(`${relDesc}: unreadable (${err instanceof Error ? err.message : String(err)})`);
      return false;
    }

    if (srcSt.isSymbolicLink()) {
      result.warnings.push(`${relDesc}: symlink skipped`);
      return false;
    }
    if (!srcSt.isFile()) {
      result.warnings.push(`${relDesc}: non-regular file skipped`);
      return false;
    }
    if (srcSt.size === 0) {
      return false;
    }

    if (!(await ensureDestDir(dirname(destPath), relDesc))) return false;

    const tmpPath = `${destPath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    const lockPath = `${destPath}.publish-lock`;
    let temporaryCreated = false;

    // Compare under the same lock as publication. The optimistic check avoids copying unchanged logs.
    async function compareDestination(size: number, mtimeMs: number): Promise<"write" | "keep" | "refuse"> {
      let destSt;
      try {
        destSt = await lstat(destPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return "write";
        throw err;
      }
      if (!destSt.isFile()) {
        result.warnings.push(`${relDesc}: archive copy is ${destSt.isSymbolicLink() ? "a symlink" : "not a regular file"}, skipped`);
        return "refuse";
      }
      if (destSt.size > size) {
        result.warnings.push(`${relDesc}: archive copy is larger than the source, kept`);
        return "keep";
      }
      if (destSt.size === size && destSt.mtimeMs >= mtimeMs - 1000) {
        result.unchanged++;
        return "keep";
      }
      return "write";
    }

    try {
      const current = await compareDestination(srcSt.size, srcSt.mtimeMs);
      if (current !== "write") return current === "keep";

      const fh = await open(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      temporaryCreated = true;
      await pipeline(createReadStream(srcPath, { end: srcSt.size - 1 }), fh.createWriteStream());
      const copy = await lstat(tmpPath);
      if (copy.size < srcSt.size) {
        throw new Error(`source shortened during copy (copied ${copy.size} of ${srcSt.size} bytes)`);
      }
      await utimes(tmpPath, new Date(srcSt.atimeMs), new Date(srcSt.mtimeMs));

      await acquireDestinationLock(lockPath);
      try {
        const latest = await compareDestination(copy.size, srcSt.mtimeMs);
        if (latest !== "write") return latest === "keep";
        await rename(tmpPath, destPath);
        temporaryCreated = false;
        result.copied++;
        result.bytes += copy.size;
        return true;
      } finally {
        await rmdir(lockPath).catch((err: Error) => {
          result.warnings.push(`${relDesc}: cannot release archive publication lock (${err.message})`);
        });
      }
    } catch (err) {
      result.warnings.push(`failed to archive ${relDesc}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      if (temporaryCreated) await unlink(tmpPath).catch(() => undefined);
    }
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") || !entry.name.endsWith(".jsonl")) continue;
    const sessionId = entry.name.slice(0, -".jsonl".length);
    if (!SESSION_ID_RE.test(sessionId)) {
      result.warnings.push(`${entry.name}: invalid session id skipped`);
      continue;
    }
    const srcPath = join(projectDir, entry.name);
    try {
      const st = await lstat(srcPath);
      if (st.size === 0) continue;
    } catch {
      // let copyOrSkip handle unreadable / stat errors
    }
    await copyOrSkip(srcPath, join(archiveDir, entry.name), entry.name);

    // Look for subagents directory for this session; a symlinked directory would leak files from elsewhere
    const subagentsSrcDir = join(projectDir, sessionId, "subagents");
    let subEntries;
    try {
      const idSt = await lstat(join(projectDir, sessionId));
      if (idSt.isSymbolicLink()) {
        result.warnings.push(`${sessionId}: symlink skipped`);
        continue;
      }
      if (!idSt.isDirectory()) continue;
      const subSt = await lstat(subagentsSrcDir);
      if (subSt.isSymbolicLink()) {
        result.warnings.push(`${sessionId}/subagents: symlink skipped`);
        continue;
      }
      if (!subSt.isDirectory()) continue;
      subEntries = await readdir(subagentsSrcDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // Metas first: a transcript without its meta.json is dropped on read, so it is not archived alone.
    // Only Claude Code subagent files (agent-*.jsonl and agent-*.meta.json) are archived; others are skipped.
    const isSubagentFile = (name: string) =>
      name.startsWith("agent-") && (name.endsWith(".jsonl") || name.endsWith(".meta.json"));
    const names = subEntries
      .filter((e) => e.isFile() && !e.name.startsWith(".") && isSubagentFile(e.name))
      .map((e) => e.name)
      .sort(
        (a, b) =>
          Number(b.endsWith(".meta.json")) - Number(a.endsWith(".meta.json")) ||
          (a < b ? -1 : a > b ? 1 : 0),
      );
    const copiedMetas = new Set<string>();
    for (const name of names) {
      const desc = `${sessionId}/subagents/${name}`;
      if (!isSafeName(name)) {
        result.warnings.push(`${desc}: invalid file name skipped`);
        continue;
      }
      const isMeta = name.endsWith(".meta.json");
      if (!isMeta && name.endsWith(".jsonl") && !copiedMetas.has(`${name.slice(0, -".jsonl".length)}.meta.json`)) {
        result.warnings.push(`${desc}: meta.json not archived, transcript skipped`);
        continue;
      }
      const ok = await copyOrSkip(join(subagentsSrcDir, name), join(archiveDir, sessionId, "subagents", name), desc);
      if (ok && isMeta) copiedMetas.add(name);
    }
  }

  return result;
}
