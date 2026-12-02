---
change_id: paths-inside
title: Output dirs refuse paths inside the repo; refused archive exits non-zero; 0600 exports (S-48)
status: implemented
created: 2026-12-02
updated: 2026-12-02
archived_at: null
---

## Notes

Roadmap S-48 (v0.6, High), M6, extended with R18: realResolve (paths.ts) rethrows non-ENOENT errors instead of walking up; cacheRoot (llm.ts) re-checks the guard on the realpath after mkdir.

The path corrections and the owner-approved export permissions and cache-refusal behavior are implemented. The [review ledger](reviews/findings.md) records the independent cross-checks and verification.
