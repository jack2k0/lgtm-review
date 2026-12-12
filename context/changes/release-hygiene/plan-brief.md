# K3 release hygiene plan brief

[Full plan and verified pins](plan.md)

## What and why

CI currently follows four mutable action tags. K3 pins all of their uses to the existing release versions, adds a weekly update cadence, and gives reporters a private route during prerelease development.

## Decisions

| Area | Decision | Reason |
| --- | --- | --- |
| CI actions | Use the four verified upstream commit SHAs | Each CI run resolves to a fixed action revision while keeping the current workflow behavior. |
| Maintenance | Weekly root `npm` and `github-actions` Dependabot entries | GitHub supports pnpm 11 through the `npm` ecosystem and discovers workflow actions from the root. |
| Security reports | GitHub private form when available, otherwise a neutral Issue asking for a private contact | The reporter can request a private path without putting findings or logs into a public issue. |

## Scope

Edit `.github/workflows/ci.yml`, `.github/dependabot.yml`, `SECURITY.md`, and this change’s context. S-49’s release pins are already in the stack. Dependency updates and repository settings follow the owner’s existing review process.

## Verification

Recheck official action refs, compare parsed CI before and after the pin substitutions, validate the two Dependabot entries, and inspect both reporting paths. Run the frozen install, project check, and gates against `main` and the direct K4 base.
