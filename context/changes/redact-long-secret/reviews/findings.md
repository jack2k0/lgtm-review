reviewers: gpt-6.1-terra, gpt-6.1-sol

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/redact.ts:1063 | Long unquoted literals containing opening brackets were exempted in full | gpt-6.1-sol | gpt-6.1-terra confirmed via Node on 53a6f86 and afe81a9 | fixed (f280e43) | pQ7k repeated 150 times plus an opening bracket and suffix, 7 new core regressions and an Edit HTML regression | — |
| 2 | Important | packages/core/src/redact.ts:1063 | Full disclosure with a1 repeated 300 times and a bracket | gpt-6.1-terra | gpt-6.1-sol refuted by direct Node comparison | rejected | The entropy rule masked this exact prefix. Mixed-case reproduction tracked in row 1 | — |

Round 2 on f280e43. Both reviewers confirmed the three bracket cases with direct Node assertions. No new findings.
