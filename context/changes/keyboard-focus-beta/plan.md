# Keep one Steps return link during navigation

One phase on 6357e1aa42735f6abb478e3ab031a4a7e3b5dcee. Scope is the return from a diff to Steps and the associated browser regression. Keep other routes, loading and error messages, Escape handling, token logic and the render boundary unchanged.

1. Append a Playwright regression to packages/web/e2e/walk.spec.ts. Hold the Steps response with an explicit request barrier after returning by Escape. Check a single visible keyboard-focused return link during loading and after success, the same DOM node throughout and no focus loss. Reuse checkFocus. Maintain all original expectations, scenarios, timeouts and retry policy. Demonstrate red on the unchanged application and capture only sanitised evidence.
2. Keep the link mounted at StepsRoute across loading, error and success. Share markup if useful. Preserve standalone StepsView default back-link behaviour and existing route semantics, avoid duplicate links or focus jumps and respect focus moved by the user. No timers, polling hacks, CSS workarounds, CI changes or dependency changes.
3. pnpm install --frozen-lockfile, pnpm build, targeted browser regression, full Chromium walkthrough, existing controls and Steps tests. Run several independent iterations of the original keyboard scenario and the new regression with zero retries. Check error and user-moved focus cases. Record results. Before every commit run node scripts/gate.mjs --base main --plan context/changes/keyboard-focus-beta/plan.md --run-check after slot allocation. Stage explicit scoped files only. Orchestrator repeats the gate, arranges review per tier, records verdicts and runs --merge for readiness.

```gate
allow: ^packages/web/src/(App|StepsView)\.tsx$
allow: ^packages/web/e2e/walk\.spec\.ts$
allow: ^context/changes/keyboard-focus-beta/(change|plan|reviews/findings)\.md$
labels: none
deps: no
schema: no
```
