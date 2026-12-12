reviewers: gpt-6.1-terra, gpt-6.1-sol

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/redact.ts:1244 | Short scalar continuation or value after a blank or comment remained visible | gpt-6.1-terra | gpt-6.1-sol confirmed via Node, orchestrator via CLI export | fixed (f06c914) | Synthetic Edit HTML and CRLF tests in export-yaml and redact-yaml | — |
| 2 | Important | packages/cli/src/export-html.ts:212 | Context counted twice with changed rows | gpt-6.1-terra | gpt-6.1-sol confirmed via projection probe, orchestrator via CLI | fixed (f06c914) | Shared password row with mode change now counted once | — |
| 3 | Important | packages/cli/src/export-html.ts:205 | Splitting the original display order could lose credential protection | orchestrator | Author reproduced with split netrc in failing regression | fixed (f06c914) | Compatibility pass plus side projections, split netrc regression | — |
| 4 | Nit | packages/cli/src/export-html.ts:236 | A literal tilde in a secret canceled the replacement count in the interim fix | orchestrator | Author reproduced with a failing HTML assertion | fixed (f06c914) | Positive marker deltas per kind, tilde regression | — |
| 5 | Important | packages/core/src/redact.ts:1312 | Indented separator-like lines end a valid plain scalar early and expose its suffix | gpt-6.1-terra | gpt-6.1-sol confirmed via Node and Ruby YAML.safe_load, orchestrator via exported HTML | deferred | BLOCKED at round 2. Tracked below in this ledger for a revised plan. Do not integrate | — |

## Blocked after round 2 on f06c914

Both reviewers confirmed the earlier fixes. The new Important finding blocks integration regardless of the automated gate result. REVIEW.md requires reconsidering the approach after two rounds.

Reproduce with Node using the core import and `redact("password:\n  firstx\n  ---\n  second")`. Repeat with three dots and three tildes. Ruby YAML.safe_load reads each as a single folded scalar. All three synthetic Edit exports retain the final word.

A revised plan should separate plain scalar continuation from generic display boundaries. Track indentation and the start of scalar content per version and hunk. Test indented punctuation, real column-zero document boundaries, comments, adjacent mappings, malformed rows, row counts, idempotence and both diff sides before another review cycle.
