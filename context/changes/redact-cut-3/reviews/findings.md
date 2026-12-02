reviewers: agy, sonnet

agy model: gemini-4-neon-high. Author: Grok 4.6. Orchestrator (Opus): plan, phase-1 fail-before proof, round-2 read of 6ef2105. Plan review: agy (`plan-review-agy.md`). Round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/check-patterns.ts:138 | mid-token drop before `redact(lead + first)` destroys a split flag (`--passw` + `ord hunter2`) and leaks the value | agy | opus: confirmed (test fails before fix) | fixed (6ef2105) | tests `--passw`/`ord`, `Authorization: Bea`/`rer` | — |
| 2 | Important | packages/core/src/redact.ts:521 | `lastDelimSegment` ignores a previous word ending in a delimiter (`x=Bearer: abc`) | agy | opus: confirmed (test) | fixed (6ef2105) | three tests | — |
| 3 | Important | packages/core/src/redact.ts:474 | escaped-quote JSON keys and backtick keys bypass the assignment check | agy | opus: confirmed (test) | fixed (6ef2105) | `{\"password\":\"hunter`, backtick tests | — |
| 4 | Important | packages/core/src/analyze.ts:865 | tailLead applied after `withoutExitPrefix` stripped line 1 | agy | opus: confirmed (test) | fixed (6ef2105) | `Exit code 1` test | — |
| 5 | Important | packages/core/src/analyze.ts:827 | `cutPath` step target keeps raw newlines | agy, sonnet | opus: confirmed (read) | fixed (6ef2105) | whitespace normalised; test passed before (summary path), kept as guard | — |
| 6 | Nit | packages/core/src/parse.test.ts:393 | no findMaskedFailure test with a secret inside the lead | agy | opus | fixed (6ef2105) | test added | — |
| 7 | Nit | packages/core/src/parse.ts:501 | tail and tailLead joined twice | agy | opus | fixed (6ef2105) | one pass | — |
| 8 | Nit | packages/core/src/parse.test.ts:415 | vacuous `not.toContain("ghp_")` (branch-only test) | agy | opus: absent on main (`grep -c` = 0) | fixed (6ef2105) | removed | — |
| 9 | Nit | packages/core/src/redact.ts:476 | short token prefix after `/` survives a cut (`a/ghp_abc`) | sonnet | opus: fail closed | fixed (6ef2105) | token-prefix check after `/`; benign paths unchanged | — |
| 10 | Nit | packages/core/src/redact.ts:467 | quoted value with a space leaks its first word (`password = "hunter two`) | sonnet | opus | fixed (6ef2105) | word-before-previous check; `echo "hello world` unchanged | — |
| 11 | Nit | packages/core/src/analyze.ts:198 | `[long-path]` and trailing-`/` cuts are treated as real files by editTouch; distinct long paths can merge | sonnet, agy | opus: fails closed (never empty, never a secret) | deferred | UI handling of the sentinel; ORCHESTRATION | — |

Round 2 (6ef2105 only): Opus read the lead handling (redact joined text first, strip redacted prefix, fail closed to an empty line, drop the completed token and a trimmed next token); no new findings.
