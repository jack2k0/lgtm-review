---
change_id: redact-short-list
title: Redact short values in lists under a secret key
status: planned
created: 2026-12-22
updated: 2026-12-22
archived_at: null
---

## Notes

Reproduced on `e75f5de` with synthetic values. Under `passwords:`, `password:`, `secrets:` and `api_keys:` the block items `hunter2`, `s3cr3t`, `abc123` and `Tr0ub4d` survive `redact()`. In flow lists (`passwords: [a, b]`) and JSON arrays, on one line or several, the longer `password123X` survives as well.
