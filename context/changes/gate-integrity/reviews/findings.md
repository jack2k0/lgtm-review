# S-49 checkpoint findings

reviewers: review_cleanup_pack, review_cleanup_second

This ledger records the reviewed checkpoints through 69c056b. Golden approval enforcement and CI activation remain open. The cross-check column records independent confirmations. The evidence column also records each finding reviewer’s follow-up.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | scripts/gate.mjs:936 | Multiline assertion handling could suppress existing same-line or comment expectation evidence. | review_cleanup_second | review_cleanup_pack confirmed by static inspection of the code and scripts/gate.test.mjs:564–592, and ran node --test scripts/gate.test.mjs (37 passed). | fixed (100b6f8) | scripts/gate.test.mjs:564 covers both cases. The filing reviewer confirmed the fix by static inspection. | — |
| 2 | Important | scripts/gate.mjs:889 | An uncertain new scan could lose evidence of an old assertion argument change. | review_cleanup_second | review_cleanup_pack confirmed by static inspection of the code and scripts/gate.test.mjs:564–592, and ran node --test scripts/gate.test.mjs (37 passed). | fixed (100b6f8) | scripts/gate.test.mjs:580 covers incomplete new syntax. The filing reviewer confirmed the fix by static inspection. | — |
| 3 | Important | scripts/gate-ci.mjs:197 | A direct push delta outside documentation could pass without an explicit plan and skip scope enforcement. | review_cleanup_pack | review_cleanup_second confirmed by static inspection of the missing, unresolved, and valid committed-plan regression. | fixed (69c056b) | scripts/gate.test.mjs:800 covers a missing reference, an unresolved reference, and a valid committed plan. The filing reviewer confirmed the fix by static inspection. | — |

Reviewed checkpoint scope

- Phase 1 at 09cef35 had no findings. The cumulative gate flags the renamed test title at packages/cli/src/gate.test.ts:192. The existing assertion lines were preserved.
- Phase 2 at 100b6f8 included the fixes above. review_cleanup_pack cleared the lint and High-tier path scope.
- Release pins at 206cc16 were independently checked by both reviewers against the official major tags. The workflow diff contains the three action references.
- The inactive runner at 69c056b received review_cleanup_second clearance for exact PR parents and first-parent historical plan resolution. The rollout audit records the verified local range. [Rollout audit](rollout.md)
