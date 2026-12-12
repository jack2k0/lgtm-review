# K9 demo freshness implementation plan

## Outcome

Make the local and CI project check fail if the tracked synthetic demo differs from a fresh render. Keep demo updates explicit and make the checkout quickstart usable with the repository’s pinned pnpm on supported Node versions. Capture the two recurring rules identified by the K9 rubric in `docs/review-2026-11-09.md:312`.

## Current state

The direct base is S-58 commit `1c1b186866c20a51fee88fa93821cf7967a0fbda`. `scripts/build-demo.mjs` uses the real built CLI with a synthetic projects directory and passes a fixed `SOURCE_DATE_EPOCH` derived from the session start. It currently exports directly to `docs/demo/index.html` before checking privacy. `pnpm check` already builds the CLI and runs the local tarball smoke before its sequential performance suite. [Demo generator](../../../scripts/build-demo.mjs) · [Project scripts](../../../package.json)

The tracked demo and the verified S-58 regeneration in a temporary path with a space and underscore both have the export date `2026-03-02`. Their bytes differ only in the banner, which now reports zero visible redaction markers where the old banner reported 19 replacements. This is the expected initial stale result. The README currently requires a `corepack pnpm` prefix. The verification host has Node 26 and pinned pnpm 11.2.2 without Corepack. [S-58 implementation review](../cleanup-v07/reviews/impl-review-phase-6-7.md) · [README](../../../README.md)

## Phase 1: Enforce demo freshness and verify the quickstart

### Changes required

- **`scripts/build-demo.mjs`** — Support `--check` alongside the existing explicit regeneration command `pnpm demo`. Use one render path for both modes. Resolve the temporary root to its physical path, create the synthetic repository and projects directory there, retain the shared `projectDirFor` encoder, and keep the real CLI and explicit synthetic `--projects-dir`. Render into a temporary HTML file and run the existing privacy validation before comparing or publishing anything. Include the actual temporary root when screening private paths. Diagnostics can name the violation category while keeping matched private values out of the output. Preserve the fixed March 2, 2026 epoch and pass it explicitly in the exporter environment in both modes. Keep the existing opt-in scratch retention behavior.
- In check mode, compare the rendered and checked-in files as bytes. Report success only when they match. Report a stale or missing tracked file with exit 1 and the regeneration command. A stale, missing, failed, or private render must leave the checked-in output alone. Check mode never creates the destination or invokes an export directly into it. In regeneration mode, publish the validated bytes to the tracked demo location only after the render succeeds. Protect the current complete artifact if publication fails partway.
- **`scripts/build-demo.test.mjs`** — Add a synthetic integration regression for stale and matching output, privacy rejection and check-mode non-mutation. Use a disposable fixture tree and local synthetic exporter where appropriate so the regression can run before compilation. Keep the standalone freshness command pointed at the real built CLI. Verify the stale regression fails on the previous generator in the fixture, which ignored `--check` and overwrote the output.
- **`docs/demo/index.html`** — Deliberately regenerate the single tracked demo artifact using the completed script and the S-58 exporter. Review the byte diff and require the expected banner-only change. The six S-58 golden HTML changes are inherited evidence and outside the K9 update.
- **`package.json`** — Update only the root `check` script. Add the synthetic regression to the existing Node script test group. Run `node scripts/build-demo.mjs --check` after `turbo run typecheck test build smoke` and before the sequential perf suite. Preserve the build, smoke, and test commands and ordering. The gate requires `deps: yes` for any manifest edit, including scripts. Verify that the rest of `package.json` and the lockfile are byte-identical to their prior content. Record the dependencies advisory for the owner-reviewed merge without introducing a package dependency or an audit exception.
- **`README.md`** — Use `pnpm install --frozen-lockfile` and `pnpm check` with Node ≥22 and the pnpm version pinned in `package.json`. Present Corepack as an optional way to invoke the same pinned pnpm when installed. Keep the prerelease installation status, add a short local path to open `docs/demo/index.html`, and explain `pnpm demo` regenerates the artifact while `pnpm check` checks it.
- **`context/foundation/lessons.md`** — Use `10x-lesson` at implementation and capture exactly the two verified rules below in its canonical format. Confirm the final wording under that skill. The lessons record the established fixes and do not alter core discovery or GitHub Actions behavior in this phase.

