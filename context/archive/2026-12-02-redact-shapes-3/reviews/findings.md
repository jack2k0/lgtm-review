reviewers: agy, opus

agy model: gemini-4-neon-high; opus = Claude Opus subagent (not an author). Author: Sonnet subagent (Grok quota exhausted). Round 2 read of 3aadc2e: orchestrator (Opus). Plan review: agy (`plan-review-agy.md`); round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/redact.ts:1195 | a tag/anchor before the block indicator (`password: !vault \|`) leaves the content in clear | opus | orchestrator: confirmed (read) | fixed (3aadc2e) | 4 tests fail before | — |
| 2 | Important | packages/core/src/llm-input.ts:55 | LLM titles get only `repoDir`; the logical `--dir` reaches the LLM endpoint | opus | orchestrator | fixed (3aadc2e) | gate amended; 2 tests fail before | — |
| 3 | Important | packages/core/src/redact.ts:1469 | htpasswd `.exe`, `-bC12`, `-`-prefixed passwords leak | agy | orchestrator | fixed (3aadc2e) | tests fail before | — |
| 4 | Important | packages/core/src/redact.ts:1191 | lenient block mode eats prose and fences | agy, opus | both | fixed (3aadc2e) | stops at a blank line after content, fences, `---`, `...`, `}`/`]`; README | — |
| 5 | Important | packages/core/src/redact.ts:1495 | `.pgpass` rule redacts ordinary log lines; `\:` escapes and timestamps | agy, opus | both | fixed (3aadc2e) | anchored at line start with an optional label; numeric db rejected; README gap for lower-case passwords with spaces | — |
| 6 | Important | packages/cli/src/format.ts:55 | `repoDirOpts` overwrote repoDirs; the logical `--dir` leaked when the session root is physical | agy | orchestrator | fixed (3aadc2e) | variadic `repoDirOpts`; symlink test fails before | — |
| 7 | Important | packages/core/src/redact.ts:1444 | ldap `-xw`, `-w-secret` leak | agy | orchestrator | fixed (3aadc2e) | tests | — |
| 8 | Nit | packages/core/src/redact.ts:1443 | upper-case `LDAPSEARCH`/`HTPASSWD` not matched | opus | orchestrator | fixed (3aadc2e) | `i` flag; tests | — |
| 9 | Nit | packages/core/src/redact.ts:1192 | `>2-`/`\|-2` indicators re-redacted and counted | agy | orchestrator | fixed (3aadc2e) | branch test updated | — |
| 10 | Nit | packages/cli/src/format.test.ts:277 | control-char test omits bidi | agy | orchestrator | fixed (3aadc2e) | branch test updated | — |

Owner queue (not in scope): `.envrc` as an env file; `@`/`#` in `--summary`.
