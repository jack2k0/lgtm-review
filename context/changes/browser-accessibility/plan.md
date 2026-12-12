# K8 browser accessibility

## Outcome

The existing end-to-end fixture starts under the default macOS temporary directory, long physical checkout paths fit a narrow viewport, and a keyboard user can follow the real review flow and return with visible focus. Automated accessibility checks cover the actual views, including a populated Git cross-check. Unexpected React render failures show a generic accessible recovery action instead of a blank page.

## Starting point

The implementation base is S-58 `1c1b186866c20a51fee88fa93821cf7967a0fbda`, not main. `packages/web/e2e/walk.spec.ts` constructs its project encoding from an uncanonicalized temporary path, while the CLI uses the physical `--dir`; macOS `/var` versus `/private/var` can therefore prevent discovery. A synthetic browser probe with a canonicalized, long physical checkout path measured document width 445 px at a 390 px viewport. The kickoff's seven-screen browser audit reported zero axe serious/critical violations, visible keyboard focus after a Tab, working Escape navigation, and a visible invalid-JSON API alert; those results do not prove immediate focus restoration or a React error boundary. `App.tsx` currently renders the routed content without a boundary. `GitView.tsx` uses tables and scoped headers for populated directory groups; names must identify the tables in their context.

S-58 preserves Escape on loaded Play and only its loading state; a visible Play error, including 404, stays on its route. Existing prompt Map Escape returns to session, whereas the displayed prompt Map back link returns to Steps. Preserve these established destinations and keyboard guards.

## Phase 1 — Browser fixture, focus and recovery

### Changes required

**Files:** `packages/web/e2e/walk.spec.ts`, `packages/web/package.json`, `pnpm-lock.yaml`, `packages/web/src/{App,main,PlayView,PromptTable,MapView,GitView,SessionList,ErrorBoundary}.tsx`, `packages/web/src/styles.css`, and focused tests `packages/web/src/{ui-nav,play,git,SessionList,ErrorBoundary}.test.tsx`, plus this change's context. Use the smallest subset required. Add no other dependency or CI change.

**Intent — fixture and narrow layout.** Use a canonical physical repo path for fixture data and CLI arguments. Use the existing Node-only `projectDirFor(realpath(repo), projects)` for the test fixture rather than repeating its encoding, including long names. Keep the existing synthetic session, source and security assertions. Use a deliberately long unbroken displayed physical path in the browser fixture that still creates valid temporary directories; clean it up. Ensure both the nonempty list summary and empty-list path can wrap without widening the document at 390 px; retain full path text and preserve deliberate local scrolling for wide tables, maps and diffs.

**Contract.** No document-level horizontal overflow at 390 px on each covered screen; local scroll regions may remain scrollable. Test empty and populated long-path list layouts through actual browser rendering in default and canonical temp roots. Preserve the existing CLI commands and synthetic Git fixture behavior; production Git access remains fixed-argument and read-only.

**Intent — keyboard and focus.** Exercise real links and keyboard navigation through list → session → Steps → session → prompt Map → Play, then return using the established Escape behavior. Restore meaningful visible focus immediately after Escape without requiring another Tab.

**Contract.** On a keyboard-triggered return, focus the logical originating control when it is available: the Play link in its prompt Map; the relevant prompt's Map or Steps control when returning to the session; and the originating session link on return to the list. When an asynchronous route is still loading or an originating control is absent, put focus on a visible, named, focusable destination heading or back control; restore a logical target when available only if doing so will not steal focus the user has since moved. Preserve selected prompt, session and list filters where current routing supports them. Do not steal focus on live polling, unrelated rerenders, token refresh, mouse navigation, beat-only hash changes or browser history traversal. Preserve existing editable-field and modifier-key guards, Escape destinations, Play beat controls and S-58 loading and error behavior. The listed keyboard route includes returning from Steps to session before opening the prompt Map because Steps has no prompt Map link today; do not introduce a new route solely for the test.

**Intent — browser accessibility.** Run axe against the covered populated views and verify keyboard behavior and real table semantics. Add `axe-core` version `4.10.3` as the sole new web devDependency and update the pnpm lockfile. Load the local axe source in the Playwright harness and evaluate it without changing CSP. Keep axe outside the product bundle and avoid network requests during the browser run. Preserve the existing CI browser job, which already builds and runs `test:e2e`.

**Contract.** On the real list, session, Steps, prompt Map, loaded Play, diff and populated Git views, report and fail for any axe `serious` or `critical` violation; do not suppress a rule solely to satisfy the check. Create a synthetic Git change which is not represented in the session so Git view has actual table rows, and assert named, native tables with scoped headers and meaningful row values. Exercise Tab/Shift+Tab and Enter without direct hash manipulation or programmatic focus to traverse the key path; assert the actual focused element is visible with a discernible focus indicator at each return. Assert the page continues to render user log strings as text and that no token appears in links or UI. Do not print real session contents or access real logs.

