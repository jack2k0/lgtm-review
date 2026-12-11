# Prepare a reproducible first-use pilot

One phase on `change/beta-first-use` in `../lgtm-review-beta-first-use`. Use the [shared verification and review steps](../../../REVIEW.md). Record the actual base SHA. Actual base: `012d1d69ead27939b1a67a2c870b51f75719503d` (planning snapshot `012d1d6`).

Low · gpt-6-luna medium. Deliver docs/beta-first-use.md with a facilitator script and aggregate results template. Reuse the verified K9 demo and K7 local tarball. Wait for those inputs before timing. No publication, outreach, analytics, real logs or new CLI flag in this phase.

1. Dry-run from a clean temporary directory with isolated synthetic projects and archive paths. Document exact pnpm installation and launch commands, supported Node version, candidate SHA and tarball digest. Check the no-session message and route to the synthetic example. For a static HTML demo label the task accordingly. Do not score static viewing as a successful CLI launch.
2. Preselect a synthetic unchecked code edit and record the correct file and evidence in a facilitator-only answer section. If the demo lacks such an edit, select an existing synthetic fixture and document how to open it. Never change fixture labels.
3. For 5–10 consenting first-time users, measure from start of install to visible useful session (<60 s), then from revealing the task to identifying the correct unchecked file and reason (<30 s). Keep installation and warm launch separate. Count help, wrong answers and abandonment as misses. Report attempted, unassisted successes, median successful time and failure categories per task. Store aggregates only.
4. Verify the commands and answer once locally. Leave participant results pending until collected by the owner. Prioritise a separate offline demo plan if two or more users cannot reach an example unassisted. This is a proposed pilot decision rule.

```gate
allow: ^docs/beta-first-use\.md$
allow: ^context/changes/beta-first-use/
deps: no
schema: no
```
