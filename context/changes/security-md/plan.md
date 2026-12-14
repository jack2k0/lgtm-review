# Add the SECURITY.md that K3 planned

One phase on `change/security-md` in `../lgtm-review-security-md`. Low · gate only. Planning snapshot c268125.

`context/changes/release-hygiene/plan.md` (K3) lists `SECURITY.md` as a phase-1 change, and its change.md says `impl_reviewed`, but the integration commit `45b8dcd` only brought the action pins and `dependabot.yml`: `git log --all -- SECURITY.md` is empty.

1. Write `SECURITY.md` exactly to the K3 plan's `SECURITY.md` bullet (prerelease `main` scope; Security tab → Report a vulnerability when offered; otherwise an Issue titled like `Request for a private contact channel` with no details; no response-time promises; no claim that private reporting is enabled). Links point to `jack2k0/lgtm-review`.
2. Add a short `CONTRIBUTING.md`: pnpm only, Node >= 22, `pnpm install --frozen-lockfile && pnpm check`, synthetic fixtures only, never real session logs, and a pointer to `AGENTS.md` and `REVIEW.md` instead of repeating them.
3. Add a line under Notes in `context/changes/release-hygiene/change.md` saying SECURITY.md landed in this change.

Do not change repository settings, README or any code.

```gate
allow: ^(SECURITY|CONTRIBUTING)\.md$
allow: ^context/changes/(security-md|release-hygiene)/
deps: no
schema: no
```
