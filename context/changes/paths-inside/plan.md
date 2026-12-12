# paths-inside (S-48) Implementation Plan

## Overview

Roadmap S-48 (v0.6, High), M6, L12, extended with R18. Output directories (`--archive-dir`, `--llm-cache-dir`) must refuse a path inside the repository, including a directory whose name starts with `..` (`<repo>/..name`); a refused archive exits non-zero; HTML exports are written 0600; path resolution fails closed on unexpected errors.

## Current State Analysis

- `isInside` (`packages/cli/src/paths.ts:20-23`) treats any `rel.startsWith("..")` as outside, so `<repo>/..cache` counts as outside the repo and is accepted. The export guard in `packages/cli/src/export.ts` (~103-106) has the same shape.
- A refused archive root (`cli.ts`, archive branch) does not exit non-zero (verify).
- `export.ts:132` writes the export with mode `0o644`.
- R18: `realResolve` (`paths.ts:5-18`) walks up on any error (EACCES, ELOOP, ENOTDIR), not only `ENOENT`; `cacheRoot` (`llm.ts:351-370`) does not re-check the inside-repo guard on the realpath after `mkdir`.

## Desired End State

- One shared helper in `paths.ts`: inside iff `rel === ""` or not (`rel === ".."` or `rel.startsWith(".." + sep)` or `isAbsolute(rel)`); Windows drive letters keep being outside. `isInside` uses it; `export.ts` uses `isInside` instead of its own copy; every caller of the old logic (grep `startsWith("..")` in `packages/cli/src`) moves to it.
- A refused `--archive-dir` (inside the repo) prints the reason and exits non-zero.
- Exports are written `0o600` (also the final file after rename keeps 0600).
- `realResolve` walks up only on `ENOENT`/`ENOTDIR` of a missing component; any other error is rethrown (callers refuse).
- `cacheRoot` re-checks, after `mkdir`, that the realpath of the cache dir is not inside the repository (same guard as before creation); otherwise returns null.

## What We're NOT Doing

- No change to where defaults live, no schema change, no new dependency.

## Phase 1 (only phase)

**Files**: `packages/cli/src/paths.ts`, `packages/cli/src/export.ts`, `packages/cli/src/cli.ts`, `packages/cli/src/llm.ts`, their tests (`paths.test.ts` new if absent, `export.test.ts`, `archive.test.ts`, `llm.test.ts` / `cli` e2e test as fits).
**Tests**: `isInside("<repo>/..name", "<repo>")` true, `<repo>/../x` false, `..` false, sibling false; `--archive-dir <repo>/..arch` refused with non-zero exit; `--llm-cache-dir <repo>/..cache` refused; export file mode 0600; `realResolve` rethrows EACCES (simulate with a mocked `realpathSync` or a chmod-000 dir in a temp dir, skip on root/Windows); `cacheRoot` with a symlink swapped in after mkdir is refused.

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/cli/src/(paths|export|cli|llm|archive|api)(\.test)?\.ts$
allow: ^packages/cli/src/e2e\.test\.ts$
allow: ^context/(changes|archive)/paths-inside/
deps: no
schema: no
```

## Plan review (agy Neon, 2026-12-02): APPROVE WITH CHANGES, all findings accepted (`reviews/plan-review-agy.md`). These override the text above.

1. `realResolve` walks up only on `ENOENT` and throws at the filesystem root; every caller handles a throw: `unsafeArchiveDir` (clear message, non-zero exit), `resolveTitleCacheDir` (cache disabled with a warning), `repoDirOpts` (falls back to the given path; never crashes redaction).
2. `cacheRoot` re-checks `realpath(cacheDir)` on every return path (existing dir and after `mkdir`) against all forbidden roots (repo dirs, projects dir, archive root), plumbed into `llm.ts`; the nearest existing ancestor is re-checked before `mkdir`. A refused cache dir: warning + cache disabled (exit code unchanged).
3. `isInside` keeps the Windows drive check next to `isAbsolute(rel)`; realpaths use `realpathSync.native` / `realpath.native` so a case-different spelling on macOS matches.
4. The archive guard checks every worktree root before any `archiveSessions` call (no partial archive on refusal). Exports: write with `wx`, `chmod 0o600`, then `rename`/`link`; the final file is 0600 under `umask(0)` for both the `--force` and the normal path; re-check the resolved target after any `mkdir`.
5. Tests also: `realResolve` ELOOP/ENOTDIR; 0600 under umask(0) for both export paths; `isInside` equal path, drive, symlink, case; `cacheRoot` existing-dir, projects-dir and archive-root refusals; multi-worktree archive refusal. (The export `..foo` case already works; dedupe only.)

The owner approved both remaining plan-review requirements and authorized replacing the existing assertions for `0644` exports and exit `1` on cache refusal. Exports use `0600`. The CLI warns and continues with LLM titles enabled and disk caching disabled when it refuses a cache path. Findings 4–5 in the [review ledger](reviews/findings.md) record the evidence.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: shared guard, exit code, modes, fail-closed resolve

#### Automated

- [x] 1.1 New tests fail on the old code and pass — 1d79887
- [x] 1.2 pnpm check and gate — 1d79887
