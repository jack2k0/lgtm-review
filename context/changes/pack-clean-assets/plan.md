# Build current web assets before packing

One High phase against b76f739fb25beb73af7cf7ba5d13557be90b1ea6. Keep the existing clean actions in Vite and tsup and use the existing build dependencies. Scope limited to turbo.json, one repeatable synthetic verification script in this change directory and this dossier.

1. pnpm install --frozen-lockfile. In this disposable phase checkout use an isolated Turbo cache outside tracked code. The regression script must take a baseline clean build and pack, plant unique harmless extra JS markers under each generated assets directory, then run ordinary pnpm build and inspect the resulting tarball and both output directories. Cover CLI hit and web hit with CLI rebuild (in the control, use an isolated cache for the second path or an explicit forced filtered CLI build). Require both markers absent and entry names and bytes identical to the clean tarball. No changes to tracked inputs during the test, no deletion of pre-existing caches or arbitrary paths. Require failure on the base, record both paths, and green after the fix. Keep script opt-in in this plan directory.
2. Prevent cache restores from bypassing the required clean builds only for @lgtm/web#build and lgtm-review#build. Keep the core build, other tasks, manifests, product, lockfile, all existing tests, CI and release workflow untouched. Verify the effective dependency graph still builds core, then web and then CLI. Report additional cost of the builds from the same probe and document that direct pack without building is outside this fix.
3. Prove a normal rebuilt tarball has the same 7 entries and SHA-256 as the clean baseline and that core caching still works. Run git diff --check and node scripts/gate.mjs --base main --plan context/changes/pack-clean-assets/plan.md --run-check before each commit. Scope stage only. Orchestrator repeats verification and runs parallel independent High reviews, cross-checks, findings ledger and the final readiness gate. No publication or changes to services.

```gate
allow: ^turbo\.json$
allow: ^context/changes/pack-clean-assets/((change|plan|reviews/findings)\.md|verify\.mjs)$
labels: none
deps: no
schema: no
```
