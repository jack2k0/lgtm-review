# YAML plain scalar boundaries
One High phase stacked on d0b256e. Only edit core redact.ts and the two redact-yaml.test.ts / export-yaml.test.ts suites plus this change directory. The old plan directory and export-html.ts below are inherited for the cumulative gate against main and must stay unchanged.
1. Show red core and synthetic Edit → createAnalyzer → buildExportInput → renderExport tests for indented punctuation (including --- ... ~~~) and suffix on both sides. Cover initial content and continuation, comments, blank rows, malformed rows, idempotence, CRLF, document boundary, ordinary adjacent mapping and hunk isolation.
2. Distinguish initial structure from continuation by indentation and scalar state per version. Avoid display boundaries within content. Fail closed on ambiguous continuation. Preserve line counts, linear scanning and nonsecret siblings. Check text outputs and HTML.
3. Targeted green then full gate before commit. Independent High review of the revised algorithm, cross-check Important findings and record verdicts. No changes to protected expectations.
```gate
allow: ^context/changes/redact-yaml-scalar/
allow: ^context/changes/redact-yaml-diff/
allow: ^packages/cli/src/(export-html\.ts|export-yaml\.test\.ts)$
allow: ^packages/core/src/(redact\.ts|redact-yaml\.test\.ts)$
deps: no
schema: no
```
