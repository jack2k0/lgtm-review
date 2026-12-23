---
change_id: missing-dir-exit
title: Exit 1 for a missing directory in --list and --json
status: impl_reviewed
created: 2026-12-23
updated: 2026-12-23
archived_at: null
---

## Notes

Follow-up of `first-run-errors`, which kept exit 0 for `--list` and `--json` because a protected test expected it. On 2026-12-23 the owner approved changing that expectation to exit 1, as the roadmap says.

## Follow-ups

- `scripts/audit-status.mjs:102`: print the stderr of the CLI when it fails, not only the hint about the build.
