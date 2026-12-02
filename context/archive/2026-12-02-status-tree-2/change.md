---
change_id: status-tree-2
title: A check covers only its own tree (S-43)
status: archived
created: 2026-12-02
updated: 2026-12-02
archived_at: 2026-12-02T01:48:00Z
---

## Notes

Roadmap S-43 (v0.6, High + real-log audit), H2. A whole-project (null-scope) check covers only its own tree: the session root or the git toplevel of the check's cwd (`scope.ts:232`, `analyze.ts:449-454`). A root outside the session is not an ordinary scope (`scope.ts:44-53`). Outside path arguments (vitest positional `../x`, `--manifest-path`, `--rootDir`) get a scope. Quote-aware `tokens()` (`check-patterns-classify.ts:234-236`). Owner decision 2026-11-18: YES — an edit outside the session tree is not covered by a whole-project check (FR-017 wording change); L13: a failing full run stays visible after a later green scoped check.
