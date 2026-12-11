# K1 cutoff review

Preserve the preregistered weekly asOf and distinguish the actual capturedAt. Reject impossible times. Exclude active families, including late forks, without losing unrelated eligible families. Keep exact-time input compatible. Test with synthetic metadata only. Record independent review before integration.

```gate
allow: ^scripts/k1-sample(\.test)?\.mjs$
allow: ^context/changes/k1-sampling/plan\.md$
allow: ^context/changes/k1-cutoff/(plan|reviews/findings)\.md$
deps: no
schema: no
```
