**Verdict: APPROVE WITH CHANGES**

1. **[High] `flatRedacted` single-pass before `oneLine` cut leaks flat-first shapes.**
   `flatRedacted` (`flat(redact(s))`) runs only pass 1 before `cutForDisplay` in `steps.ts:71` (`oneLine`). Multi-line shapes that pass 1 misses (`"password":\n"Secret..."`, `--password\nSecret...`, `password:\nhunter2`) get flattened and cut mid-secret, risking broken syntax (e.g., unclosed quotes) that defeats pass 2 in renderers and bypasses S-45/S-55 partial-token protection.
   **Fix:** Have `flatRedacted` run both passes (`redactThenFlat`) whenever `/[\r\n\u2028\u2029]/` is present, so `cutForDisplay` always cuts after both passes.

2. **[High] Phase 4 (`redactNextLine` list items + `tokens:`) risks over-redaction and unverified golden drift.**
   Consuming every consecutive `- ` item without stop/indent/value rules will wipe benign markdown bullet lists after prose (e.g., `Reset password:\n- click save`), and bare `tokens:` matches benign lexer/CSS/LLM token lists. Research §3 scanned the 59 fixtures only against *current* rules, not Phase 4.
   **Fix:** Specify indent and termination rules (stop on blank lines, de-indent, non-list lines) and value-shape gating for `tokens:` and prose-preceded bullets; re-run the fixture scan against Phase 4 rules to confirm zero golden diffs.

3. **[Medium] `redactThenFlat` return type, redaction counts, and fast-path guard are underspecified.**
   `export-html.ts` tracks `(N redactions)`. Plan does not state whether `redactThenFlat` returns `RedactResult` (summing pass 1 + pass 2) or `string`; double-counting placeholders on pass 2 would break export goldens. Also, skipping `flat` when no newline/tab/double-space is present misses leading/trailing/Unicode whitespace (`\u2028`/`\u2029`/`\u00a0`).
   **Fix:** Export a `RedactResult`-returning variant (or return `RedactResult`), assert pass 2 returns `count: 0` on placeholders, and gate pass 1 strictly on `/[\r\n\u2028\u2029]/` so single-line inputs do one `redact(flat(s))` pass (preserving `*.perf.test.ts` budgets on 4k-char commands).

4. **[Medium] Unverified consumers: `llm-input.ts` and `failureExcerpt`.**
   Research says `llm-input.ts:111-117` redacts the "raw normalized field" without confirming normalization preserves newlines; 2-line `failureExcerpt` (`steps.ts:118`) consumers are untraced.
   **Fix:** Verify `llm-input.ts` normalization and all `failureExcerpt` consumers before Phase 2; add `llm-input.ts` to the gate `allow` list if it collapses newlines pre-redact.

5. **[Low] Missing tests and PEM flattening bloat.**
   `redactPem` emits `[redacted]` per line, bloating flattened titles; `hasSecretContext` widens across flattened lines on pass 2 (fail-closed, acceptable).
   **Fix:** Add tests for `opts.title`/`meta.title` multi-line secrets, `oneLine` truncation mid-secret on flat-first shapes, >200-char truncated PEM in `PromptAnalysis.text`, idempotence with `count: 0` on pass 2, and Phase 4 benign lists.
