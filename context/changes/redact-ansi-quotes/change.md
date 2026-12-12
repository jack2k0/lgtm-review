---
change_id: redact-ansi-quotes
title: Redaction works through ANSI colour codes and quoted passwords with ( or [ (S-56)
status: impl_reviewed
created: 2026-12-02
updated: 2026-12-11
archived_at: null
---

## Notes

Roadmap S-56 (v0.7, High), R8, R9. Strip complete CSI/OSC sequences (reuse ANSI_RE, play.ts) before stripDroppedControls and before redact() on every output path (export-html, summary, --list, --json, LLM input). R9: a quoted value under a secret key is redacted unless the whole value is a placeholder. Corpus rows for both.
