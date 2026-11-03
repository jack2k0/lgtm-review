# Review findings: redact-bare-key

reviewers: haiku, opus

Implemented by OpenCode (GLM-5.3-Flash), 2026-11-03; two fix rounds by opus after review. Haiku ran 227 new differential inputs; opus reran them and the earlier 648 after each round. Final state: no regression against main, 0 non-idempotent outputs, timing under 120 ms at 2 MB. Real logs, 40386 texts: 0 changed. Fuzz: 0 new leaks. New tests fail on the old `redact.ts`; no existing expectation changed.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence |
|---|-----|-----------|---------|----------|-------------|---------|----------|
| 1 | Major | packages/core/src/redact.ts | Bare `key` after a technical name opened the context: `primary key: createdAt2024Index`, `sort key: ...`, `cache key: ...` | opus | haiku: ran | fixed | `cf477c8`, keep tests |
| 2 | Major | packages/core/src/redact.ts | Bare `key:` and `key=` hid ordinary code and config: `{ key: someVariableName1 }`, `key: myConfigValue2024`, `key = userSession2024Cache`, `key:` then an identifier | haiku | opus: ran | fixed | dropped from the plan; only `key is` / `key was` open; keep tests |
| 3 | Minor | packages/core/src/redact.ts | Still hidden: a long identifier after `key is` (`the key is configurationFileNameLong`) and after a named key on the next line (`Encryption key` then `placeholderTextValue2024`); `my key:` / `the key:` with a long token | haiku | opus: ran | deferred | the entropy test cannot tell an identifier from a token; rare in prose; 0 changes on real logs |
| 4 | Minor | packages/core/src/redact.ts | Still visible, same on main: `key: <token>`, `key=<token>`, a value two lines below a named key | haiku | opus: ran | deferred | by design after finding 2 |
