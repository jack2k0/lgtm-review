reviewers: review_cleanup_pack, review_cleanup_second

Review through Phase 5. The reviewers were review_cleanup_pack (gpt-6-luna) and review_cleanup_second (gpt-6.2-astra). Both found no issues in Phases 1 and 3. Review of the Phase 3 group boundaries included the 12 focused checks.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Important | packages/core/src/analyze.ts:984 | Phase 2 treated quiet exit 1 from an awk or sed filter as a no-match result and suppressed the failed action badge. | review_cleanup_second | Both reviewers verified the final 13 focused cases, including wrapped absolute grep. | fixed (2e8b5b9) | The terminal filter must belong to the grep family. Quiet awk and sed exits keep the badge. | — |
| 2 | Important | packages/core/src/check-patterns.ts:125 | Phase 4's prefix match treated a passing Vitest title beginning with a count as a failure summary. | review_cleanup_second | review_cleanup_second verified the full-line pattern and the comma and pipe regressions. review_cleanup_pack verified standalone summaries, adjacent failure lines, and tail controls in 35 focused checks. | fixed (8472747) | The summary pattern matches the entire line. Synthetic titles beginning with a count, including titles with comma and pipe separators, stay passing. | — |
| 3 | Important | packages/web/src/App.tsx:161 | Phase 5 could miss a token fragment when its hashchange event ran between bootstrap and App subscribing. | review_cleanup_second | review_cleanup_second verified the subscription order, deferred initial request, and the missed-event test. review_cleanup_pack inspected the shared token lifecycle. Its test rerun was blocked by EPERM. The worker's final focused suite passed 31 tests. | fixed (dbf9545) | App reconciles the current hash immediately after subscribing. The regression observes one authorized request, after the fragment has been removed. | — |

The Phase 2 concern about absolute grep paths was withdrawn after the wrapped absolute grep test passed.

On 2026-12-11, Terra and s57_review independently reviewed Phases 6 and 7 and found no Important issues. They verified six banner-only changes and the pending, error and loaded Play routes.
