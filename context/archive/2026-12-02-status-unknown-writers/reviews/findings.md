reviewers: agy, opus

agy model: gemini-4-neon-high; opus = Claude Opus subagent (not an author). Author: Sonnet subagent (Grok quota exhausted). Round 2 read of 929891a: orchestrator (Opus). Plan review: agy (`plan-review-agy.md`); round 1 agy report: `impl-review-agy.md`.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/analyze.ts:457 | an MCP-only edit is covered by a check in an agent worktree or outside the tree (no path) | opus | orchestrator: confirmed (read) | fixed (929891a) | unknown edit uses its call cwd as its path; worktree and `cd /tmp/other` tests fail before | — |
| 2 | Important | packages/core/src/unknown-writers.ts:65 | STRONG word without file noun fires on noun-first names (`browser_mouse_move`, `channel_rename`, `git_get_patch`) | agy | orchestrator | fixed (929891a) | unit tests fail before | — |
| 3 | Important | packages/core/src/parse.ts:329 | write shape ignores value types (`{path, patch: true}`) | agy | orchestrator | fixed (929891a) | unit tests | — |
| 4 | Important | packages/core/src/parse.ts:325 | camelCase keys (`targetFile`, `newContent`) missed | agy | orchestrator | fixed (929891a) | unit test | — |
| 5 | Nit | packages/core/src/unknown-writers.ts:37 | `code`/`line` nouns give false positives | agy | orchestrator | fixed (929891a) | unit tests | — |
| 6 | Nit | packages/core/src/analyze.test.ts:2655 | subagent tests used a name-rule tool; before-check case did not assert the missing suffix | agy | orchestrator | fixed (929891a) | branch-only tests rewritten | — |
| 7 | Nit | packages/core/src/unknown-writers.ts:4 | missing built-in names | agy | opus: none false-positive today | fixed (929891a) | added | — |
| 8 | Nit | packages/core/src/unknown-writers.ts:39 | serena `replace_regex`, JetBrains `rename_refactoring`/`reformat_file` missed | opus | orchestrator | fixed (929891a) | unit tests | — |

Real-log audit: 0 status changes before and after round 1 (`audit.md`). Deferred to the owner: research P3 (unanalysed or truncated subagent transcripts → `unchecked`), ORCHESTRATION.
