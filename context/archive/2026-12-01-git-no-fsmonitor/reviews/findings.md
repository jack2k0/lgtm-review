reviewers: agy, sonnet

agy model: gemini-4-neon-high. Author: Grok 4.6 (implementation), Opus (orchestrator: listFiles env deviation, verification). Plan review: agy Neon, 6 findings folded into the plan before implementation (`plan-review-agy.md`).

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/node/git.ts:150 | a non-UTF-8 filter subsection decodes to U+FFFD, the `-c` override misses it and the clean filter still runs | agy | opus: confirmed (test fails without the check) | fixed (d082580) | real-git test "skips status when a filter subsection name is not valid UTF-8" and fake-run test fail without the `�` check | — |
| 2 | Important | packages/core/src/node/git.test.ts:682 | `required=true` test does not fail on Phase 1 code | agy | sonnet + grok: refuted (both ran it on Phase 1 code: `git status failed.`) | rejected | with `filter.z.required=true` and no command, status fails on old code; passes with `required=false` override | — |
| 3 | Nit | packages/core/src/node/git.ts:218 | same skip note when `git config --list` itself fails | agy, sonnet | both | fixed (d082580) | distinct note `git status skipped: could not read the repository config.` | — |
| 4 | Nit | packages/core/src/node/git.test.ts:558 | R19 fake-run stubs return null for `config`, status branch is dead code | agy | opus: confirmed (read) | fixed (d082580) | stubs return `""` for `config` | — |
| 5 | Nit | packages/core/src/node/git.ts:223 | `--ignore-submodules=dirty` hides dirty content inside submodules from `uncommitted` | sonnet | opus: confirmed (plan decision) | rejected | intended: no git process inside submodules; pointer changes still listed | — |

Round 2 (fix diff only): Opus read d082580; no new findings. Sonnet probes with real repos (filter names with dots/uppercase, include, config.worktree, submodule fsmonitor and filter): no marker ran.
