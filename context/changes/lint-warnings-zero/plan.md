# Fix the 82 ESLint warnings and make warnings errors

On `change/lint-warnings-zero` in `../lgtm-review-lint-warnings-zero`. Follow [AGENTS.md](../../../AGENTS.md) and the [review steps](../../../REVIEW.md). Planning snapshot c268125.

High (`eslint.config.mjs`, plus whichever High source files carry warnings) · 2 reviewers.

On c268125 `eslint .` reports 0 errors and 82 warnings: no-explicit-any 48, no-useless-escape 15, no-control-regex 5, no-regex-spaces 4, no-empty 3, no-useless-assignment 3, prefer-const 2, no-unused-expressions 2.

## Phase 1: fix the warnings

- Fix each warning so behaviour is identical. Regexes (`no-useless-escape`, `no-regex-spaces`, `no-control-regex`) live in redaction and status-rule files: rewrite only when the regex is provably the same language (e.g. `\-` outside a class, ` {2}` for two spaces); otherwise keep it and add `// eslint-disable-next-line <rule> -- <reason>`. `no-control-regex` on purpose (ANSI, NUL) gets the disable comment, not a rewrite.
- `any` in tests → `unknown` or a real type; in src → a real type.
- For every regex you change, add the old and new regex to a temporary script that runs both over all strings in `packages/core/fixtures/` and the test files, and report "N inputs, 0 differences". Do not commit that script.

## Phase 2: no new warnings

- In `eslint.config.mjs` change every `"warn"` to `"error"`, and set `linterOptions.reportUnusedDisableDirectives: "error"`. Do not touch `package.json` (manifest, would need `deps: yes`).

```gate
allow: ^eslint\.config\.mjs$
allow: ^packages/[^/]+/src/
allow: ^scripts/audit/compare\.mjs$
allow: ^scripts/[^/]+\.mjs$
allow: ^context/changes/lint-warnings-zero/
deps: no
schema: no
```
