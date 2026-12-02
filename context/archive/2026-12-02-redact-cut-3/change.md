---
change_id: redact-cut-3
title: Display cuts keep long paths and diff markers, drop partial secrets (S-55)
status: archived
created: 2026-12-02
updated: 2026-12-02
archived_at: 2026-12-02T01:02:50Z
---

## Notes

Roadmap S-55 (v0.7, High), review rows R7 (checked), R10, R11 of `docs/review-2026-12-01.md`, plus the open "S-45 paths" review row. S-45 regression: `TOKEN_BODY` (`redact.ts:580`) includes `/ . + -`, so `dropTokenTail` empties a long whitespace-free path (`analyze.ts:783`, `parse.ts:309` → `filePath: ""`) and strips `+`/`-` of a long diff line (`diff.ts:61-63`). R10: `trimPartialSecret` also after `=`, `:`, `,`, `{`, `[`, quotes. R11: the 4096-character tail (`parse.ts:259`) handles its first partial line with its original context.
