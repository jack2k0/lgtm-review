import { realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Real path of `p`; when it does not exist yet, the real path of its nearest existing parent plus the rest.
 * Fails closed: only a missing component (ENOENT) is walked past; any other error (EACCES, ELOOP, ENOTDIR, ...)
 * is rethrown, and so is a miss at the filesystem root. Callers must handle the throw and refuse.
 */
export function realResolve(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse());
    } catch (err) {
      const parent = dirname(cur);
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" || parent === cur) throw err;
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

/** True when `child` is `parent` itself or sits below it; a child named `..foo` still sits below it. */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  // On POSIX, a colon in a component of an absolute path is an ordinary filename character.
  const drive = /^[A-Za-z]:/.test(process.platform === "win32" ? rel : child);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || drive);
}

/** OS user names whose occurrences are replaced in free text: `os.userInfo()` plus `USER`, `USERNAME`, `LOGNAME`. */
export function osUsernames(env: NodeJS.ProcessEnv = process.env): string[] {
  const names: string[] = [];
  try {
    names.push(userInfo().username);
  } catch {
    // no passwd entry for this uid
  }
  for (const k of ["USER", "USERNAME", "LOGNAME"]) {
    const v = env[k];
    if (v) names.push(v);
  }
  return [...new Set(names)];
}

const physicalCache = new Map<string, readonly string[]>();

/**
 * Redaction options for repository directories: the first given (non-empty) path is `repoDir`; every other given path and the
 * real path of each one is added to `repoDirs`, so a logical (symlinked) and a physical spelling are both rewritten.
 */
export function repoDirOpts(...dirs: ReadonlyArray<string | undefined>): { repoDir?: string; repoDirs?: readonly string[] } {
  const given = dirs.filter((d): d is string => d !== undefined && d !== "");
  const primary = given[0];
  if (primary === undefined) return {};
  const all = new Set<string>();
  for (const d of given) {
    all.add(d);
    let phys = physicalCache.get(d);
    if (phys === undefined) {
      let real = d;
      try {
        real = realResolve(d);
      } catch {
        // unresolvable: only the given spelling is redacted
      }
      phys = real === d ? [] : [real];
      physicalCache.set(d, phys);
    }
    for (const r of phys) all.add(r);
  }
  all.delete(primary);
  return all.size === 0 ? { repoDir: primary } : { repoDir: primary, repoDirs: [...all] };
}
