reviewers: codex

Codex reviewed `538852f` against the approved plan and then implemented the three path corrections in `4dea148`. The independent implementation cross-check required for High-tier changes is pending.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/cli/src/export.ts:175 | The export writer used the original output spelling after checking the resolved destination. | codex | Pending | fixed (4dea148) | `export.test.ts:159` checks the atomic write destination for a permitted parent alias. The final symlink test covers replacement of the directory entry while preserving its referent. | Implementation review |
| 2 | Important | packages/cli/src/llm.ts:385 | Cache directory creation lacked the planned ancestor re-check after asynchronous directory inspection. | codex | Pending | fixed (4dea148) | `llm.test.ts:1192` mocks a resolution failure before creation and verifies that the directory is absent. `llm.test.ts:1208` covers the check after creation and verifies that the cache stays empty. | Implementation review |
| 3 | Important | packages/cli/src/paths.ts:28 | The shared export containment check treated a colon in a valid POSIX child path as a Windows drive prefix. | codex | Pending | fixed (4dea148) | `paths.test.ts:34` covers the POSIX child. The preceding test covers a different Windows drive. | Implementation review |
| 4 | Important | packages/cli/src/e2e.test.ts:268 | Existing export tests require `0644`. The approved plan requires `0600` on both export paths. | codex | Pending | deferred (owner decision pending) | `AGENTS.md` requires stopping on a conflict with an existing expectation. The writer and existing expectations still use `0644`. | Implementation review |
| 5 | Important | packages/cli/src/cli.ts:427 | Startup refuses an unusable title cache with exit `1`. The approved plan calls for a warning and continued startup with caching disabled. | codex | Pending | deferred (owner decision pending) | `llm.test.ts:1133` asserts exit `1`. The CLI branch and existing expectation remain in place. | Implementation review |

The targeted CLI run passed 86 tests across `export.test.ts`, `llm.test.ts`, and `paths.test.ts`. With the three regression cases for findings 1–3 run against an isolated copy of `538852f`, all three failed at their intended assertions. CLI typecheck passed. The full check and plan gate passed on the source snapshot committed as `4dea148` in 31.212 seconds.
