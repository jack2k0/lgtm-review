reviewers: agy, sonnet

agy model: gemini-4-neon-high. Authors: Grok 4.6 (phases 1-4), Opus (phase 5 docs), Sonnet subagent (round-1 fixes, after the Grok quota ran out). Round 2 read of c53e04e: Opus (not Sonnet). Plan review: agy (`plan-review-agy.md`); round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/check-patterns-scope.ts:214 | jest `--rootDir` not joined onto path args (widens or mis-roots the scope) | agy, sonnet | both (probe) | fixed (c53e04e) | rootDir join tests fail on the old code | — |
| 2 | Important | packages/core/src/analyze.ts:592 | a masked full run could clear the L13 note | agy | sonnet (fixer): `!checkFailed` already excludes masked runs | rejected | behaviour-equivalent; regression tests added for masked and in-flight cases | — |
| 3 | Important | packages/core/src/check-patterns-scope.ts:244 | cargo `-p`/mvn `-pl` returned null before reading `--manifest-path`/`-f`; `-f=` kept quotes | agy | opus: confirmed (read) | fixed (c53e04e) | tests fail on the old code | — |
| 4 | Important | context/foundation/prd.md:158 | FR-017 text said a check from an outside dir ends with "(outside the session tree)"; code scopes it to that dir | agy | opus: confirmed | fixed (c53e04e) | FR-017 and README describe "(scoped to <dir>)" and the ancestor case | — |
| 5 | Important | packages/core/src/node/read.ts:21 | `repoRoot` null coerced to undefined, 20-line cwd cap, `null` cached forever | agy | opus: confirmed (read) | fixed (c53e04e) | repoRoot computed in read.ts from the session cwd, no cap, only found roots cached (256); tests: cwd after line 20, git init later | — |
| 6 | Nit | packages/core/src/check-patterns-scope.ts:364 | `\\` inside double quotes not handled | agy | opus | fixed (c53e04e) | test | — |
| 7 | Nit | packages/core/src/scope.ts:219 | `~` paths and symlinked parents give false hints; non-isAbs cwd check | agy, sonnet | sonnet: probe | fixed (c53e04e) | `~/…` never a gap; `repoRootLogical`; tests | — |
| 8 | Nit | packages/core/src/check-patterns-scope.ts | `cd ../x && cd ..` prefix not normalised | sonnet | opus | fixed (c53e04e) | test | — |

Real-log audit: 0 status changes before and after round 1 (`audit.md`).
