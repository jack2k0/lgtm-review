# status-tree-2 (S-43) Implementation Plan

## Overview

Roadmap S-43 (v0.6, High + real-log audit), H2, L5, L13. A check covers only its own tree. Owner decision 2026-11-18: YES, an edit outside the session tree is not covered by a whole-project check (FR-017 wording changes); L13: a failing full run stays visible after a later green scoped check. Research: `context/changes/status-tree-2/research.md` (read it first; all file:line from there).

## Current State Analysis

A null scope ("whole") covers every absolute path outside `.claude/worktrees/` (`scope.ts:232`, `analyze.ts:430-436`): sibling worktrees, other repos, any outside path. A whole check run from outside the session covers the session's edits (`scope.ts:62`). `cd ../x && pnpm -r test` is "whole" (`check-patterns-scope.ts:344-358`). jest `--rootDir`, pytest `--rootdir` are ignored; cargo `--manifest-path`, mvn `-f` make the check "whole"; vitest `--root` is ignored with positionals. `tokens()` (`check-patterns-classify.ts:246`) splits quoted args. A failing full run before the last edit leaves no note (`analyze.ts:458-460, 559-572`).

## Desired End State

- Quoted option values (`-t 'a b'`, `-k "a and b"`) do not become scope roots.
- Outside path arguments (`vitest ../x`, `--root`, `--rootDir`, `--rootdir`, `--manifest-path`, mvn `-f`) give a scope rooted at that path.
- The tree is the git toplevel of the session directory (realpath), computed in `packages/core/src/node/` with `runGit(dir, ["rev-parse", "--show-toplevel"])` (S-52 safe flags) and passed to the analyzer as a new `AnalyzeOptions.repoRoot`; without it (not a repo, git missing, pure-core callers) the tree is the session root. A whole-project check covers only edited files under the tree; a whole check run from a cwd outside the tree covers none of them (cwd-rooted scope); `cd <dir> && whole-check` is rooted at `<dir>`. Per FR-017 the status does not change: each uncovered file gets the `check-scope` hint and the reason ends with exactly "(outside the session tree)" (not "(scoped to …)"), with dedicated hint text.
- A passing scoped check after a failing full run and a later edit stays `checked` with the note "earlier full run failed" (L13).
- FR-017 in `context/foundation/prd.md` updated with the owner-approved wording (research §6); its measurement sentence updated after the audit.
- No existing expectation or `*.labels.json` changes. Real-log audit: transition pairs counted; every change must be `checked → unchecked` or a scope-note change, attributed to the tree rule.

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- Q1 (revised after plan review): the tree is the git toplevel of the session dir (injected `repoRoot`, realpath; edit paths compared after the same normalisation), fallback session root. Sessions started in a monorepo subdirectory therefore keep whole-repo coverage.
- Q2 (revised): no status change for outside-tree edits; hint + reason note only, as FR-017 specifies for scoped checks. `coversNone` is not extended to the tree rule.
- Q3: `resolveScope` is not changed (an ancestor root stays whole-of-session; `scope.test.ts:28-31`).
- Q4: L13 is a note on `checked`, not `failing`.
- Q6: quote-aware tokens are a scope-only helper; global `tokens()` is unchanged.
- No schema change, no new dependency.

Plan review by agy Neon (2026-12-02): APPROVE WITH CHANGES; all 7 findings folded in (`reviews/plan-review-agy.md`): Q1 and Q2 revised as above.

## Phase 1: quote-aware scope tokens (L5)

**Files**: `packages/core/src/check-patterns-scope.ts` (~349), `packages/core/src/check-patterns-tree.ts` (~97), tests in `packages/core/src/check-patterns.test.ts`.
**Tests**: `vitest -t 'a b'` → root "."; `pytest -k "a and b"` → root "."; `--flag="a b"`; an unterminated quote fails safe (root "."); `check-patterns-tree.ts` callers covered; an existing scoped form still scopes.

## Phase 2: outside path arguments

