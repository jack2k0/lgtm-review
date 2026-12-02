---
change_id: redact-after-collapse
title: Multi-line redaction rules survive one-line display (S-46)
status: archived
created: 2026-12-02
updated: 2026-12-02
archived_at: 2026-12-02T01:53:25Z
---

## Notes

Roadmap S-46 (v0.6, High), M1 / R12 (confirmed at `45c825b`, `summary.ts:68` `red(flat(text))`). Redact first, collapse whitespace only at render time: `analyze.ts:1079` (title), `parse.ts:290,297`, `analyze.ts:775` + `steps.ts:71`, `summary.ts:66,81,86,143`. A multi-line corpus (YAML list under a secret key, value on the next line, secret table column) runs through every output, the LLM input included.
