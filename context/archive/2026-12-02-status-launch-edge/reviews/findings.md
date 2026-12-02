reviewers: agy, sonnet

agy model: gemini-4-neon-high. Author: Grok 4.6. Orchestrator (Opus): plan, Q-B revision and its withdrawal after the real-log audit (replan), audits, round-2 read. Plan review: agy (`plan-review-agy.md`). Round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/analyze.ts:519 | per-file scope tracking keeps `lastUseSeq` of the edit with the greatest result seq, not the greatest launch seq | agy, sonnet | both (read) | fixed (6092f8a) | test "same file … out of launch order"; fails with the overwrite | — |
| 2 | Important | packages/core/src/analyze.ts:231 | synthetic `seq` bump in `evidenceOf` for hints | agy | sonnet: judged correct but untested; opus: accepted as a workaround to remove | fixed (6092f8a) | `EditEvidence.useSeq` + `lastCheckCoverage` shared with `judge`; hint test for launch-edit-result-result | — |
| 3 | Nit | packages/core/src/analyze.ts:1007 | redundant ternary in `useAt`; `after-check` shell edit launch position too early under concurrent checks | agy, sonnet | opus: confirmed | fixed (6092f8a) | `after-check` useSeq = command result seq; concurrent test | — |
| 4 | Nit | packages/core/src/analyze.ts:516 | launch condition untested in hiddenFailure, supersedes, docsAfter, scope filter | sonnet, agy | sonnet: mutation runs | fixed (6092f8a) | one test per condition; each fails when its condition is removed | — |
| 5 | Nit | packages/core/src/analyze.ts:500 | overlapping fg checks: `lastCompleted` stays the later-finishing check even if only the other covers the edit → unchecked | sonnet | opus: confirmed (toward unchecked) | deferred | allowed by the audit gate; owner queue in ORCHESTRATION | — |
| 6 | Nit | packages/core/src/analyze.ts | a stale failing check overlapping an edit no longer blocks a later pass of another family | sonnet | opus: matches the sequential case on main | rejected | rule consequence, documented in `audit.md` run 3; not seen in real logs | — |
| 7 | Pre-existing | packages/core/src/analyze.ts:495 | `c.useSeq > lastEdit` compares a launch with a result position | sonnet | opus: unchanged from main | deferred | outside S-54; ORCHESTRATION | — |
| 8 | Important | context/changes/status-launch-edge/plan.md | first implementation (revised Q-B, launch ordering) produced 2 false `checked` and 1 false `failing` on real logs | opus (audit) | transition script + compare.mjs | fixed (54d6f45) | replan; audit run 2/3 only `checked → unchecked` | audit |
