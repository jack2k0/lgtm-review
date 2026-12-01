---
change_id: git-no-fsmonitor
title: Git calls never run a program from the target repo's config (S-52)
status: archived
created: 2026-12-01
updated: 2026-12-01
archived_at: 2026-12-01T23:21:34Z
---

## Notes

Roadmap S-52 (v0.7, High). R1: `core.fsmonitor` in a `--dir` repo's config runs a program on `git status`/`ls-files`; prepend `-c core.fsmonitor=` (consider `core.hooksPath`, `protocol.allow`) in `runGit` (`packages/core/src/node/git.ts`) and `listFiles` (`packages/cli/src/map.ts`). R19: `gitCrosscheck` refuses a branch name starting with `-` and cuts the fallback note with `cutForDisplay`. Source: `docs/review-2026-12-01.md`.
