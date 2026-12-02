reviewers: agy, sonnet

agy model: gemini-4-neon-high. Author: Grok 4.6 (all phases and round-1 fixes). Orchestrator (Opus): plan, decisions, real-log audit, round-2 read of the fix diff. Plan review: agy Neon, 5 findings folded in (`plan-review-agy.md`). Round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/check-patterns-evidence.ts:112 | `A \|\| T` / `false && T` look at `segs[i-1]`, not the operator before T's pipeline head | agy | opus: confirmed (read) | fixed (c850547) | tests `true \|\| echo x \| pnpm test`, `false && echo x \| pnpm test` fail on the old code | — |
| 2 | Important | packages/core/src/check-patterns-evidence.ts:139 | unobserved and exit-not-owned aggregate separately; their union is missed (`! pnpm lint \|\| pnpm test`) | agy | opus: confirmed (read) | fixed (c850547) | test `! pnpm lint \|\| pnpm test` exit 0 → no checks ran | — |
| 3 | Important | packages/core/src/analyze.ts:846 | scanning for a failure line on `A \|\| T` exit 0 and on `false && T` reads another segment's output (`./precheck.sh \|\| pnpm test`) | agy | opus: confirmed (shell semantics: T cannot fail with exit 0) | fixed (c850547) | `skippedOnPass` / `neverRan` hide without scan; branch-only test changed (absent on main: `git show main:… \| grep -c` = 0) | — |
| 4 | Important | packages/core/src/check-patterns-classify.ts:692 | `isFilteredCheck` treats an earlier check after `;`/newline as the exit owner | agy | opus: confirmed (read) | fixed (c850547) | tests `go vet; go test \| grep FAIL` and newline form → filtered | — |
| 5 | Important | packages/core/src/check-patterns-evidence.ts:62 | `! false && T` treated as a short circuit | agy | opus: confirmed (read) | fixed (c850547) | test `! false && pnpm test` exit 0 checked, exit 1 failing | — |
| 6 | Nit | packages/cli/README.md:159 | README says "after `true \|\|`", the rule covers any `A \|\| T` | agy, sonnet | both | fixed (c850547) | README reworded | — |
| 7 | Nit | packages/core/src/analyze.test.ts:1895 | stray double blank line | sonnet | opus: confirmed | fixed (c850547) | removed | — |
| 8 | Nit | packages/core/src/check-patterns-evidence.ts:112 | `A \|\| T` hides a genuine pass (`[ -f x ] \|\| pnpm test` exit 0) | sonnet | opus: plan decision | deferred | S-53 plan: hidden is the safe side; a pass-summary rule is a later follow-up (ORCHESTRATION owner queue) | — |
| 9 | Nit | packages/core/src/analyze.ts | the reason can name a check that did not run (`pnpm test \|\| pnpm lint` → "test + lint passed") | sonnet | opus: confirmed (status right, text loose) | deferred | reason text only; tracked in ORCHESTRATION for S-58 cleanup | — |
| 10 | Pre-existing | packages/core/src/check-patterns.ts:82 | `FAILED` / `N failed` signals match test titles under masked exits | sonnet | opus: same on main | deferred | pre-existing; tracked in ORCHESTRATION | — |
| 11 | Nit | packages/core/src/check-patterns-classify.ts | `pipelineHeadIndex` duplicated in classify and evidence | opus (round 2) | — | deferred | style; next change touching both files | — |

Round 2 (fix diff c850547 only): Opus read it; no new Important findings. Real-log audit re-run PRE == POST (`audit.md`).
