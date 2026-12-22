# Review findings: redact-short-list

reviewers: opus, agy

Four designs were reviewed. Two rounds on a structural walker, then `d3fd678` and `a6282dc`, were rejected (plan History): the new rules ran inside the old ones and took context away from them. Since `8223b81` every new rule runs on finished text. Both reviewers read `8223b81` and its successor `da571fa`; the last fixes (`325e578`) were made and verified by the orchestrator (Claude Opus) and were not reviewed again. Implementation: Claude Sonnet, small fixes by Claude Opus.

| Severity | Finding | Verdict | Evidence |
|---|---|---|---|
| Important | New rules inside the old ones showed values that main hides (opus) | fixed | `8223b81`; about 3 million fuzz inputs against main, none shown |
| Important | Tests did not notice a removed scan (opus) | fixed | `8223b81`; removing any scan fails at least 72 tests |
| Important | Ordinary words equal to a list value were hidden in flattened text (opus, agy) | fixed | `0d3c277`: spans are carried by position |
| Important | The key check read the wrong string (opus, agy) | fixed | `b694275`, code removed in `0d3c277` |
| Important | Glued items and an item cut at the line end stayed visible in flattened text (agy) | fixed | `0d3c277` |
| Important | Quadratic time on literal line breaks and on list heads in comment lines (agy) | fixed | `0d3c277`, rows in `redact.perf.test.ts` |
| Important | A value starting with a hash opened a comment and kept the list open (agy) | fixed | `0d3c277` |
| Important | Quadratic time on unclosed block comments (opus, agy) | fixed | `325e578`, two perf rows |
| Important | In flattened text a line comment kept a closed list open, ordinary text was hidden (opus) | fixed | `325e578`, three rows |
| Important | Spans are lost in flattened text when the rules also unescape it, shorten a path with a space, or the text around repeats (agy) | deferred | output identical to main on all four inputs, so nothing new is shown; `redact` hides them; needs exact offsets out of the rules, follow-up for the owner. The reverse case hides one extra word |
| Important | After an unclosed list, a list head inside a block comment over several lines can be missed (agy) | deferred | output identical to main; `redactThenFlat` hides it; same follow-up |
| Nit | Subscripts of a plain identifier were hidden (agy) | fixed | `0d3c277` |
| Nit | Wrong example in a comment (agy) | fixed | `0d3c277` |
| Nit | The line separator in a list had no test (opus) | fixed | `b694275`, checked by mutation |
| Nit | An unclosed list in flattened text reaches to the end of the text (opus) | deferred | hides too much, never too little |
| Nit | The curl rule splits a marker (implementer) | deferred | the same on main, no value shown |

The deferred rows are tracked in `context/changes/redact-short-list/change.md`, section "Follow-ups".
