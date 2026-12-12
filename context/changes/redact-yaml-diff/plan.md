# Redact short YAML secrets in HTML diffs

## Phase 1

1. Reproduce the leak with synthetic Edit records through `createAnalyzer`, `buildExportInput` and `renderExport`. Check short values in adjacent removed and added rows, shared context, unaffected ordinary fields, separate hunks, and displayed row classes and counts. Check the same secret shape in other redacted text outputs.
2. Redact old and new hunk text independently to preserve each version's YAML structure. Combine results for context rows and hide a row if available results conflict. Keep hunk boundaries and preserve row alignment. Handle indented short scalar values under structurally identified secret keys in core.
3. Run targeted baseline and final tests, the complete `pnpm check`, and the repository phase gate. Keep existing labels, tests and goldens intact.

```gate
allow: ^context/changes/redact-yaml-diff/
allow: ^packages/cli/src/(export-html\.ts|export-yaml\.test\.ts)$
allow: ^packages/core/src/(redact\.ts|redact-yaml\.test\.ts)$
deps: no
schema: no
```
