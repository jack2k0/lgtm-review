# Review ledger: cleanup-v06

reviewers: opus, haiku

Author: Sonnet. Gemini had no quota, so Haiku is the second reviewer.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Nit | packages/core/src/steps.ts:71 | The comment says that the output redacts single-line input; the local API and `--raw` do not | opus, haiku | both reported it | fixed (this commit) | comment and plan reworded | plan review |

Both reviewers compared every `cutForDisplay` call and the moved function on both commits: no behaviour change.
