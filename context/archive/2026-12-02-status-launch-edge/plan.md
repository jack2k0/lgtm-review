# status-launch-edge (S-54) Implementation Plan

## Overview

Roadmap S-54 (v0.7, High + real-log audit), review row R6. FR-002/FR-004: an edit that lands while a check is running is not covered by that check; the check ran on the old file. Research: `context/changes/status-launch-edge/research.md` (read it first; every file:line below comes from it).

## Current State Analysis

Coverage is `CheckRec.coveredSeq` compared with `EditRec.seq` (edit result position). `coveredSeq` is set to the launch seq at `analyze.ts:754`, then overwritten with the result seq for foreground checks at `analyze.ts:844` and `:852`. Background checks keep the launch seq (test `analyze.test.ts:637`). So `check launch → edit result → check result (exit 0)` is a false `checked` for a foreground check.

## Desired End State

- Every check covers only edits whose result arrived before the check's launch (`coveredSeq = useSeq`, foreground and background alike). `resultSeq` stays the completion position.
- Same-command edits keep today's classification: when the command carries a check that is not `ignored`, `orderedSeq` (`analyze.ts:981`, `:321-323`) gives `before-check = useSeq - 0.5` and `unknown = useSeq`; `after-check` stays `seq + 0.5` (the result position), so a concurrent check launched while the command ran cannot cover it.
- Every existing expectation and `*.labels.json` unchanged, especially `analyze.test.ts:383`, `:446-447`, `:631`, `:637`, `:1234`, `:1310`.
- Real-log PRE/POST audit: every status transition pair is bucketed with a count in `reviews/audit.md` (`checked → unchecked` expected; `failing → unchecked` allowed by Q-C). Any `failing → checked` blocks the merge and reopens Q-A.

## What We're NOT Doing (orchestrator decisions, 2026-12-02; owner may override)

- Q-A: ordering between checks (`lastCompleted`, `hiddenFailure`, `supersedes`) follows `coveredSeq`, so it becomes launch order for all checks, as for background checks today (test `:631`). Risk: an earlier-launched, late-finishing failing check behind a later-launched pass. Accepted only if the audit shows zero `failing → checked`; otherwise stop and replan (prefer unresolved concurrent failures in `hiddenFailure`).
- Q-B (revised during implementation, 2026-12-02): an edit made with an edit tool (Edit, Write, MultiEdit, NotebookEdit, and the same in subagents) counts at its `tool_use` position (launch), not its result. Reason: the existing expectation `packages/core/src/subagents.test.ts` "finding 1.2" (parallel subagents, edit called before the check, same timestamps) pins `checked`, and AGENTS.md forbids editing it. R6's case (edit launched after the check launched) stays uncovered. Cost: in parallel blocks an edit launched before the check but finishing after it counts as covered. Shell edits keep `orderedSeq` (result-based, re-based as above).
- Q-C: a failing check overtaken by an edit becomes `unchecked: edits after last check`, not `failing` (same as background).
- Q-D: no rename of `coveredSeq`; fix its doc comment (`analyze.ts:103-106`).
- No schema change, no new dependency, no change to hints, scope or subagent merging.

## Phase 1: coverage at launch

### Changes Required:

#### 1. `packages/core/src/analyze.ts`

**Intent**: Remove the `coveredSeq = seq` assignments in the foreground result branches (`:844`, `:852`). Re-base only `before-check` and `unknown` in `orderedSeq` on `use.check.useSeq` when the pending use carries a non-ignored check; `after-check` and gitOp edits unchanged. Update stale comments: `CheckRec.coveredSeq` (`:103-106`), `:82-83` ("before the result"), `:116` ("newest result" → launch order), `:501` ("finished").

#### 2. Tests (add only) in `packages/core/src/analyze.test.ts`