### Lesson evidence and proposed rules

| Context | Observed failure | Rule to capture |
| --- | --- | --- |
| Synthetic session fixtures in smoke, demo and browser verification | An underscored path encoded differently in a fixture and the CLI. A logical temp path can also differ from the physical path passed to discovery. | Canonicalize the synthetic working directory before constructing its session directory. Use the same physical path and the shared `projectDirFor` encoder for fixture writes and CLI reads. |
| CI jobs that verify each push’s before-to-after range | S-49 found that grouping per branch could cancel an unchecked event range. GitHub’s default can also replace a pending group member when running jobs are allowed to finish. | Give each required push range a distinct concurrency identity so a newer push cannot replace that check. |

[S-58 path evidence](../cleanup-v07/plan.md) · [GitHub concurrency behavior](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). The S-49 correction is available at `8597067` in `.github/workflows/ci.yml`.

### Automated verification

- Reproduce the stale baseline in disposable paths. Run the new `--check` against the old tracked demo before regeneration and confirm exit 1 with unchanged SHA-256 and file mtime. Confirm missing, synthetic privacy violation and matching artifact cases. Protect the matching artifact from a rewrite too. Confirm regeneration after validation is the only mode that changes the tracked bytes.
- Use the real built CLI to regenerate and check in a path containing both a space and an underscore, including a logical alias to a physical temp path. Run matching checks under different `TZ` and inherited `SOURCE_DATE_EPOCH` values and compare bytes. Require the fixed export date and the expected marker banner. Verify the production build distinguishes “build first” from “demo stale” diagnostics.
- Run the documented checkout path using pinned pnpm without Corepack. Use the built CLI’s `--version` to confirm it starts without touching real sessions. Exercise the existing local candidate tarball/packed CLI smoke with synthetic sessions. Use the locally produced tarball for this check.
- Run `pnpm install --frozen-lockfile`, `node --test scripts/build-demo.test.mjs` and `pnpm check`. Run `node scripts/gate.mjs --base main --plan context/changes/demo-freshness/plan.md --run-check` and `node scripts/gate.mjs --base 1c1b186866c20a51fee88fa93821cf7967a0fbda --plan context/changes/demo-freshness/plan.md`. Verify the isolated diff contains only K9 files. The main-relative gate includes S-58’s six already-approved golden banners. Record exact advisory details for the scripts-only manifest edit and explain each applicable exit 2 item before integration.

### Scope

K9 owns the demo builder and its regression, the tracked demo HTML, the root check script, the checkout README, the two lesson entries and this change’s context. The exact additional allow patterns account for inherited S-58 files. The export renderer, Story schema, package resolutions, workflow configuration, labels and existing test expectations remain outside this phase.

```gate
allow: ^scripts/build-demo(\.test)?\.mjs$
allow: ^docs/demo/index\.html$
allow: ^(README\.md|package\.json)$
allow: ^context/foundation/lessons\.md$
allow: ^context/changes/demo-freshness/
allow: ^scripts/smoke-pack\.mjs$
allow: ^packages/core/src/(analyze|check-patterns)(\.test)?\.ts$
allow: ^packages/web/src/(App|main|ui-nav\.test)\.tsx$
allow: ^packages/web/src/token\.ts$
allow: ^packages/cli/src/export-html(\.test)?\.ts$
allow: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
allow: ^context/changes/cleanup-v07/(change|plan)\.md$
allow: ^context/changes/cleanup-v07/reviews/(audit|findings|impl-review-phase-6-7)\.md$
goldens: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
labels: none
deps: yes
schema: no
```

## References

- [S-58 cleanup plan](../cleanup-v07/plan.md)
- [S-58 phases 6 and 7 review](../cleanup-v07/reviews/impl-review-phase-6-7.md)
- [Review process](../../../REVIEW.md)

## Progress

### Phase 1: Enforce demo freshness and verify the quickstart

#### Automated

- [ ] 1.1 Add the read-only freshness check and regression
- [ ] 1.2 Refresh the demo, wire the project check and verify the quickstart
- [ ] 1.3 Run the frozen install, project check and both phase gates

#### Manual

- [ ] 1.4 Confirm and capture the two recurring lessons
