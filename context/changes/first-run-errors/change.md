---
change_id: first-run-errors
title: Explain an empty result and a missing directory
status: impl_reviewed
created: 2026-12-22
updated: 2026-12-22
archived_at: null
---

## Notes

The roadmap asks for exit 1 when `--dir` does not exist. The protected test `packages/cli/src/e2e.test.ts` "no sessions => message, exit 0" runs `--list --dir /home/user/other`, a directory that does not exist, and expects exit 0. Until the owner decides, `--list` and `--json` keep exit 0 for that case and say on stderr that the directory does not exist.
