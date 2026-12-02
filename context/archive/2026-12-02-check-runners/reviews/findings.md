reviewers: agy, opus

agy model: gemini-4-neon-high; opus = Claude Opus subagent (not an author). Author: Sonnet subagent (Grok quota exhausted). Round 2 read of 13ba551: orchestrator (Opus). Plan review: agy (`plan-review-agy.md`); round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/check-patterns-classify.ts:214 | detached container runs (`docker exec -d`, `--detach`, `compose run -d`) counted as reliable checks (new masking hole) | opus, agy | both (probe) | fixed (13ba551) | 6 tests fail before | — |
| 2 | Important | packages/core/src/check-patterns-scope.ts:142 | boolean flags in value-option sets swallow the next argument and widen the scope | agy | orchestrator (read) | fixed (13ba551) | scope tests fail before | — |
| 3 | Important | packages/core/src/check-patterns-scope.ts:277 | `swift test --scratch-path` used as the scope | agy | orchestrator | fixed (13ba551) | test | — |
| 4 | Important | packages/core/src/check-patterns-scope.ts:290 | bazel flag values read as packages | agy | orchestrator | fixed (13ba551) | 3 tests | — |
| 5 | Nit | packages/core/src/check-patterns-classify.ts:742 | `playwright test-server`, `cypress run-ct` matched by `\b` | agy | orchestrator | fixed (13ba551) | tests | — |
| 6 | Nit | packages/core/src/check-patterns-scope.ts:485 | a container `cd` applied to the host scope | opus, agy | both | fixed (13ba551) | test | — |
| 7 | Nit | packages/core/src/check-patterns-scope.ts:258 | playwright `-c` dir joined onto path args | agy | orchestrator | fixed (13ba551) | test | — |
| 8 | Nit | packages/core/src/check-patterns.ts:113 | mocha/swift-testing signals not anchored | opus | orchestrator | fixed (13ba551) | negatives | — |

Real-log audit: 0 status changes before and after round 1 (`audit.md`).
