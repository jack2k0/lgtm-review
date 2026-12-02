# Real-log audit, S-54 status-launch-edge (2026-12-02)

Orchestrator, host only, aggregates only. PRE = CLI built at `main`, POST = CLI built at the branch head, run back to back. Two tools: `scripts/audit/compare.mjs` (tool vs independent truth) and a scratchpad script that counts PRE→POST status pairs per prompt (counts only, not committed).

## Run 1 (commit 8e60403, launch coverage + revised Q-B + launch ordering) — rejected

Pairs: 2 `unchecked → checked`, 1 `checked → failing`, rest unchanged (698 prompts, 16 projects). compare.mjs: tool-checked/truth-unchecked rose, tool-failing/truth-checked rose. Both decisions (Q-B at edit launch, Q-A launch ordering) withdrawn; replan in `plan.md`.

## Run 2 (commit 54d6f45, edit covered only if launched before the check and landed before its result)

- Pairs: 545 no-changes, 102 unchecked, 47 checked, 3 failing unchanged; **1 `checked → unchecked`**; no other transition. Plan gate (only `→ unchecked` transitions) met.
- compare.mjs (same corpus both runs: 16 projects, 698 tool rows, 7 excluded): B status 627/689 → 626/689. The changed row is tool `unchecked` / truth `checked`, category "shell-written-doc-or-scratch-counts": the uncovered edit is a shell write that truth ignores as doc/scratch. That classification gap pre-exists (same category already had 1 row on main); S-54's rule itself behaved as specified (the edit was launched after the check was launched).

## Run 3 (commit 6092f8a, after review round 1)

Pairs unchanged from run 2: 1 `checked → unchecked`, no other transition (698 prompts, 16 projects).

Known rule consequence (Sonnet probe O, not seen in real logs): a failing check that was launched before an edit and finished after it no longer covers that edit, so it no longer blocks a later passing check of another family (`failing → checked` in that overlap). This matches the sequential case on main (a failing check that finished before the edit does not block either).