**Files**: `packages/core/src/check-patterns-scope.ts` (`segmentRoots`), tests in `check-patterns.test.ts`.
**Tests**: `--root`, `--rootDir`, `--manifest-path`, mvn `-f` (file or directory), both `--flag val` and `--flag=val`; `--manifest-path ../x/Cargo.toml` → root `../x`; `vitest --root a b/c.test.ts` joins `--root` only onto relative positionals. pytest `--rootdir` is NOT a scope (it sets the config root; collection still follows cwd/positionals). `placeCheckScope` keeps a `cd <prefix>` root when the command itself is whole (`cd ../x && pnpm -r test` → root `../x`).

## Phase 3: tree rule (H2)

**Files**: `packages/core/src/scope.ts`, `packages/core/src/analyze.ts` (`AnalyzeOptions.repoRoot`, `checkScopeOf` ~346, `scopeGaps`), `packages/core/src/hints.ts` (dedicated hint text), `packages/core/src/node/read.ts` (+ the cli call sites that build analyzer options, e.g. `packages/cli/src/api.ts`, `cli.ts`) to compute and pass `repoRoot` once per session dir, tests in `scope.test.ts` / `analyze.test.ts` / a node test with a temp git repo.
**Tests**: sibling-worktree edit + whole check → `checked`, hint, reason "(outside the session tree)"; outside absolute path; `~`-style path; mixed in-tree and outside edits; whole check run from a sibling dir covers nothing; `cd ../x && pnpm -r test`; session started in `repo/packages/web`, edit in `repo/packages/core`, `pnpm -r test` → covered (with repoRoot); same without repoRoot → hint; symlinked session dir (realpath) covered; `sessionRoot === null` unchanged; in-tree edits unchanged. Before phase 3, grep fixtures for edits outside their session cwd and list any golden/label impact; if one would change, STOP.

## Phase 4: L13 note

**Files**: `packages/core/src/analyze.ts` (`supersedes` ~559-572), tests in `analyze.test.ts`.
**Rule**: also match a failed null-scope run of the same family with `coveredSeq < lastCompleted.coveredSeq` that finished before the last edit, excluding in-flight overlap (`useSeq <= lastEditUse && coveredSeq > lastEdit`), and only when no newer passing full/aggregate run of that family exists. Existing post-edit `supersedes` (`analyze.test.ts:1843`) unchanged.
**Tests**: failing full run → edit → passing scoped check → `checked`, reason contains "earlier full run failed"; same with an intervening passing full run → no note; `analyze.test.ts:2340`/`:2362`/`:1843` unchanged.

## Phase 5: FR-017 + audit

**Files**: `context/foundation/prd.md` (FR-017), `packages/cli/README.md` if it describes scope, `context/changes/status-tree-2/reviews/audit.md` (orchestrator).

## Success Criteria (each phase)

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

#### Manual Verification (phase 5):

- Orchestrator runs the real-log audit (transition pairs + compare.mjs) and records aggregates.

```gate
allow: ^packages/core/src/(scope|analyze|hints|check-patterns|check-patterns-scope|check-patterns-tree|check-patterns-classify)(\.test)?\.ts$
allow: ^packages/core/src/node/(read|git|index)(\.test)?\.ts$
allow: ^packages/cli/src/(api|cli|list|summary|export|sessions)(\.test)?\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/foundation/prd\.md$
allow: ^context/(changes|archive)/status-tree-2/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: quote-aware scope tokens (L5)

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: outside path arguments

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: tree rule (H2)

#### Automated

- [x] 3.1 New tests fail on the old code and pass
- [x] 3.2 pnpm check and gate

### Phase 4: L13 note

#### Automated

- [x] 4.1 New tests fail on the old code and pass
- [x] 4.2 pnpm check and gate

### Phase 5: FR-017 + audit

#### Automated

- [x] 5.1 pnpm check and gate

#### Manual

- [x] 5.2 Orchestrator records the real-log audit
