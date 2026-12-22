# Review findings: first-run-errors

reviewers: opus, agy

Round 1 on `e2ea019`, two parallel reviewers, no Important findings. Implementation: Grok 4.6; fixes: Claude Opus.

| Severity | Finding | Verdict | Evidence |
|---|---|---|---|
| Nit | Discovery warnings were printed before modes that read the directory again (opus, agy) | fixed | `982b06a`; the new `--export` test fails on the old build |
| Nit | The empty-stderr test for `--json` allowed other text (opus, agy) | fixed | `982b06a`, exact comparison |
| Nit | The cache-warning test could not fail (agy) | fixed | the cache directory now lies in the projects directory, which would warn |
