# K1 prospective draw on 2321760

Review ledger in context/changes/k1-sampling/reviews/findings.md per REVIEW.md. Implementation limited to scripts/k1-sample.mjs, scripts/k1-sample.test.mjs and context/changes/k1-sampling/plan.md. No dependencies or product changes.

Run node scripts/k1-sample.mjs < local.json at each weekly cutoff. Supply a contemporaneous complete metadata snapshot with asOf (UTC epoch milliseconds) and sessions. Each session has project, family (stable root shared by forks), id, started, written (epoch ms), tuned (boolean), tools (names), prompts (all human prompt UUIDs in original order including inactive and CLI omissions). Include historical relatives. Local preparer must resolve family links and verify original UUIDs before use. No transcript or predictions. Never backdate a snapshot. Preserve each snapshot locally. Missed snapshots require review.

Draw whole families by seeded SHA-256 rank separately within A and C, stop A at 750 or exhaustion. Proposed census C unless cTarget specified before freeze. A shared UUID across unrelated families invalidates the frame. Only aggregate counts go to stdout. Local API retains ordered family keys and frame digest for audit. No automatic freeze. Stop at first sufficient cutoff or fourth inconclusive. Run node --test scripts/k1-sample.test.mjs.

First window opens 2026-12-11T22:33:49Z inclusive. Cutoffs at 22:33:49Z on Dec 18, Dec 25, Jan 1 and Jan 8. Require all members idle at least 30 minutes. Exclude tuned families. Agent/Task anywhere places the whole family in C. Seed 589395467. Keep the original UUID occurrence for annotation, never a later fork copy. Use frame prompt shares for B.

```gate
allow: ^scripts/k1-sample(\.test)?\.mjs$
allow: ^context/changes/k1-sampling/(plan|reviews/findings)\.md$
deps: no
schema: no
```

Supply copied (array of inherited prompt UUIDs) on forks. Omission means no copies. Each selected UUID must have a non-copy source. The local originals pairs map UUID to source session.

## Capture and audit
asOf is the scheduled cutoff. Record the actual snapshot time as capturedAt in epoch milliseconds, omitting it only for a simultaneous capture. Capture immediately at cutoff. Review missed runs before use. A write or new fork between cutoff and capture excludes the entire affected family. Timestamps beyond capture invalidate the snapshot. Long-running families are underrepresented. B describes eligible families only.

Before annotation the local preparer must retain the snapshot, draw(snapshot).digest and draw(snapshot).selected locally with access limited to the adjudication team. Only aggregate counts may leave the machine. Verify the complete fork ancestry and mark every inherited UUID in copied before selection.
