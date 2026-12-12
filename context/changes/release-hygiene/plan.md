# K3 release hygiene implementation plan

## Outcome

Pin every existing CI action to its verified upstream commit, configure weekly pnpm and GitHub Actions version updates, and give reporters an accurate route to private disclosure during prerelease development.

## Current state

The direct base is K4 commit `47a5feec4ccdf4dff3d468b806fb9f8cf25afcf1`, stacked on S-49. CI has 16 mutable references across five jobs. The release workflow already pins checkout, pnpm setup, and Node setup. This base has no `.github/dependabot.yml` or root `SECURITY.md`. [CI workflow](../../../.github/workflows/ci.yml) · [Release workflow](../../../.github/workflows/release.yml)

The repository is public, with `main` as its default branch and Issues available. Discussions and private vulnerability reporting were disabled at kickoff. GitHub provides a private report form when the owner enables that feature. A security policy file supplies guidance independently of that setting. [GitHub private reporting guidance](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)

## Phase 1: Pin CI actions and add maintenance guidance

### Changes required

- **`.github/workflows/ci.yml`** — Replace all 16 existing `uses` versions with the verified full hashes below. Put the original major version in an inline comment. Preserve all triggers, concurrency keys, job definitions and step order, permissions, action inputs, matrices, and shell commands. In particular, retain `contents: read`, gate checkout without persisted credentials, and the gate job’s frozen install with scripts disabled. S-49’s release workflow is an inherited change and needs no K3 edit.
- **`.github/dependabot.yml`** — Add version 2 configuration. Add an `npm` entry for `/` and a `github-actions` entry for `/`, each with `schedule.interval: weekly`. The package entry covers the pnpm 11 workspace from the root lockfile. The Actions entry covers workflows in `.github/workflows`. Keep default targeting of the repository’s default branch. Dependabot proposes updates for review. Manifest and lockfile updates still need the existing reviewed plan with `deps: yes` before integration. Keep the existing gate policy and permissions. [Dependabot options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)
- **`SECURITY.md`** — Cover current default-branch code during prerelease development. Direct reporters to the repository’s Security page and **Report a vulnerability** when GitHub offers it. If the private form is unavailable, direct them to open an Issue solely to ask the maintainer for a private contact channel. Use a neutral example such as `Request for a private contact channel`. The public issue title and body must omit the finding, reproduction details, sample inputs, logs, credentials, and personal data. Once a private channel is confirmed, ask for the affected commit or version and a minimal sanitized report. Avoid response-time promises and claims that private reporting has been enabled. Changing repository settings is a separate owner decision. [GitHub private reporting guidance](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)

### Verified action pins

Official upstream Git tags were resolved on 2026-12-11. The annotated pnpm tag was peeled to its commit.

| Action | Major | Full commit |
| --- | --- | --- |
| `actions/checkout` | `v7` | [`3d3c42e5aac5ba805825da76410c181273ba90b1`](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1) |
| `pnpm/action-setup` | `v6` | [`73e46992e05b19abd31f2f3c20e0e7370d762115`](https://github.com/pnpm/action-setup/commit/73e46992e05b19abd31f2f3c20e0e7370d762115) |
| `actions/setup-node` | `v7` | [`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce) |
| `actions/upload-artifact` | `v4` | [`ea165f8d65b6e75b540449e92b4886f43607fa02`](https://github.com/actions/upload-artifact/commit/ea165f8d65b6e75b540449e92b4886f43607fa02) |

### Automated verification

- Recheck the upstream major refs using `git ls-remote --tags`, including the peeled ref for annotated tags. Verify that every CI `uses` reference is one of the recorded 40-character commits. Parse the base and candidate CI YAML and structurally compare them after restoring just the candidate’s four mappings to the original major tags. Require the exact 16 substitutions and equivalent workflow permissions, event conditions, checkout configuration, commands and step order. Parse Dependabot YAML and validate version 2 with exactly the two weekly root entries.
- Check the reporting document against both GitHub UI states without submitting a report or Issue. Confirm that the available Issue path contains only a neutral contact request, the scope covers prerelease `main`, and both repository links target `jack2k0/lgtm-review`.
- Run `pnpm install --frozen-lockfile` and `pnpm check`. Run `node scripts/gate.mjs --base main --plan context/changes/release-hygiene/plan.md --run-check` and `node scripts/gate.mjs --base 47a5feec4ccdf4dff3d468b806fb9f8cf25afcf1 --plan context/changes/release-hygiene/plan.md`. The main-relative comparison can include the inherited S-49 assertion advisory and K4’s parser prerequisite. The direct-base comparison isolates K3.

### Review scope

K3 implementation touches `.github/workflows/ci.yml`, `.github/dependabot.yml`, `SECURITY.md`, and this change’s context. The exact additional allow patterns account for inherited S-49 and K4 files relative to `main`. Repository settings, publication, action major upgrades, and dependency updates fall outside this phase.

```gate
allow: ^\.github/workflows/(ci|release)\.yml$
allow: ^\.github/dependabot\.yml$
allow: ^SECURITY\.md$
allow: ^context/changes/release-hygiene/
allow: ^(REVIEW\.md|eslint\.config\.mjs|turbo\.json)$
allow: ^packages/cli/src/gate\.test\.ts$
allow: ^scripts/(gate(\.test)?|gate-ci)\.mjs$
allow: ^context/changes/gate-integrity/(change|plan|plan-brief(-phase-3)?)\.md$
allow: ^context/changes/gate-integrity/reviews/(findings|impl-review-phase-3|rollout)\.md$
allow: ^context/changes/gate-test-selection/(change|plan|plan-brief)\.md$
allow: ^context/changes/gate-test-selection/reviews/(findings|impl-review-phase-1)\.md$
labels: none
deps: no
schema: no
```

## References

- [S-49 gate integrity](../gate-integrity/plan.md)
- [K4 test selection gate](../gate-test-selection/plan.md)
- [Review process](../../../REVIEW.md)

## Progress

### Phase 1: Pin CI actions and add maintenance guidance

#### Automated

- [x] 1.1 Pin CI actions and verify unchanged workflow behavior
- [x] 1.2 Configure weekly Dependabot updates and document private reporting
- [x] 1.3 Run the frozen install, project check and both phase gates