**Intent — render-error recovery.** Catch an actual descendant React render exception at the app boundary and offer accessible retry.

**Contract.** Render a generic alert and a named keyboard-operable retry control; never expose or log raw thrown error text, stack, session data or token. Configure the actual React root's caught-error reporter to omit raw arguments, since the React 19 default logs the thrown value. Place the boundary around routed content so the authentication owner remains mounted. Retry remounts the failed content while preserving the current route and refreshed token. Repeated throws return to the same usable fallback. Existing API/JSON errors retain their current `Status` alert and are not misrepresented as boundary errors. Ensure recovery stays inside the existing loopback/token security model. A boundary does not promise to catch asynchronous event handlers or network failures.

### Verification

#### Automated verification

- Add deterministic synthetic regression tests that fail on S-58 for the uncanonicalized fixture or long path overflow, missing focus restoration, and missing render boundary. A test must make a synthetic routed React child throw, assert a generic alert, and verify that the canary never appears in DOM, captured console-error arguments, or pageerror. Exercise retry with native Enter in Chromium or test-only emulation of native button activation, preserving the refreshed token and route after recovery and on repeated failure. Add a deterministic delayed return test that moves focus before the destination resolves and confirms the arriving view respects that focus. Preserve all existing expectations, including Play error/404 and keyboard guard tests.
- Build the workspaces and run `pnpm --filter @lgtm/web test:e2e` with the macOS default temp environment and a separately canonicalized temp root. The real browser flow must check focus immediately after Escape and zero axe serious/critical findings on all seven populated views. Assert long path wrapping at 390 px and named Git tables with real rows. Keep Playwright Chromium setup aligned with existing CI.
- Run focused web unit tests for navigation, Play, Git, session list and boundary; run `pnpm install --frozen-lockfile` and `pnpm check`. No existing fixture labels, golden files, schema or unrelated expectations change.
- Run `node scripts/gate.mjs --base main --plan context/changes/browser-accessibility/plan.md --run-check` and `node scripts/gate.mjs --base 1c1b186866c20a51fee88fa93821cf7967a0fbda --plan context/changes/browser-accessibility/plan.md`. Record literal final check lines and the full gate blocks. Explain all main-relative inherited S-58 and new dependency advisories; direct-base comparison isolates K8. Hold the phase for review before any commit.

#### Manual verification

- Two independent High-tier reviewers review the phase and cross-verify every Important finding; resolve the ledger and run the clean merge gate under `REVIEW.md`. Owner reviews the gate before push.

## Out of scope

No server/API/authentication, schema, existing label or golden changes in K8; no new dependencies beyond `axe-core`, CI changes, broad visual redesign, or real session logs. Main-relative gate includes S-58 prerequisites and its already-approved six banner-only goldens; the K8 phase itself must not edit those goldens.

```gate
allow: ^scripts/(smoke-pack|build-demo)\.mjs$
allow: ^packages/core/src/analyze(\.test)?\.ts$
allow: ^packages/core/src/check-patterns(\.test)?\.ts$
allow: ^packages/web/src/(App|main|ui-nav\.test)\.tsx$
allow: ^packages/web/src/token\.ts$
allow: ^packages/cli/src/export-html(\.test)?\.ts$
allow: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
allow: ^context/changes/cleanup-v07/(change\.md|plan\.md|reviews/(audit|findings|impl-review[-a-z0-9]*)\.md)$
allow: ^packages/web/e2e/walk\.spec\.ts$
allow: ^packages/web/package\.json$
allow: ^pnpm-lock\.yaml$
allow: ^packages/web/src/(PlayView|PromptTable|MapView|GitView|SessionList|ErrorBoundary)\.tsx$
allow: ^packages/web/src/(play|git|SessionList|ErrorBoundary)\.test\.tsx$
allow: ^packages/web/src/styles\.css$
allow: ^context/changes/browser-accessibility/
goldens: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
labels: none
deps: yes
schema: no
```

## Progress

### Phase 1 — Browser fixture, focus and recovery

#### Automated

- [x] 1.1 Synthetic regressions reproduce the fixture, long-path, focus and boundary issues on S-58. — 1abee78
- [x] 1.2 Browser keyboard, axe, responsive and recovery tests pass in default and canonical temp environments. — 1abee78
- [x] 1.3 Focused unit tests, full check and both phase gates are recorded. — 1abee78

#### Manual

- [ ] 1.4 Independent High-tier review and clean merge gate are completed.
