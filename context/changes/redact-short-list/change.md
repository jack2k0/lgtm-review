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

## Follow-ups

- `redactThenFlat` and `redactKeepBreaks` lose list spans when the rules also unescape the flattened text, shorten a repository path with a space, or the text around repeats. Needs exact offsets out of the rules. Today's result equals the one before this change.
- A list head inside a block comment over several lines, after an unclosed list, can be missed (`goesOn` cache).
- An unclosed list in flattened text hides values up to the end of the text.
- The `curl -u` rule splits a marker (`[redacted:[redacted:secret]`), also before this change.
