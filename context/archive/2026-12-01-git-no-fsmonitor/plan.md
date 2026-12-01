# git-no-fsmonitor (S-52) Implementation Plan

## Overview

Roadmap S-52 (v0.7, High), findings R1 and R19 of `docs/review-2026-12-01.md`. PRD guardrail: git is called read-only with fixed arguments. Today a repo passed as `--dir` (or any worktree listed by it) can make our git calls run a program named in its own `.git/config`: `core.fsmonitor` runs on `git status` and `git ls-files`. A repo that came from an archive or a shared disk, not a clone, carries its `.git/config`. This change makes every git call ignore the config keys that run programs, and keeps an untrusted branch name inert.

## Current State Analysis

Three places spawn git, all with `execFile` and fixed arguments, all starting with `--no-optional-locks` (S-35):

- `packages/core/src/node/git.ts:12` `runGit` (used by `gitCrosscheck`: `rev-parse`, `status`, `check-ref-format`, `rev-parse --verify`, `log`).
- `packages/core/src/node/worktrees.ts:58` `listWorktrees` (`worktree list --porcelain -z`).
- `packages/cli/src/map.ts:71` `listFiles` (`ls-files -z --cached --others --exclude-standard`, `cwd: dir`, injectable `exec`).

None passes `-c core.fsmonitor=false`. The roadmap names only `runGit` and `listFiles`; `listWorktrees` is the third site and is in scope.

Program-running config reachable from these read commands:

- `core.fsmonitor` (status, ls-files): R1, confirmed by Grok repro.
- `filter.<driver>.clean` / `filter.<driver>.process` with a `.gitattributes` `filter=<driver>`: `git status` runs the clean filter to compare content when a tracked file's stat data is dirty. Not in the review; must be proven by a failing test first (Phase 2).
- Lazy fetch in a partial clone (`git log` rename detection reading a missing blob) runs a transport (`core.sshCommand` from repo config). `-c protocol.allow=never` alone is bypassed by a repo's `protocol.<name>.allow=always`; env `GIT_ALLOW_PROTOCOL=""` and `GIT_NO_LAZY_FETCH=1` close it.
- `log.showSignature=true` in repo config makes `git log` run `gpg.program` on signed commits (plan review finding 1).
- Hooks: none of these commands runs a hook. `core.hooksPath=/dev/null` is not added (no effect, and not portable).
- Submodules: `git status` recurses into submodules with a child `git status`; `-c` options propagate to child processes (`GIT_CONFIG_PARAMETERS`), so the fixed flags cover them, but filter overrides read from the top repo's config do not.

