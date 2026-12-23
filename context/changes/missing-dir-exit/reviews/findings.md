# Review findings: missing-dir-exit

reviewers: sonnet, agy

Implementation: Claude Opus. Both reviewers read `84dcb7e` and approved it.

| Severity | Finding | Verdict | Evidence |
|---|---|---|---|
| Nit | `scripts/audit-status.mjs` answers a missing directory with a hint about the build and hides the message of the CLI (sonnet) | deferred | it now fails instead of reporting zero counts; outside this plan, tracked in `context/changes/missing-dir-exit/change.md` |
