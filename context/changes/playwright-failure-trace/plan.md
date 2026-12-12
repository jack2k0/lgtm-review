# Chromium failure traces

One High CI phase on change/playwright-failure-trace, based on 53a6f86.

1. Drive an intentional synthetic failure with the repository config and verify a single attempt yields a readable trace. Run the regression before and after the config change.
2. Keep zero retries and enable retain-on-failure. Limit the CI artifact to trace archives from the synthetic walk after a failed browser step.
3. Build and run the unchanged Chromium walk. Inspect focus evidence for any failure. Record local and hosted evidence separately. Run the full phase gate before commit.

```gate
allow: ^context/changes/playwright-failure-trace/
allow: ^packages/web/playwright\.config\.ts$
allow: ^\.github/workflows/ci\.yml$
deps: no
schema: no
```
