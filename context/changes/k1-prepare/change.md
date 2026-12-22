---
change_id: k1-prepare
title: Build the private K1 snapshot from local session logs
status: impl_reviewed
created: 2026-12-22
updated: 2026-12-22
archived_at: null
---

## Notes

`scripts/k1-sample.mjs` draws the preregistered sample from a metadata snapshot, but nothing in the repository creates that snapshot. The next preregistered cutoff is 25 December 2026, 22:33:49 UTC. This change adds the preparer only. It does not change the sampler, the preregistration, a rule or a label, and it runs on real logs only when the owner starts it.
