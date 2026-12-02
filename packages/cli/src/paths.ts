import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

/** Real path of `p`; when it does not exist yet, the real path of its nearest existing parent plus the rest. */
export function realResolve(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(p);
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/") && !/^[A-Za-z]:/.test(rel));
}

const physicalCache = new Map<string, readonly string[]>();

/** Redaction options for a repository directory: the given (logical) path and, when it differs, its real path. */
export function repoDirOpts(dir: string | undefined): { repoDir?: string; repoDirs?: readonly string[] } {
  if (dir === undefined || dir === "") return {};
  let phys = physicalCache.get(dir);
  if (phys === undefined) {
    const real = realResolve(dir);
    phys = real === dir ? [] : [real];
    physicalCache.set(dir, phys);
  }
  return phys.length === 0 ? { repoDir: dir } : { repoDir: dir, repoDirs: phys };
}
