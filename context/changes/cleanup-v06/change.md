---
change_id: cleanup-v06
title: Move osUsernames out of export.ts and share the whitespace collapse
status: impl_reviewed
created: 2026-12-23
updated: 2026-12-23
archived_at: null
---

## Notes

Rest of roadmap S-51. The shared session loop and `isInside` landed earlier. The exit-code part is the separate change `exit-code-range`, because `parse.ts` needs a real-log audit that waits for the K1 freeze. Removing the unused `Story` export waits for the owner: a protected test covers it.
