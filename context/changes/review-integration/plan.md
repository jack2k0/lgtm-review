# Review integration

Publish the seven local redaction commits together with this integration from 5220a65.
Combine the five pending worktrees on c268125 in an isolated branch. Preserve
their plans and tests. Include the CR regression, reconcile typed API tests,
and keep diagnostics from interrupting HTTP error handling. Debug stacks can
include private text. Keep them private.

For archive publication, the independent nonempty owner directory protects the
final comparison and rename even when the legacy lock moves. Use only on one
host with a common PID namespace. Stop older writers before upgrading. Without a readable Linux process identity, a recycled
PID can delay publication. A crash before publishing a prepared owner directory
can leave a temporary directory. Later archive runs clean known empty artifacts of dead owners.

```gate
allow: ^context/ORCHESTRATION\.md$
allow: ^context/archive/redact-bare-key/
allow: ^packages/core/src/redact\.perf\.test\.ts$
allow: ^(SECURITY|CONTRIBUTING)\.md$
allow: ^context/changes/(review-integration|security-md|release-hygiene|server-error-log|archive-stale-lock|lint-warnings-zero|ts-strict-flags)/
allow: ^(tsconfig\.base\.json|eslint\.config\.mjs)$
allow: ^scripts/(audit/compare|gate-ci|smoke-pack)\.mjs$
allow: ^packages/cli/src/(api(\.(conditional|git|map|play|titles|worktrees))?|archive|cli|export-html|export-yaml|format|gate|llm|log|server|summary)(\.test)?\.ts$
allow: ^packages/core/src/(node/(archive|git)|redact|scope|shell-edits-dir)(\.test)?\.ts$
allow: ^packages/web/src/(App|PlayView|PromptTable|play\.test|prompts\.dom\.test|titles\.test)\.tsx$
deps: no
schema: no
```
