---
change_id: release-hygiene
title: Pin CI actions and document vulnerability reporting
status: impl_reviewed
created: 2026-12-11
updated: 2026-12-11
archived_at: null
---

## Notes

K3 adds immutable CI action references, weekly Dependabot updates, and vulnerability reporting guidance for the prerelease repository. Repository settings are handled separately by the owner.

2026-12-13: the `SECURITY.md` of phase 1 was not part of the integration commit `45b8dcd`, which brought the action pins and `dependabot.yml` only. It landed with the change `security-md`, together with a short `CONTRIBUTING.md`.
