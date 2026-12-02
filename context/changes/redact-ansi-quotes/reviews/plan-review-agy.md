**Verdict: APPROVE WITH CHANGES**

1. **[High] Cross-package control-strip dependency & unspecified module path**
   The plan requires `strip ANSI → strip controls → redact` in `packages/core/src/llm-input.ts` (`pushField`, listed under P2 "cli paths"), but `stripDroppedControls` lives in `packages/cli/src/export-html.ts` and `core` cannot import `cli`. `stripAnsi`'s target file is also unnamed (`ansi.ts` is blocked by the `gate` allowlist).
   *Fix:* Move both `stripAnsi` and `DROPPED_CONTROL_CHARS_RE`/`stripDroppedControls` into `packages/core/src/redact.ts` (or add `ansi.ts` to `gate`), re-export from `index.ts`, and move `llm-input.ts` edits and tests into P1.

2. **[High] `ANSI_RE` misses `tput sgr0` (`\x1b(B`) and ST control strings**
   `ANSI_RE` only handles CSI and OSC. Common charset escapes like `\x1b(B` (`tput sgr0`) survive `stripAnsi`; `stripDroppedControls` then drops `\x1b`, leaving `(B` adjacent to tokens (`(Bghp_...`), which defeats the `NB` lookbehind and leaks.
   *Fix:* Extend `ANSI_RE` to strip charset designations (`\x1b[()*+][0-9A-Za-z]`) and ST-terminated DCS/SOS/PM/APC (`\x1b[PX^_][^\x1b]*\x1b\\`), while leaving bare `ESC`+letter untouched (`format.test.ts:311`). Document 8-bit `\u009b` CSI as a known README gap.

3. **[High] R9 template/reference exemptions risk failing open**
   Research suggests keeping `:693`'s leading `{{` check, which leaks secrets like `password: "{{abc123"`. Unanchored `${VAR}` or `<...>` matches would similarly leak `"${VAR}realSecret"`.
   *Fix:* Enforce whole-value anchored checks (`^\{\{[\s\S]*\}\}$`, full `<...>`, full `${VAR}`) in the quoted-secret branch; add tests asserting `"{{abc123"`, `"${VAR}secret"`, and `"<x>secret"` redact, while `"{{ secrets.db }}"` and `"process.env.DB_PASSWORD"` stay intact.

4. **[Medium] Missing fast-path guard & unverified ESC test assertions**
   Calling `stripAnsi` at `redact()` entry without a fast path adds regex work to every `redact()`/`escapeHtml()` call, risking perf regressions. Research also noted ESC in `e2e.test.ts:49` and `format.test.ts:45-49` without verifying whether they expect ANSI preservation in redacted output.
   *Fix:* Require `if (!s.includes("\x1b")) return s;` in `stripAnsi`; verify `e2e.test.ts:49` and `format.test.ts:45-49` before editing.

5. **[Medium] Missing security & edge-case tests**
   *Fix:* Add tests for OSC terminated by ST (`\x1b\\`), secrets inside OSC 8 URLs, `buildLlmInput` ANSI+controls, `redact(redact(x)) === redact(x)` idempotence, and long unterminated CSI/OSC inputs (no leak, linear time).