R19 (`git.ts:179-192`): a branch name from the log starting with `-` is passed as an argument to `check-ref-format --branch` (git rejects it today, but we rely on git's option parsing), and the fallback note cuts it with `.slice(0, 60)`, which can keep a token prefix that `cutForDisplay` (`packages/core/src/redact.ts:556`) would drop.

## Desired End State

- Every git spawn in `packages/` passes, right after `--no-optional-locks`: `-c core.fsmonitor=false -c protocol.allow=never -c log.showSignature=false`, and runs with env `{ ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" }` (`GIT_ALLOW_PROTOCOL` overrides every `protocol.<name>.allow` key a repo could set). One exported constant `GIT_SAFE_ARGS` and one exported function `gitSafeEnv()` in `packages/core/src/node/git.ts`; the three call sites use both (cli imports them from `@lgtm/core/node`).
- `git status` in `gitCrosscheck` passes `--ignore-submodules=dirty` (Phase 1) and disables every filter driver defined in the repo's config (Phase 2, only if the Phase 2 repro test fails on the Phase 1 code).
- A branch name starting with `-` is never passed to git; the fallback note uses `cutForDisplay(branch, 60)`.
- Tests prove each point and fail on the old code.

### Key Discoveries:

- `packages/cli/src/map.test.ts:6` asserts `--no-optional-locks` is the first argument; keep it first (that test must stay unchanged and green).
- `packages/core/src/node/git.test.ts:260` has a real-git integration suite with temp repos; new tests follow its `execFileSync("git", ["-c","user.name=t","-c","user.email=t@t","-C",repo,...])` pattern.
- `cutForDisplay` is exported from core (`packages/core/src/redact.ts:556`); `node/git.ts` may import it (same package, not `node:`).
- `core/node` is the only Node-specific folder; the constant lives there, not in `src/` root.

## What We're NOT Doing

- No `core.hooksPath` override (no read command here runs hooks).
- No change to which git commands are run, their output parsing, timeouts or buffers.
- No `safe.directory` / ownership checks.
- No schema or API change. No new dependencies.
- No change to tests' own git setup calls (`execFileSync` in tests).

## Implementation Approach

Phase 1 adds fixed flags and env everywhere, `--ignore-submodules=dirty`, and fixes R19: small, certain. Plan review by agy Neon (2026-12-01): APPROVE WITH CHANGES; all 6 findings folded in (showSignature, protocol env, config read fail-closed via `--list --name-only`, separate clean/process drivers, worktree spy test, submodules moved to Phase 1). Phase 2 handles filter drivers in `git status`, gated on a repro test, because it needs one extra read-only git call (`git config`) to learn driver names.

## Critical Implementation Details

- A marker test must use a marker command that cannot hang or fail the test on its own: `touch <marker>; false` for fsmonitor (a failing fsmonitor hook makes git fall back to a full scan, so status still succeeds). The marker path must be absolute and inside the test's temp dir. Use `sh`-free values only where git does not need a shell; git runs these values through `sh -c` itself, which is fine in a test fixture.
- Filter driver names come from `git config --list --name-only -z` (reading config runs nothing; exit 0 even with no keys, and names only so a huge value cannot hit `maxBuffer`; run it through `runGit`). Keep keys starting with `filter.` that have at least two dots. `null` from this call (any failure) means fail closed: skip `status` with the note below. The key is `filter.<name>.<var>`; `<name>` is everything between the first and the last dot. If any name contains `=`, `\n` or `\0`, do not run `status`: push the note `git status skipped: the repository config defines a filter that cannot be disabled.` and leave `uncommitted` empty. For each name add `-c filter.<name>.clean= -c filter.<name>.smudge= -c filter.<name>.process= -c filter.<name>.required=false`.

## Phase 1: Fixed flags on every git call, inert branch names

### Overview

One constant, three call sites, R19, tests.

### Changes Required:

#### 1. Constant and `runGit`

**File**: `packages/core/src/node/git.ts`

**Intent**: Export `GIT_SAFE_ARGS` (readonly) = `["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "log.showSignature=false"]` and `gitSafeEnv()` returning `{ ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" }`; `runGit` spawns `git ...GIT_SAFE_ARGS -C <dir> ...args` with `env: gitSafeEnv()`. Add `--ignore-submodules=dirty` to the `status` call in `gitCrosscheck`. Update the doc comment to say why (repo config must not run programs).

**Contract**: `export const GIT_SAFE_ARGS: readonly string[]`, `export function gitSafeEnv(): NodeJS.ProcessEnv`, both re-exported from `packages/core/src/node/index.ts`.

#### 2. `listWorktrees` and `listFiles`

**Files**: `packages/core/src/node/worktrees.ts`, `packages/cli/src/map.ts`

**Intent**: Replace the literal `"--no-optional-locks"` with `...GIT_SAFE_ARGS` and pass `env: gitSafeEnv()`. Keep their own timeouts, buffers, `cwd`, injectable `exec`. `listWorktrees` gets an optional last parameter `exec: typeof execFile = execFile` (same pattern as `listFiles`) so its arguments are testable. Do not reroute through `runGit`.

Deviation (implementation, 2026-12-02): `listFiles` gets `GIT_SAFE_ARGS` but no `env`. The existing expectation `packages/cli/src/api.map.test.ts:503` pins its exact options object (`toEqual`), and AGENTS.md forbids changing it. `ls-files --cached --others --exclude-standard` reads no blob contents, so no lazy fetch can start; `-c protocol.allow=never` stays.

#### 3. R19 in `gitCrosscheck`

**File**: `packages/core/src/node/git.ts`

**Intent**: Treat a trimmed branch starting with `-` as not found (no git call with it; same HEAD fallback). The fallback note uses `cutForDisplay(branchCandidate, 60)` instead of `.slice(0, 60)`.

#### 4. Tests (each must fail on the old code; say so in the report)

- `packages/core/src/node/git.test.ts`: real temp repo with one commit and a dirty tracked file; `git config core.fsmonitor "touch <abs marker>; false"`. Run `gitCrosscheck` on it. Assert the marker does not exist, `available` is true and `notes` has no `git status failed.`
- `packages/core/src/node/worktrees.test.ts`: with an injected `exec` spy, `listWorktrees` passes `GIT_SAFE_ARGS` first and `env` with `GIT_ALLOW_PROTOCOL === ""` (`git worktree list` does not run fsmonitor, so no marker test).
- `packages/core/src/node/git.test.ts`: a fake-`run` or spy test that the `status` call includes `--ignore-submodules=dirty`; a spy test that `runGit` passes `gitSafeEnv()` (if `runGit` is not injectable, assert it through a real repo with `protocol.file.allow=always` is not required; a unit check of `gitSafeEnv()` values is enough).
- `packages/core/src/node/git.test.ts`: with a fake `run`, a branch `-c=x` (or `--output=/tmp/x`) produces no call whose args contain that branch, `ref` is `HEAD`, and the note does not contain an 8-character prefix of a high-entropy branch tail (e.g. branch `feature-` + 70-char random-looking token) — follow an existing `cutForDisplay` test for the token shape.
- `packages/cli/src/map.test.ts`: a new test that the injected `exec` receives `GIT_SAFE_ARGS` as its first arguments and `env.GIT_ALLOW_PROTOCOL === ""`, plus one real-git test: repo with the fsmonitor marker, `listFiles(repo)` returns the files and leaves no marker.
- `packages/core/src/boundaries.test.ts` is ESLint-rule based and does not scan git calls: not touched.

### Success Criteria:

#### Automated Verification:

- New tests fail with `GIT_SAFE_ARGS` reduced to `["--no-optional-locks"]` and pass with it (reported, not committed).
- `pnpm check` exits 0.
- `node scripts/gate.mjs --base main --plan context/changes/git-no-fsmonitor/plan.md` exits 0 or 2 with each item explained.

#### Manual Verification:

- Orchestrator reads the diff: no other behaviour change, `--no-optional-locks` still first.

---

## Phase 2: Filter drivers and submodules in `git status`

### Overview

Test first. If the repro does not run the filter on Phase 1 code, stop after the test, report, and drop the rest of Phase 2 (keep the test as a regression guard).

### Changes Required:

#### 1. Repro test

**File**: `packages/core/src/node/git.test.ts`

**Intent**: Temp repo, `.gitattributes` `f.txt filter=x` and `g.txt filter=y`, both committed; config `filter.x.clean "touch <abs marker1>; cat"` and `filter.y.process "touch <abs marker2>; false"` (separate drivers: `process` takes precedence over `clean` on one driver); then make both files stat-dirty with the same content (rewrite and bump mtime). Run `gitCrosscheck`; assert neither marker exists, `available` is true, `notes` has no `git status failed.`, and neither file is in `uncommitted`. Also one test with `filter.z.required=true` and a `z` file: status still succeeds or the crosscheck says why (report which).

#### 2. Filter overrides

**File**: `packages/core/src/node/git.ts`

**Intent**: Before `status`, read driver names as in Critical Implementation Details and append the per-driver `-c` overrides to the status call. Add `--ignore-submodules=dirty` to the status call so git does not spawn `status` inside submodules. If the config read fails (null), do not run status (fail closed) and push the skip note.

**Contract**: new internal helper `filterOverrides(dir, run): Promise<string[] | null>` (`null` = refuse to run status). The `RunGit` type is unchanged.

#### 3. Tests

- The repro test above passes.
- A fake-`run` test: `--list --name-only -z` output with keys `filter.a.clean`, `filter.b.c.process`, `core.bare` yields overrides for `a` and `b.c` only; a name with `=` yields no status call and the note above; a `null` config read yields no status call and the note.
- The existing real-git integration test (`git.test.ts:260`) stays unchanged and green.

### Success Criteria:

#### Automated Verification:

- Repro test fails on Phase 1 code (reported) and passes after.
- `pnpm check` exits 0.
- Gate exits 0 or 2 with each item explained.

#### Manual Verification:

- Orchestrator reads the diff.

---

## Testing Strategy

### Unit Tests:

- Fake-`run` tests for R19 and filter-name parsing.

### Integration Tests:

- Real temp repos with marker commands for `core.fsmonitor` (status, ls-files, worktree list) and filter drivers (status).

### Manual Testing Steps:

1. None beyond diff review; behaviour on clean repos must be identical (existing integration test).

## Performance Considerations

Phase 2 adds one `git config` call per crosscheck (milliseconds). No perf test change.

## References

- Roadmap: `context/foundation/roadmap.md` S-52 note.
- Review: `docs/review-2026-12-01.md` R1, R19.
- Prior change: `context/archive/git-no-locks/` (or `context/changes/git-no-locks/plan.md`), S-35.

```gate
allow: ^packages/core/src/node/(git|worktrees|index)(\.test)?\.ts$
allow: ^packages/cli/src/map(\.test)?\.ts$
allow: ^context/(changes|archive)/git-no-fsmonitor/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Fixed flags on every git call, inert branch names

#### Automated

- [x] 1.1 New tests fail with the old arguments and pass with GIT_SAFE_ARGS
- [x] 1.2 pnpm check exits 0
- [x] 1.3 Gate exits 0 or 2 with each item explained

#### Manual

- [x] 1.4 Orchestrator reads the diff

### Phase 2: Filter drivers and submodules in git status

#### Automated

- [x] 2.1 Repro test fails on Phase 1 code and passes after
- [x] 2.2 pnpm check exits 0
- [x] 2.3 Gate exits 0 or 2 with each item explained

#### Manual

- [x] 2.4 Orchestrator reads the diff
