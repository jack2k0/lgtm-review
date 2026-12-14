# Bare `key is <token>` and a named key with the value on the next line

Finding 5 of `context/archive/redact-key-names/reviews/findings.md`, the redaction gaps left in `context/ORCHESTRATION.md`. Push still needs the owner's OK. Owner's standing warning: do not over-hide ordinary text.

All work in `packages/core/src/redact.ts`.

## Phase 1: bare `key`

The context rule (`CTX_WORDS`, `CONTEXT`, `hasSecretContext`, entropy test with `ENT_MIN_CTX`) gets one more opener: the word `key` (case-insensitive, not preceded by a letter, digit, `_` or `-`), when followed by `:`, `=` or the word `is` (optionally `was`). `key` followed by a plain space and anything else does not open it. The value test stays the existing entropy test, unchanged. `CTX_KEY_NAME` and its blocked words stay as they are; a blocked name such as `the` does not stop the bare-`key` opener when `is`, `:` or `=` follows.

## Phase 2: named key, value on the next line

In `redactNextLine`: a line that ends in `<name> key` (the `CTX_KEY_NAME` rule: one name word not in the blocked list, then a space, `_` or `-`, then `key`), with or without a trailing `:` or `=`, or a line that ends in a bare `key:` or `key=`, takes the next line as its value when that line, trimmed, is one word that passes `isStrictValue` and is at least 16 characters long. Hide only that word, keep the indent. Only the next line.

## Revision after review, 2026-11-03

Bare `key:` and `key=`, on the same line or with the value on the next line, hid ordinary code and config in Haiku's differential: `{ key: someVariableName1 }`, `key: myConfigValue2024`, `key = userSession2024Cache`. They are dropped: only `key is` / `key was` open the context, and only a named key takes a next-line value. `key: <token>` stays visible, as on main. A technical name before `key` (`primary key is ...`) keeps it closed.

## Expected output (`\n` is a newline)

| Input | Output |
|---|---|
| `key is S3cr3tVpnToken0123456789` | `key is [redacted:secret]` |
| `the key is S3cr3tVpnToken0123456789` | `the key is [redacted:secret]` |
| `wireguard key\nS3cr3tVpnToken0123456789` | `wireguard key\n[redacted:secret]` |
| `wireguard key:\n  S3cr3tVpnToken0123456789` | `wireguard key:\n  [redacted:secret]` |

If a placeholder kind differs, stop and report the actual output.

Unchanged byte for byte, count 0:

- `the key point is S3cr3tVpnToken0123456789`
- `press the key Ctrl1Shift2P`
- `the key is short`
- `the key is in the drawer`
- `key: value`
- `key: S3cr3tVpnToken0123456789`
- `key=S3cr3tVpnToken0123456789`
- `key:\nS3cr3tVpnToken0123456789`
- `const o = { key: someVariableName1, other: 2 };`
- `key is Important`
- `monkey: S3cr3tVpnToken0123456789`
- `hotkey=S3cr3tVpnToken0123456789`
- `wireguard key\nThe next paragraph explains it`
- `wireguard key\nImportant`
- `wireguard key\nShort1Ab`
- `primary key\nUserAccountId20241103`
- `the key\nS3cr3tVpnToken0123456789`
- `sort key:\nS3cr3tVpnToken0123456789`
- `index key\nS3cr3tVpnToken0123456789`

Every existing test keeps passing; do not change any existing expectation. Tests: every row, exact output, `redact(redact(x)).text === redact(x).text`. In `redact.perf.test.ts`: 1 MB of `key is ` repeats and 1 MB of `wireguard key\n` repeats, each under 500 ms.

Do not open `~/.claude/projects`; the orchestrator measures real logs, aggregates only.

```gate
allow: ^packages/core/src/redact\.ts$
allow: ^packages/core/src/redact\.test\.ts$
allow: ^packages/core/src/redact\.perf\.test\.ts$
allow: ^context/(changes|archive)/redact-bare-key/
deps: no
schema: no
```
