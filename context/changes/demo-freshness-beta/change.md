---
change_id: demo-freshness-beta
title: Verify the synthetic demo and checkout quickstart
status: implementing
created: 2026-12-11
updated: 2026-12-11
archived_at: null
---

## Notes

K9 adds a read-only freshness check for the tracked synthetic demo, aligns the checkout quickstart with the pinned pnpm workflow, and captures two recurring rules from S-58 and S-49. The S-58 renderer changed the banner count while the synthetic demo body stayed byte-equivalent.

## Proposed lesson entries

### Canonicalize synthetic session working directories

- **Context**: Synthetic session fixtures for smoke, demo and browser verification.
- **Problem**: A fixture and the CLI encoded an underscored path differently. A logical temporary path can also differ from the physical path discovery sees.
- **Rule**: Resolve the synthetic working directory to its physical path before constructing the session directory. Use that path and the shared `projectDirFor` encoder for fixture writes and CLI reads.
- **Applies to**: plan, plan-review, implement, impl-review

### Give each required push range a distinct concurrency identity

- **Context**: CI jobs that verify every push’s before-to-after range.
- **Problem**: In S-49, grouping by branch could cancel an unchecked event range. A newer push can also replace a pending group member while a running job is allowed to finish.
- **Rule**: Give each required push range a distinct concurrency identity so a newer push cannot replace its check.
- **Applies to**: plan, plan-review, implement, impl-review