- Foreground: `toolUse(check)`, `edit` use + result, `toolResult(check, exit 0)` → `unchecked` with the edits-after-last-check reason; same with exit 1 → `unchecked` (Q-C).
- Parallel blocks: one assistant message with check and edit `tool_use`, edit result first → `unchecked`; check result first, edit result after → `unchecked`.
- Same-command forms unchanged: `sed -i ... && pnpm test` checked; `pnpm test && sed -i ...` unchecked; `make fmt && pnpm test` reason "edit in the same command as the last check".
- Subagent variant: a guest check whose launch/result timestamps straddle a parent edit → `unchecked`.
- Concurrent: `pnpm test && sed -i a.ts` (launch 1, result 4) with another passing check launched at 2, result 3 → the sed edit is not covered (`unchecked`).
- Q-A pair: failing check A launched first, finishing last; passing same-family check B launched after A, finishing before A → record the result in the report (expected by Q-A: B decides) and say whether it matches `:631`.
- Subagent edit during a parent check → `unchecked`.
- Old-code failure proof (restore `:844`/`:852`, do not commit) applies to the edit-lands-before-check-result cases; regression tests that already pass today are marked as such in the report.

Plan review by agy Neon (2026-12-02): APPROVE WITH CHANGES; all 5 findings folded in (`reviews/plan-review-agy.md`).

#### 3. Optional new fixture

`packages/core/fixtures/sessions/fg-check-edit-during.jsonl` + `.labels.json` (new files only) if the analyzer test helpers cannot express the parallel-block case; otherwise skip and say so.

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

#### Manual Verification:

- Orchestrator runs the real-log PRE/POST audit back to back and records aggregates and transition pairs in `reviews/audit.md`; zero `failing → checked`.


## Replan after the first real-log audit (2026-12-02, orchestrator)

The launch-coverage implementation (commit 8e60403) moved 2 real-log prompts `unchecked → checked` (truth: unchecked) and 1 `checked → failing` (truth: checked). Causes: (1) revised Q-B counted an edit at its launch, so parallel blocks where the edit result came after the check result became covered (false `checked`); (2) Q-A launch ordering let an earlier-finishing failing check decide. Both decisions are withdrawn. New rule (supersedes Desired End State bullets 1-2, Q-A and Q-B above):

- `CheckRec.coveredSeq` keeps today's meaning (result position for foreground checks, launch for background). Ordering between checks is unchanged from `main`.
- An edit is covered by a check only when BOTH hold: the edit landed before the check's coverage position (`coveredSeq > edit.seq`, as today) AND the edit was launched before the check was launched (`check.useSeq > edit.useSeq`). New field `EditRec.useSeq` = the edit's tool_use seq (edit tools, host and subagent); shell edits from one command get `useSeq` relative to the command's check launch: `before-check` = `useSeq - 0.5`, `unknown` = `useSeq`, `after-check` = `useSeq + 0.5` (so `unknown` keeps the reason "edit in the same command as the last check").
- Every place that compares an edit (or the max edit position, e.g. `lastEdit`) with a check's `coveredSeq` also applies the launch condition (track the max edit `useSeq` next to the max edit `seq`). Includes `scope.ts` if it compares positions.
- Expected outcomes: R6 (check launched, then an edit launched and landed, then the check result) → uncovered; parallel edit+check where the edit result comes after the check result → uncovered (as on main); `subagents.test.ts` "finding 1.2" → `checked` unchanged; test `:631` unchanged.
- Review round 1 (2026-12-02): `after-check` shell edits get `useSeq` = the command's result seq (the edit finished before it, its launch time inside the command is unknown); `EditEvidence` carries `useSeq` and `hints.ts` applies the launch condition itself (no synthetic `seq`).
- Audit gate: transition pairs must be only `checked → unchecked` / `failing → unchecked`; any `unchecked → checked` or `checked → failing` blocks.

## References

- Research: `context/changes/status-launch-edge/research.md`
- Prior: `context/archive/2026-12-02-status-chain-2/`

```gate
allow: ^packages/core/src/(analyze|hints)(\.test)?\.ts$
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

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

#### Manual

- [x] 1.3 Orchestrator records the real-log audit
