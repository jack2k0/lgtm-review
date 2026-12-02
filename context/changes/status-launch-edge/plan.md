# status-launch-edge (S-54) Implementation Plan

## Overview

Roadmap S-54 (v0.7, High + real-log audit), review row R6. FR-002/FR-004: an edit that lands while a check is running is not covered by that check; the check ran on the old file. Research: `context/changes/status-launch-edge/research.md` (read it first; every file:line below comes from it).

## Current State Analysis

Coverage is `CheckRec.coveredSeq` compared with `EditRec.seq` (edit result position). `coveredSeq` is set to the launch seq at `analyze.ts:754`, then overwritten with the result seq for foreground checks at `analyze.ts:844` and `:852`. Background checks keep the launch seq (test `analyze.test.ts:637`). So `check launch → edit result → check result (exit 0)` is a false `checked` for a foreground check.

## Desired End State

- Every check covers only edits whose result arrived before the check's launch (`coveredSeq = useSeq`, foreground and background alike). `resultSeq` stays the completion position.
- Same-command edits keep today's classification: `orderedSeq` (`analyze.ts:981`, `:321-323`) is based on the check's launch seq when the command is a check: `before-check = base - 0.5`, `unknown = base`, `after-check = base + 0.5`.
- Every existing expectation and `*.labels.json` unchanged, especially `analyze.test.ts:383`, `:446-447`, `:631`, `:637`, `:1234`, `:1310`.
- Real-log PRE/POST audit: every status change is a former false `checked` that becomes `unchecked`, counted per category.

## What We're NOT Doing (orchestrator decisions, 2026-12-02; owner may override)

- Q-A: ordering between checks (`lastCompleted`, `hiddenFailure`, `supersedes`) follows `coveredSeq`, so it becomes launch order for all checks, as for background checks today (test `:631`). No separate result-order rule.
- Q-B: parallel tool_use blocks (edit and check in one message): the edit counts at its result position, so an edit whose result arrives after the check's launch is not covered (conservative).
- Q-C: a failing check overtaken by an edit becomes `unchecked: edits after last check`, not `failing` (same as background).
- Q-D: no rename of `coveredSeq`; fix its doc comment (`analyze.ts:103-106`).
- No schema change, no new dependency, no change to hints, scope or subagent merging.

## Phase 1: coverage at launch

### Changes Required:

#### 1. `packages/core/src/analyze.ts`

**Intent**: Remove the `coveredSeq = seq` assignments in the foreground result branches (`:844`, `:852`); update the `CheckRec.coveredSeq` doc comment. Re-base `orderedSeq` on `use.check.useSeq` when the pending use carries a check (gitOp edits unchanged).

#### 2. Tests (add only) in `packages/core/src/analyze.test.ts`

- Foreground: `toolUse(check)`, `edit` use + result, `toolResult(check, exit 0)` → `unchecked` with the edits-after-last-check reason; same with exit 1 → `unchecked` (Q-C).
- Parallel blocks: one assistant message with check and edit `tool_use`, edit result first → `unchecked`; check result first, edit result after → `unchecked`.
- Same-command forms unchanged: `sed -i ... && pnpm test` checked; `pnpm test && sed -i ...` unchecked; `make fmt && pnpm test` reason "edit in the same command as the last check".
- Subagent variant: a guest check whose launch/result timestamps straddle a parent edit → `unchecked`.
- Each new test fails on the old code (prove by restoring `:844`/`:852`; do not commit that).

#### 3. Optional new fixture

`packages/core/fixtures/sessions/fg-check-edit-during.jsonl` + `.labels.json` (new files only) if the analyzer test helpers cannot express the parallel-block case; otherwise skip and say so.

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

#### Manual Verification:

- Orchestrator runs the real-log PRE/POST audit back to back and records aggregates in `reviews/audit.md`.

## References

- Research: `context/changes/status-launch-edge/research.md`
- Prior: `context/archive/2026-12-02-status-chain-2/`

```gate
allow: ^packages/core/src/analyze(\.test)?\.ts$
allow: ^packages/core/fixtures/sessions/fg-check-edit-during\.(jsonl|labels\.json)$
allow: ^context/(changes|archive)/status-launch-edge/
deps: no
schema: no
labels: new-only
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: coverage at launch

#### Automated

- [ ] 1.1 New tests fail on the old code and pass
- [ ] 1.2 pnpm check and gate

#### Manual

- [ ] 1.3 Orchestrator records the real-log audit
