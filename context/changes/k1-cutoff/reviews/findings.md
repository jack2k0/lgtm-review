reviewers: claude-opus-5-5, grok-4.7

Review of the merged K1 sampler and follow-up. Opus approved the capture fix on re-review. Reviewers read the three source documents only. Local verification ran the tests.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
|---|---|---|---|---|---|---|---|---|
| 1 | Important | scripts/k1-sample.mjs:26 | Late writes invalidate unrelated families | claude-opus-5-5 | reproduced | fixed (12eb85c) | Late writes regression failed before capture separation and passes now | plan review |
| 2 | Nit | scripts/k1-sample.mjs:20 | Missing copy markers or ancestry may misattribute a UUID | claude-opus-5-5 | metadata contract | deferred | K1 frame preparation must verify ancestry and mark every inherited UUID before freeze as specified in the sampling plan | plan review |
| 3 | Nit | scripts/k1-sample.mjs:38 | Repeated non-copy UUID | claude-opus-5-5 | fork test | rejected | Existing fork fixture requires deduplication. Retain earliest source per protocol | — |
| 4 | Nit | context/changes/k1-sampling/plan.md:5 | Audit custody unspecified | claude-opus-5-5 | plan | fixed (12eb85c) | Capture and audit section assigns local custody | plan review |
| 5 | Nit | context/changes/k1-sampling/plan.md:3 | Missing ledger | claude-opus-5-5 | git show c132276 | rejected | Ledger already committed and outside reviewer input | — |
| 6 | Nit | context/changes/k1-sampling/plan.md:7 | Long-lived families excluded | claude-opus-5-5 | plan | fixed (12eb85c) | Documented B scope | plan review |
| 7 | Nit | scripts/k1-sample.mjs:71 | Capture lag outside digest and no automated deadline | claude-opus-5-5 | plan | rejected | Frame digest describes the eligible population. Actual capture time is retained with the snapshot and missed runs require review | — |
