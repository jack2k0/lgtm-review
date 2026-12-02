reviewers: agy, opus

agy model: gemini-4-neon-high; opus = Claude Opus subagent (not an author). Authors: Grok 4.6 (phases 1-3), Sonnet subagent (phase 4 and round-1 fixes, after the Grok quota ran out). Round 2 read of 21a5639: orchestrator (Opus). Plan review: agy (`plan-review-agy.md`); round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/redact.ts:1062 | list item with trailing spaces or a YAML comment escapes | agy | opus: same leak on main (pre-existing) | fixed (21a5639) | tests fail before the fix | — |
| 2 | Important | packages/core/src/redact.ts:1093 | phase-4 walk skips a nested `- client_secret:` item and leaks its value (regression) | agy | orchestrator: confirmed (read) | fixed (21a5639) | test fails before the fix | — |
| 3 | Important | packages/core/src/redact.ts:1057 | tab indent after spaces ends the list early | agy | opus: pre-existing | fixed (21a5639) | visual-column indent; test | — |
| 4 | Important | packages/core/src/redact.ts:1008 | `*` bullets and `-V` without space escape | agy, opus | both: pre-existing | fixed (21a5639) | tests | — |
| 5 | Important | packages/core/src/redact.ts:1771 | `redactKeepBreaks` runs pass 1 twice | agy, opus | both | fixed (21a5639) | reuses `kept`; 200 KB perf case | — |
| 6 | Important | packages/cli/src/format.ts:116 | `--list` reason/branch/files single-pass | agy | orchestrator: confirmed | fixed (21a5639) | `red` = `redactKeepBreaks`; multi-line reason test | — |
| 7 | Nit | packages/cli/src/export-html.test.ts:592 | no exact `(N redactions)` assertion; no `tokens:` corpus row | agy | orchestrator | fixed (21a5639) | exact count 6 (prompt text + title, 3 secrets each) | — |
| 8 | Nit | packages/core/src/redact.ts:1737 | `\v`, `\f`, `\u0085`, Unicode separators not treated as line breaks | opus | orchestrator | fixed (21a5639) | `password:\vV` corpus row | — |
| 9 | Nit | packages/cli/src/export-html.ts:313 | export footer count is lower than visible placeholders for fields redacted in core | opus | orchestrator: display only | deferred | ORCHESTRATION (S-58 cleanup) | — |
| 10 | Pre-existing | packages/core/src/redact.ts | YAML block scalars (`password: \|\n  V`) not redacted | opus | orchestrator: new shape | deferred | S-47 redact-shapes-3 | — |
