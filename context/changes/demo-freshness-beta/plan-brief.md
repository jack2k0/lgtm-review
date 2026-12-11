# K9 demo freshness plan brief

[Full plan](plan.md)

The tracked synthetic demo still shows the old 19-replacement banner. S-58 renders the same body and date with zero visible redaction markers. K9 adds a read-only check so that drift fails `pnpm check`.

| Area | Decision | Reason |
| --- | --- | --- |
| Demo date | Preserve the fixed session epoch of March 2, 2026 | Local time and inherited environment cannot change a fresh build. |
| Check mode | Render and screen a temporary file before comparing bytes | A stale or unsafe render leaves the tracked demo untouched. |
| Scratch Git repo | Clear caller Git overrides and use a clean config and template | A required check may run from a Git hook with another repository’s environment. |
| Project check | Run the real demo comparison after compilation | It uses the same built CLI as explicit regeneration. |
| Quickstart | Use pinned pnpm on Node ≥22 and describe Corepack as optional | The documented commands work on the verification host without Corepack. |
| Lessons | Record canonical synthetic paths and distinct CI push ranges | S-58 and S-49 independently demonstrated these failure shapes. |

K9 updates the builder and its regression, the tracked demo, the root check script, the README, and the two lesson entries after confirmation. The manifest allowance is for the check script only. The current beta base contains S-58, so both gates cover the K9 files.

Verify the stale check exits 1 with the artifact’s checksum and mtime intact, the refreshed check is reproducible, and the README’s checkout commands and local candidate pack smoke work. Run the full project check and both phase gates.
