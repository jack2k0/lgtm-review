# K5 implementation review

reviewers: s57_review, Terra

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Important | packages/cli/src/api.ts | A later unchanged poll could cause an older titles load to permanently miss prompts. | s57_review | Terra reproduced the dropped generation and missed title path. | fixed (2bf1051) | Deterministic overlap and real titler regressions cover unchanged overlap and obsolete enqueue. | — |
| 2 | Important | packages/cli/src/api.ts | Same-metadata recreation after observed deletion reused details and validators associated with the previous file. | Terra | s57_review traced the warmed detail and Play cache to reuse of the old key. | fixed (2bf1051) | Reappearance regressions exercise conditional and fresh details, diff, Map, Play and titles. | — |
