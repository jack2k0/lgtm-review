# S-49 checkpoint findings

reviewers: review_cleanup_pack, review_cleanup_second, k1, Terra

This ledger records the reviewed checkpoints through 69c056b and the phase 3 activation review. The cross-check column records independent confirmations. The evidence column also records each finding reviewer’s follow-up.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | scripts/gate.mjs:936 | Multiline assertion handling could suppress existing same-line or comment expectation evidence. | review_cleanup_second | review_cleanup_pack confirmed by static inspection of the code and scripts/gate.test.mjs:564–592, and ran node --test scripts/gate.test.mjs (37 passed). | fixed (100b6f8) | scripts/gate.test.mjs:564 covers both cases. The filing reviewer confirmed the fix by static inspection. | — |
| 2 | Important | scripts/gate.mjs:889 | An uncertain new scan could lose evidence of an old assertion argument change. | review_cleanup_second | review_cleanup_pack confirmed by static inspection of the code and scripts/gate.test.mjs:564–592, and ran node --test scripts/gate.test.mjs (37 passed). | fixed (100b6f8) | scripts/gate.test.mjs:580 covers incomplete new syntax. The filing reviewer confirmed the fix by static inspection. | — |
| 3 | Important | scripts/gate-ci.mjs:197 | A direct push delta outside documentation could pass without an explicit plan and skip scope enforcement. | review_cleanup_pack | review_cleanup_second confirmed by static inspection of the missing, unresolved, and valid committed-plan regression. | fixed (69c056b) | scripts/gate.test.mjs:800 covers a missing reference, an unresolved reference, and a valid committed plan. The filing reviewer confirmed the fix by static inspection. | — |
| 4 | Important | .github/workflows/ci.yml:12 | A later push to main could cancel or replace the run checking an earlier push range. | k1 | Terra confirmed from the workflow concurrency group and the runner's event range. | fixed (c6f83a1) | scripts/gate.test.mjs checks unique main push grouping and preserved per-ref cancellation. The test failed on the previous group. | — |
| 5 | Important | scripts/gate-ci.mjs:197 | An ordinary merge changing code could pass the push gate without scope enforcement. | Terra | k1 confirmed with synthetic two-parent history and a Medium source delta producing PASS and SKIP scope. | fixed (c6f83a1) | scripts/gate.test.mjs checks missing, unresolved, and valid plan references for an ordinary merge. The missing reference returned exit 0 before the fix. | — |

Reviewed checkpoint scope

- Phase 1 at 09cef35 had no findings. The cumulative gate flags the renamed test title at packages/cli/src/gate.test.ts:192. The existing assertion lines were preserved.
- Phase 2 at 100b6f8 included the fixes above. review_cleanup_pack cleared the lint and High-tier path scope.
- Release pins at 206cc16 were independently checked by both reviewers against the official major tags. The workflow diff contains the three action references.
- The inactive runner at 69c056b received review_cleanup_second clearance for exact PR parents and first-parent historical plan resolution. The rollout audit records the verified local range. [Rollout audit](rollout.md)
