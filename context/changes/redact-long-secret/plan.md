# Redact entire long unquoted secret assignments

## Single phase

Add core regressions for 299, 300, 301 and 600 characters and a 16 MiB value, nesting through an ordinary assignment, delimiters and following text. Add a synthetic Edit and pass it through the analyzer, export input builder and HTML renderer with diffs. Check the original value and its suffix, the redaction marker and ordinary text. Exercise the redacted JSON, list, summary and title inputs for a prompt carrying the same assignment.

Use the existing unquoted assignment delimiters, and replace a secret value through its complete run. Anchor scanning at the known value offset and advance past the run. Keep ordinary assignment recursion bounded, and let the assignment scan handle any nested keys directly when an ordinary value exceeds its bound.

Record failing tests before implementation and verify the targeted tests and the phase gate with `--run-check` before committing.

```gate
allow: ^context/changes/redact-long-secret/(change|plan)\.md$
allow: ^context/changes/redact-long-secret/reviews/findings\.md$
allow: ^packages/core/src/redact(\.test)?\.ts$
allow: ^packages/cli/src/export-html\.test\.ts$
labels: none
deps: no
schema: no
```
