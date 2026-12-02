---
change_id: status-chain-2
title: Trust checked only when the check ran and its exit was observed (S-53)
status: archived
created: 2026-12-02
updated: 2026-12-02
archived_at: 2026-12-02T00:08:39Z
---

## Notes

Roadmap S-53 (v0.7, High + real-log audit). R2 (checked), R3, R4, R5, R17 of `docs/review-2026-12-01.md`: `true || T`, `false && T`, `! T` (also after `time`/assignments), `T && x &` / `A && T &`, `exitMasked` with a later top-level `|`/`||`/`;`/newline, pipes into `head`/`tail`/`true`, `isFilteredCheck` only for the first segment, `flake8 --exit-zero` disagreement settled by a test. Fixtures for every form; real-log PRE/POST audit.
