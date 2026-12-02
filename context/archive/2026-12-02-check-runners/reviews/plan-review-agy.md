Verdict: **APPROVE WITH CHANGES**

1. **[High] `sh|bash -c` unwrapping bypasses masking/splitting.** `stripPrefixes` runs after `splitSegments`, so `docker exec web sh -c "pytest || true"` or `"pytest | tail"` matches `/^pytest\s/` as reliable, hiding exit masking (`"cd /app && pytest"` fails). *Fix:* Reject `-c` payloads with unquoted shell operators (`&&`, `||`, `;`, `|`, `\n`) or re-run splitting and masking on the unwrapped string; require quotes, no nesting.

2. **[High] `playwright`/`cypress` in `PM_CHECK_BINS` causes false positives.** Research §5 adds both to `PM_CHECK_BINS`, matching `pnpm|yarn|bun <bin>` without subcommands (`pnpm playwright install`, `yarn cypress open`). *Fix:* Only add `mocha` to `PM_CHECK_BINS`, or enforce `test`/`run` subcommands in `matchPackageManager`/`family`/`scope`.

3. **[High] `yarn workspace` scope risks breaking `check-patterns.test.ts:625`.** Unwrapping `yarn workspace <w>` in `pmBinary`/`pmRoots` resolves workspace-relative paths against repo root and may flip `yarn workspace web test` from `null` to `["."]`. *Fix:* Keep `placeCheckScope` returning `null` for `yarn workspace` (including binary args); share the skip helper only across `classify`, `family`, and `findPackageManagerScript`.

4. **[Medium] Omitted exclusions & wrapper guards.** Plan omits research §2 exclusions: `swift test` (`--list-tests`, `-l`, `list`, `--build-tests`), `playwright` (`-u`/`--update-snapshots`, `codegen`, `show-trace`), `tox` (`--notest`, `--showconfig`, `-a`, `devenv|exec|depends|quickstart|list`), `nox` (`--list-sessions`, `--json`), `mocha` (`-w`, `--list-*`), `ctest` (`--show-only*`, `--help*`), `bazel test --nobuild`, `phpunit` (`--generate-configuration`, `--migrate-configuration`, `--check-version`), `rspec -v`, `docker compose run --entrypoint`, plus wrapper `--help`/`--version` and clustered value flags (`-itu root`). *Fix:* Add all to plan and tests.

5. **[Medium] Container scope loses wrapper flags & misapplies host `cd`.** `stripPrefixes` returns only a string, discarding `-w`/`--workdir`/`--project-directory`/`-f`; `cd sub && docker exec …` prepends host `sub/`. *Fix:* Return wrapper metadata from `walkPrefixes`; yield `null` on workdir/file overrides and skip host `cd` for container runs.

6. **[Medium] Loose/incomplete failure signals.** Unanchored `FAIL code`, `evaluation failed`, `Session … failed`, `Tests: … Failures:` risk matching prose or `Failures: 0`; `ERRORS!` and Swift 6 `Test run with … failed` are omitted. *Fix:* Anchor patterns, require `[1-9]\d*`, add omitted variants, and test passing outputs return `null`.

7. **[Low] `--key` label leak, FR-002 caveat, tests.** `SECRET_VALUE_OPTS` only affects `parseArgs`, not `labelOf`—verify/test `--key` redaction in labels. Include the container-mount caveat with FR-002 in `prd.md`/`README.md`, and verify no existing `cases` row expects `false` for added runners/wrappers.
