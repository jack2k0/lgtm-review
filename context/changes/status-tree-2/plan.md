# status-tree-2 (S-43) Implementation Plan

## Overview

Roadmap S-43 (v0.6, High + real-log audit), H2, L5, L13. A check covers only its own tree. Owner decision 2026-11-18: YES, an edit outside the session tree is not covered by a whole-project check (FR-017 wording changes); L13: a failing full run stays visible after a later green scoped check. Research: `context/changes/status-tree-2/research.md` (read it first; all file:line from there).

## Current State Analysis

A null scope ("whole") covers every absolute path outside `.claude/worktrees/` (`scope.ts:232`, `analyze.ts:430-436`): sibling worktrees, other repos, any outside path. A whole check run from outside the session covers the session's edits (`scope.ts:62`). `cd ../x && pnpm -r test` is "whole" (`check-patterns-scope.ts:344-358`). jest `--rootDir`, pytest `--rootdir` are ignored; cargo `--manifest-path`, mvn `-f` make the check "whole"; vitest `--root` is ignored with positionals. `tokens()` (`check-patterns-classify.ts:246`) splits quoted args. A failing full run before the last edit leaves no note (`analyze.ts:458-460, 559-572`).

## Desired End State

- Quoted option values (`-t 'a b'`, `-k "a and b"`) do not become scope roots.
- Outside path arguments (`vitest ../x`, `--root`, `--rootDir`, `--rootdir`, `--manifest-path`, mvn `-f`) give a scope rooted at that path.
- A whole-project check covers only edited files under the session root; a whole check run from a cwd outside the session covers none of the session's files (cwd-rooted scope). Uncovered files get the `check-scope` hint; the reason label for files outside the session is "outside the session tree".
- A passing scoped check after a failing full run and a later edit stays `checked` with the note "earlier full run failed" (L13).
- FR-017 in `context/foundation/prd.md` updated with the owner-approved wording (research §6); its measurement sentence updated after the audit.
- No existing expectation or `*.labels.json` changes. Real-log audit: transition pairs counted; every change must be `checked → unchecked` or a scope-note change, attributed to the tree rule.

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- Q1: the tree is the session root only (core has no git toplevel). If the audit flips prompts of sessions started in a subdirectory, stop and add an injected `repoRoot` option in a follow-up.
- Q2: when every edited code file lies outside the tree, the prompt is `unchecked` ("no checks ran"), as for agent worktrees today.
- Q3: `resolveScope` is not changed (an ancestor root stays whole-of-session; `scope.test.ts:28-31`).
- Q4: L13 is a note on `checked`, not `failing`.
- Q6: quote-aware tokens are a scope-only helper; global `tokens()` is unchanged.
- No schema change, no new dependency.

## Phase 1: quote-aware scope tokens (L5)

**Files**: `packages/core/src/check-patterns-scope.ts` (~349), `packages/core/src/check-patterns-tree.ts` (~97), tests in `packages/core/src/check-patterns.test.ts`.
**Tests**: `vitest -t 'a b'` → root "."; `pytest -k "a and b"` → root "."; an existing scoped form still scopes.

## Phase 2: outside path arguments

**Files**: `packages/core/src/check-patterns-scope.ts` (`segmentRoots`), tests in `check-patterns.test.ts`.
**Tests**: each listed flag/positional gives the right root; `--manifest-path ../x/Cargo.toml` → root `../x`; mvn `-f sub/pom.xml` → `sub`.

## Phase 3: tree rule (H2)

**Files**: `packages/core/src/scope.ts`, `packages/core/src/analyze.ts` (`checkScopeOf` ~346, `scopeGaps`, `coversNone`), `packages/core/src/hints.ts` (label text only if needed), tests in `scope.test.ts` / `analyze.test.ts`.
**Tests**: sibling-worktree edit + whole check → hint + reason "(outside the session tree)" or `unchecked` when it is the only edit; outside absolute path edit; whole check run from a sibling dir covers nothing; `cd ../x && pnpm -r test`; an in-tree edit is still covered.

## Phase 4: L13 note

**Files**: `packages/core/src/analyze.ts` (`supersedes` ~559-572), tests in `analyze.test.ts`.
**Tests**: failing full run → edit → passing scoped check → `checked`, reason contains "earlier full run failed"; `analyze.test.ts:2340`/`:2362` unchanged.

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

- [ ] 1.1 New tests fail on the old code and pass
- [ ] 1.2 pnpm check and gate

### Phase 2: outside path arguments

#### Automated

- [ ] 2.1 New tests fail on the old code and pass
- [ ] 2.2 pnpm check and gate

### Phase 3: tree rule (H2)

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate

### Phase 4: L13 note

#### Automated

- [ ] 4.1 New tests fail on the old code and pass
- [ ] 4.2 pnpm check and gate

### Phase 5: FR-017 + audit

#### Automated

- [ ] 5.1 pnpm check and gate

#### Manual

- [ ] 5.2 Orchestrator records the real-log audit
