# S-59 development dependency audit and CI plan

The 10 December audit reported six advisories on `cross-spawn` and `minimatch` in the ESLint toolchain. The existing CI workflow runs the high-severity audit on Linux Node 22 and 24 and `pnpm check` on both Linux versions and macOS Node 22. The registry has patched releases within majors 7 and 11 respectively. GitHub withdrew the `picomatch` advisory on 18 November 2026. A full registry audit with both ignores removed returned zero findings.

## Phase 1 — Resolve the advisories and verify the existing CI audit command

- In `pnpm-workspace.yaml`, override `cross-spawn` within major 7 from 7.1.1 and tighten the existing `minimatch` override within major 11 from 11.0.8. Regenerate `pnpm-lock.yaml` with the repository's pinned pnpm.
- Remove both pnpm configuration entries for the withdrawn `picomatch` advisory. The repository maintainer (@jack2k0) owns the former exception. It was reviewed and closed on 10 December 2026. `pnpm why -r --prod picomatch` reports no production dependency path. [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
- Verify the original audit findings and paths, frozen installation, the resolved development-only paths, full and production audits, the exact CI audit command and `pnpm check`.
- Track two consecutive green hosted CI runs on Linux Node 22/24 and macOS Node 22 once the candidate is sent to GitHub by the repository owner.

The `main` gate includes three inherited quality-roadmap files from `1bd3f22`. Also run the same gate against `1bd3f22` to isolate the S-59 diff.

```gate
allow: ^pnpm-(workspace\.yaml|lock\.yaml)$
allow: ^context/changes/dev-audit-ci/
allow: ^context/foundation/(health-check|roadmap)\.md$
allow: ^docs/plan-jakosci-2026-12-10\.md$
deps: yes
schema: no
```

## Progress

### Phase 1 — Resolve advisories and verify locally

#### Automated

- [x] 1.1 Confirm baseline dependency paths and advisories
- [x] 1.2 Resolve the development advisories and record the exception owner and review date
- [x] 1.3 Run frozen install, both audits and the CI audit command
- [x] 1.4 Run pnpm check and the phase gates

#### Manual

- [ ] 1.5 Record two consecutive hosted CI runs on Linux Node 22/24 and macOS Node 22
