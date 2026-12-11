import { describe, expect, test } from "vitest";
import { classifyShellMutation } from "./shell-edits.js";
import { checkFamilies, checkScope, classifyCommand, findMaskedFailure, isFilteredCheck, isNegated, parseHeredocStarts, placeCheckScope, resultExitNotOwned, resultUnobserved, stripHeredocs, treeOps, unobservedSegments, type RepoScripts } from "./check-patterns.js";

const repo: RepoScripts = { packageScripts: ["verify"], makeTargets: ["ci"], scriptFiles: ["tools/run-all.sh"] };

// [command, isCheck, unreliable?]
const cases: [string, boolean, boolean?][] = [
  // JS
  ["pnpm test", true, false],
  ["pnpm run test", true],
  ["npm test", true],
  ["npm t", true],
  ["npm run lint", true],
  ["yarn typecheck", true],
  ["bun test", true],
  ["bun run build", true],
  ["pnpm -r test", true],
  ["pnpm --filter @lgtm/core test", true],
  ["pnpm -C packages/core run typecheck", true],
  ["pnpm test:unit", true],
  ["pnpm exec vitest run", true],
  ["corepack pnpm check", true],
  ["corepack pnpm exec vitest run", true],
  ["corepack yarn test", true],
  ["corepack enable", false],
  ["node scripts/gate.mjs", false],
  ["node scripts/gate.mjs --base main", false],
  ["python3 scripts/check_status.py", false],
  ["pnpm verify", true],
  ["npx tsc --noEmit", true],
  ["npx -y eslint .", true],
  ["./node_modules/.bin/vitest run", true],
  ["vitest run src/a.test.ts", true],
  ["jest --ci", true],
  ["biome check .", true],
  ["node --test dist/", true],
  // Python
  ["pytest -q tests/", true],
  ["python -m pytest", true],
  ["python3 -m mypy src", true],
  ["uv run pytest -x", true],
  ["uv run --with foo pytest", true],
  [".venv/bin/pytest", true],
  ["ruff check .", true],
  ["ruff format --check .", true],
  ["mypy src", true],
  ["flake8", true],
  ["pytest -v", true],
  ["pytest -v tests/", true],
  ["python -m ruff check .", true],
  ["python3 -m ruff format --check .", true],
  ["python -m ruff check --fix .", false],
  ["python -m flake8 src", true],
  ["python -m pylint pkg", true],
  ["python -m black --check .", true],
  ["python -m black .", false],
  // not checks: listing / collecting / version
  ["pytest --collect-only", false],
  ["pytest --co -q", false],
  ["python -m pytest --collect-only", false],
  ["jest --listTests", false],
  ["vitest list", false],
  ["vitest list --json", false],
  ["cargo test --no-run", false],
  ["cargo +nightly test --no-run", false],
  ["dotnet test --list-tests", false],
  ["tsc -v", false],
  ["vitest -v", false],
  ["tsc --version", false],
  ["cargo test", true],
  ["vitest run", true],
  // package managers running check binaries directly
  ["pnpm vitest", true],
  ["pnpm vitest run src/a.test.ts", true],
  ["pnpm vitest --watch", true],
  ["vitest --watch", true],
  ["pnpm jest --ci", true],
  ["pnpm eslint .", true],
  ["pnpm tsc --noEmit", true],
  ["pnpm -C packages/core vitest run", true],
  ["pnpm --filter web vitest", true],
  ["yarn vitest run", true],
  ["yarn eslint src", true],
  ["bun vitest", true],
  ["bun tsc --noEmit", true],
  ["pnpm pytest", true],
  ["pnpm mypy src", true],
  ["pnpm ruff check .", true],
  ["pnpm ruff check --fix .", false],
  ["npm exec vitest run", true],
  ["npm exec -- vitest run", true],
  ["pnpm vitest list", false],
  ["pnpm tsc -v", false],
  ["pnpm jest --listTests", false],
  ["pnpm vitest --help", false],
  ["pnpm prettier --write .", false],
  ["pnpm cowsay hi", false],
  // deno / just
  ["deno test", true],
  ["deno test -A src/", true],
  ["deno lint", true],
  ["deno check main.ts", true],
  ["deno lint --fix", false],
  ["deno run main.ts", false],
  ["just test", true],
  ["just check", true],
  ["just lint", true],
  ["just -d sub test", true],
  ["just test foo", true],
  ["just build", false],
  ["just --list", false],
  ["just deploy test", false],
  // Go / Rust / JVM / make
  ["go test ./...", true],
  ["go vet ./...", true],
  ["cargo clippy --all-targets", true],
  ["cargo +nightly test", true],
  ["./mvnw -q verify", true],
  ["mvn test", true],
  ["./gradlew build", true],
  ["make test", true],
  ["make -C sub -j4 lint", true],
  ["make ci", true],
  // repo scripts
  ["./scripts/check.sh", true],
  ["bash scripts/test-all.sh --fast", true],
  ["tools/run-all.sh", true],
  // prefixes and chains
  ["cd /home/user/project && pnpm test", true, false],
  ["CI=1 NODE_ENV=test pnpm test", true],
  ["time pytest", true],
  ["timeout 120 pytest", true],
  ["timeout -k 5 120s pnpm test", true],
  ["sudo -n make check", true],
  // wrappers (status-accuracy-3)
  ["flock /tmp/x.lock pnpm test", true],
  ["flock -n /tmp/x.lock ./scripts/check.sh", true],
  ["flock -nx lock pytest", true],
  ["flock -w10 lock pnpm test", true],
  ["flock -w 600 lock bash scripts/verify-all.sh", true],
  ["flock --wait=10 lock pnpm test", true],
  ["flock -E 1 lock pnpm test", true],
  ["flock --conflict-exit-code 1 lock pnpm test", true],
  ["flock /tmp/x.lock -c 'pnpm test'", true],
  ["flock /tmp/x.lock -c \"scripts/check.sh\"", true],
  ["flock 9 pnpm test", true],
  ["flock /tmp/l ls", false],
  ["flock /tmp/l -c 'ls'", false],
  ["ionice -c3 pnpm test", true],
  ["ionice -c 3 -n 7 pytest", true],
  ["ionice -t scripts/check.sh", true],
  ["ionice -c3 nice pnpm test", true],
  ["ionice -c3 ls", false],
  ["setsid pnpm test", true],
  ["setsid -f scripts/check.sh", true],
  ["setsid -w ls", false],
  ["stdbuf -oL pnpm test", true],
  ["stdbuf -o L -eL scripts/check.sh", true],
  ["stdbuf -i0 -o0 -e0 pytest", true],
  ["stdbuf -oL ls", false],
  ["flock -w 5 /tmp/l ionice -c3 setsid stdbuf -oL scripts/check.sh", true],
  ["cd x && pnpm install && pnpm lint && pnpm test", true, false],
  ["(cd x && pytest)", true],
  ["# run tests\npnpm test", true],
  // unreliable exit codes (A10)
  ["pytest | tail -20", true, true],
  ["pnpm test 2>&1 | tee out.log", true, true],
  ["pytest || true", true, true],
  ["pytest; echo done", true, true],
  ["pnpm test & ", true, true],
  ["pytest 2>&1", true, false],
  ["pytest && echo ok", true, false],
  // script names without a repo list (status-accuracy)
  ["bash scripts/verify-x.sh > log 2>&1", true],
  ["bash scripts/verify-x.sh", true, false],
  ["./scripts/validate-schema.sh", true],
  ["sh tools/gate.sh --strict", true],
  ["zsh ci/mutation-run.sh", true],
  ["./smoke.sh", true],
  ["bash scripts/smoke-test.sh 2>&1 | tail -20", true, true],
  ["cd ../other-repo && bash scripts/check-all.sh", true],
  ["bash -x scripts/test-all.sh", true],
  ["/opt/work/repo/scripts/lint-docs.sh", true],
  // more runners
  ["dotnet test", true],
  ["dotnet test Foo.sln --no-build -v q", true],
  ["dotnet build -c Release", true],
  ["dotnet test 2>&1 | tail -5", true, true],
  ["python manage.py test", true],
  ["python3 manage.py test app.tests --parallel", true],
  ["./manage.py test", true],
  ["uv run python manage.py test", true],
  ["bats tests/", true],
  ["bats --tap test/x.bats", true],
  ["shellcheck scripts/*.sh", true],
  ["hadolint Dockerfile", true],
  ["cargo nextest run", true],
  ["cargo +stable nextest run --workspace", true],
  ["gh run watch 12345 --exit-status", true],
  ["gh run watch --exit-status 12345 && echo done", true, false],
  ["gh pr checks", true],
  ["gh pr checks 17 --watch", true],
  // task runners (turbo / nx)
  ["turbo run test", true, false],
  ["turbo run build lint", true],
  ["turbo test", true],
  ["turbo run test:unit", true],
  ["turbo run test --filter ./packages/web", true],
  ["turbo run test --filter '{packages/web}'", true],
  ["turbo run test --filter=./packages/web", true],
  ["turbo --filter ./packages/web run test", true],
  ["turbo run deploy", false],
  ["turbo deploy", false],
  ["turbo run", false],
  ["turbo", false],
  ["turbo login", false],
  ["turbo run test --dry", false],
  ["turbo run test --dry=json", false],
  ["turbo run test --dry-run", false],
  ["turbo run test --dry-run=json", false],
  ["turbo run test --graph", false],
  ["turbo --graph test", false],
  ["turbo --version", false],
  ["turbo run test --help", false],
  ["npx turbo run test", true],
  ["npx -y turbo run test", true],
  ["pnpm exec turbo run test", true],
  ["pnpm dlx turbo run test", true],
  ["bunx turbo run test", true],
  ["yarn dlx turbo run test", true],
  ["yarn turbo run test", true],
  ["pnpm turbo run test", true],
  ["pnpm turbo run test --filter ./packages/web", true],
  ["nx run-many -t test", true],
  ["nx run-many --targets lint,test", true],
  ["nx run-many --targets=deploy,test", true],
  ["nx affected -t test", true],
  ["nx affected --targets test,lint", true],
  ["nx run web:test", true],
  ["nx run web:build:production", true],
  ["nx test web", true],
  ["nx build web --configuration=production", true],
  ["nx run-many -t deploy", false],
  ["nx run-many --targets deploy,serve", false],
  ["nx run-many", false],
  ["nx affected -t deploy", false],
  ["nx affected --base=main", false],
  ["nx run web:deploy", false],
  ["nx deploy web", false],
  ["nx graph", false],
  ["nx run-many -t test --graph", false],
  ["nx --help", false],
  ["nx run web:test --help", false],
  ["nx format:check", false],
  ["npx nx run-many -t test", true],
  ["pnpm exec nx affected -t test", true],
  ["pnpm nx run web:test", true],
  // masked / mutation-probe shapes
  ["pytest -q 2>&1 | tail -1; git checkout -q src/a.py", true, true],
  ["pytest -q && git restore src/a.py", true, true],
  ["pytest; git stash", true, true],
  ["pytest; git stash pop", true, true],
  // not checks: syntax only, dry runs, fixers
  ["bash -n scripts/check.sh", false],
  ["sh -n scripts/verify-x.sh", false],
  ["bash -n scripts/check.sh && echo syntax ok", false],
  ["zsh -n ci/test.sh", false],
  ["make -n test", false],
  ["make test --dry-run", false],
  ["pnpm test --dry-run", false],
  ["bash scripts/verify-x.sh --dry-run", false],
  ["bash scripts/verify-x.sh --help", false],
  ["ruff check --fix .", false],
  ["ruff check --fix-only src", false],
  ["ruff format .", false],
  ["ruff format src/a.py", false],
  ["eslint .", true],
  ["eslint --fix-dry-run .", true],
  ["eslint --fix .", false],
  ["eslint --fix-type problem .", false],
  ["eslint --fix-type=problem .", false],
  ["pnpm eslint --fix .", false],
  ["npx eslint --fix .", false],
  ["yarn eslint --fix .", false],
  ["bun eslint --fix .", false],
  ["biome check .", true],
  ["biome check --write", false],
  ["biome check --fix", false],
  ["biome check --apply", false],
  ["biome check --apply-unsafe", false],
  ["biome check --unsafe", false],
  ["pnpm biome check --write", false],
  ["npx biome check --write", false],
  ["yarn biome check --write", false],
  ["bun biome check --write", false],
  ["gh run watch 12345", false],
  ["gh run list", false],
  ["gh pr view 3", false],
  ["dotnet restore", false],
  ["dotnet run", false],
  ["python manage.py migrate", false],
  ["python manage.py runserver", false],
  ["cargo fmt", false],
  ["cat scripts/verify-x.sh", false],
  ["vim scripts/verify-x.sh", false],
  ["chmod +x scripts/verify-x.sh", false],
  ["bash scripts/deploy.sh", false],
  ["bash scripts/setup.sh", false],
  ["git checkout -q src/a.py", false],
  // negatives
  ["echo pytest", false],
  ["grep -r pytest .", false],
  ["cat package.json | grep test", false],
  ["git commit -m 'run pnpm test'", false],
  ["pnpm install", false],
  ["pnpm add -D vitest", false],
  ["npm run dev", false],
  ["pnpm dev", false],
  ["pytest --version", false],
  ["tsc --help", false],
  ["make", false],
  ["make deploy", false],
  ["ls scripts/", false],
  ["cat scripts/check.sh", false],
  ["python script.py", false],
  ["python -m pip install pytest", false],
  ["cargo run", false],
  ["go mod tidy", false],
  ["node index.js", false],
  ["cat <<'EOF' > notes.txt\npytest\npnpm test\nEOF", false],
  ["echo 'a && pytest'", false],
  ["echo \"x; pnpm test\"", false],
  // status-script-autofix
  ["pnpm lint --fix", false],
  ["pnpm -r lint --fix", false],
  ["pnpm --filter x lint --fix", false],
  ["npm run lint -- --fix", false],
  ["turbo run lint -- --fix", false],
  ["pnpm lint:fix", false],
  ["pnpm lint-fix", false],
  ["pnpm fix:lint", false],
  ["turbo lint:fix", false],
  ["turbo run lint-fix", false],
  ["pnpm lint --fix=code", false],
  ["pnpm lint --fix-type=problem", false],
  ["pnpm lint --fix-type problem", false],
  ["pnpm lint --fix-only", false],
  ["pnpm lint --write", false],
  ["pnpm lint --apply", false],
  ["pnpm lint --apply-unsafe", false],
  ["pnpm lint --unsafe", false],
  ["pnpm check --fix", false],
  ["pnpm lint:ci --fix", false],
  ["npm run lint -- --fix-dry-run", true],
  ["pnpm lint --fix-dry-run", true],
  ["pnpm lint --fix && pnpm test", true],
  // status-update-flags
  ["vitest -u", false],
  ["vitest run -u", false],
  ["vitest --update", false],
  ["vitest --update=next", false],
  ["vitest --update-snapshots", false],
  ["vitest --update-snapshots=all", false],
  ["jest -u", false],
  ["npx jest -u", false],
  ["bunx jest -u", false],
  ["pnpm vitest -u", false],
  ["pnpm jest --updateSnapshot", false],
  ["pnpm test -u", false],
  ["pnpm -r test -u", false],
  ["pnpm test --updateSnapshot=paths", false],
  ["npm test -- --updateSnapshot", false],
  ["npm run test -- --update-snapshots", false],
  ["turbo run test -- -u", false],
  ["pnpm test:cover --update", false],
  ["cargo clippy --fix", false],
  ["pnpm test -u && pnpm test", true],
  ["pnpm test -- --testNamePattern u", true],
  ["pytest -u", true],
  ["git add -u && pnpm test", true],
  ["", false],
  ["   ", false],
];

describe("classifyCommand", () => {
  test("table has enough cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
  });

  test.each(cases)("%j", (command, isCheck, unreliable) => {
    const r = classifyCommand(command, repo);
    expect(r.isCheck).toBe(isCheck);
    if (isCheck) {
      expect(r.label).not.toBe("");
      if (unreliable !== undefined) expect(r.unreliable).toBe(unreliable);
    } else {
      expect(r).toEqual({ isCheck: false, label: "", unreliable: false, mutationProbe: false });
    }
  });

  test("repo scripts are only used when provided", () => {
    expect(classifyCommand("pnpm verify").isCheck).toBe(false);
    expect(classifyCommand("make ci").isCheck).toBe(false);
    expect(classifyCommand("tools/run-all.sh").isCheck).toBe(false);
  });

  test("autofix scripts produce opaque shell mutations", () => {
    expect(classifyShellMutation("pnpm lint --fix").opaque).toBe(true);
    expect(classifyShellMutation("npm run lint -- --fix").opaque).toBe(true);
    expect(classifyShellMutation("pnpm lint:fix").opaque).toBe(true);
    expect(classifyShellMutation("turbo run lint -- --fix").opaque).toBe(true);
  });

  test("snapshot updates and clippy --fix produce opaque shell mutations", () => {
    expect(classifyShellMutation("pnpm test -u").opaque).toBe(true);
    expect(classifyShellMutation("vitest -u").opaque).toBe(true);
    expect(classifyShellMutation("npm test -- --updateSnapshot").opaque).toBe(true);
    expect(classifyShellMutation("turbo run test -- -u").opaque).toBe(true);
    expect(classifyShellMutation("cargo clippy --fix").opaque).toBe(true);
  });

  test("labels are the normalized check segment", () => {
    expect(classifyCommand("cd x && CI=1 pnpm test").label).toBe("pnpm test");
    expect(classifyCommand("pnpm lint && pnpm test").label).toBe("pnpm lint + pnpm test");
    expect(classifyCommand("uv run pytest -k foo").label).toBe("pytest -k foo");
  });

  test("mutation probe flags a revert after the check, and makes the result unreliable", () => {
    for (const c of ["pytest -q | tail -1; git checkout -q src/a.py", "pytest && git restore src/a.py", "pytest; git stash", "pytest; git checkout -- .", "pytest; git -C sub checkout src/a.py"]) {
      expect(classifyCommand(c), c).toMatchObject({ isCheck: true, mutationProbe: true, unreliable: true });
    }
    for (const c of ["pytest", "pytest | tail -3", "git checkout -q src/a.py; pytest", "pytest; git checkout -b feature", "pytest; git stash pop", "pytest; git status", "pytest; git checkout main"]) {
      expect(classifyCommand(c).mutationProbe, c).toBe(false);
    }
  });

  test("never throws on odd input", () => {
    for (const c of ['"unterminated', "'x", "\\", "&&&&", "||", ";;;", "<<", "a <<EOF", "\u0000", "(((("]) {
      expect(() => classifyCommand(c)).not.toThrow();
    }
    expect(classifyCommand(undefined as unknown as string).isCheck).toBe(false);
  });
});

// [output, failure signal expected?]
const maskedCases: [string, boolean][] = [
  ["=== 2 failed, 10 passed in 1.2s ===", true],
  ["1 failed", true],
  ["12 failures", true],
  ["Found 3 errors in 2 files", true],
  ["1 error", true],
  ["...\nEXIT=1", true],
  ["done\nexit: 2", true],
  ["ran\nrc=127", true],
  ["status: 1", true],
  ["exit code 1", true],
  ["[ERROR] BUILD FAILURE\n[INFO] Total time: 3 s", true],
  ["Tests run: 12, Failures: 1, Errors: 0, Skipped: 0", true],
  ["Tests run: 12, Failures: 0, Errors: 2, Skipped: 0", true],
  ["FAILED tests/test_a.py::test_x - assert 1 == 2", true],
  ["not ok 3 - handles empty input", true],
  ["Failed!  - Failed:     2, Passed:    10, Skipped:     0, Total:    12", true],
  ["Traceback (most recent call last):\n  File \"x.py\", line 1, in <module>\nValueError: boom", true],
  // all clear
  ["", false],
  ["12 passed in 0.8s", false],
  ["0 failed, 12 passed", false],
  ["no errors found", false],
  ["errors: 0", false],
  ["0 errors, 0 warnings", false],
  ["Tests run: 12, Failures: 0, Errors: 0, Skipped: 1", false],
  ["status: 200 OK", false],
  ["exit: 0", false],
  ["ok 1 - a\nok 2 - b", false],
  ["Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12", false],
  ["Ran 5 tests in 0.01s\n\nOK", false],
  ["All tests passed", false],
  ["test_handles_FAILED_state PASSED", false],
  // G3: a failure signal wins over a negative phrase, in both orders
  ["3 failed in suite\n0 failed on rerun", true],
  ["0 failed on rerun\n3 failed in suite", true],
  ["FAILED tests/a.py::t\nno errors", true],
  ["no errors so far\nEXIT=1", true],
  ["EXIT=1\nAll tests passed", true],
  // a failure signal on the final negative summary line itself is discarded
  ["12 passed\n0 FAILED", false],
  // jest/vitest/go failure lines and killed processes
  ["FAIL src/app.test.ts\n  ● test failure\n", true],
  [" FAIL  src/app.test.ts > suite > case\n", true],
  ["--- FAIL: TestFoo (0.01s)\nFAIL\n", true],
  ["ok  \tpkg/a\t0.1s\nFAIL\tpkg/b\t0.2s\nFAIL\n", true],
  ["Killed\n", true],
  ["Terminated\n", true],
  ["PASS src/app.test.ts\nTests: 3 passed\n", false],
  ["PASS\nok  \tpkg/a\t0.1s\n", false],
  ["const FAILURE_SIGNALS = [];\n12 passed\n", false],
  ["12 passed, 0 failed\n", false],
  ["the process was not Killed\n12 passed\n", false],
  // traceback only near the end of the output
  [`Traceback (most recent call last):\n  x\nValueError: logged\n${"line\n".repeat(30)}12 passed`, false],
  [`${"line\n".repeat(30)}Traceback (most recent call last):\n  File "x.py"\nKeyError: 1`, true],
];

describe("findMaskedFailure", () => {
  test("table has enough cases", () => {
    expect(maskedCases.length).toBeGreaterThanOrEqual(30);
  });

  test.each(maskedCases)("%j", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });

  test("only the last 4 KB are inspected", () => {
    expect(findMaskedFailure(`3 failed\n${"x".repeat(5000)}\n12 passed`)).toBeNull();
    expect(findMaskedFailure(`${"x".repeat(5000)}\n3 failed\n`)).toBe("3 failed");
  });

  test("a tail that would start mid-token drops the partial token, so no secret is cut at its start", () => {
    // The 4096-character tail would start inside the key and the output would keep "IOSFODNN7EXAMPLE 2 failed".
    const out = "AKIAIOSFODNN7EXAMPLE 2 failed\n" + "o".repeat(4070);
    expect(findMaskedFailure(out)).toBe("2 failed");
    // One long line: the signal after the cut token still counts.
    expect(findMaskedFailure("AKIAIOSFODNN7EXAMPLE 2 failed " + "o".repeat(4075))).toMatch(/^2 failed/);
    // A tail that starts exactly at a line start keeps its first line.
    expect(findMaskedFailure("x".repeat(100) + "\n3 failed\n" + "o".repeat(4096 - 11))).toBe("3 failed");
  });

  test("a MASKED_TAIL_MAX cut after --password redacts hunter2 from the masked line", () => {
    const first = " hunter2 2 failed";
    const tail = first + "\n" + "o".repeat(4096 - first.length - 1);
    expect(tail).toHaveLength(4096);
    const out = "x".repeat(10) + "\n--password " + tail;
    expect(out.slice(-4096)).toBe(tail);
    const line = findMaskedFailure(out);
    expect(line).not.toBeNull();
    expect(line).not.toContain("hunter2");
    expect(line).toMatch(/2 failed/);
  });

  test("a 4096-character tail that starts mid-token drops the partial token via look-behind", () => {
    const token = "AKIAIOSFODNN7EXAMPLE";
    const rest = " 2 failed ";
    const body = token.slice(4) + rest;
    const tail = body + "o".repeat(4096 - body.length);
    expect(tail).toHaveLength(4096);
    const line = findMaskedFailure(tail, token.slice(0, 4));
    expect(line).toBeTruthy();
    expect(String(line)).toMatch(/^2 failed/);
  });

  test("a 4096-character tail starting after --password redacts hunter2 via look-behind", () => {
    const first = " hunter2 2 failed";
    const tail = first + "\n" + "o".repeat(4096 - first.length - 1);
    expect(tail).toHaveLength(4096);
    const line = findMaskedFailure(tail, "--password ");
    expect(line).not.toContain("hunter2");
    expect(line).toMatch(/2 failed/);
  });

  test("a mid-token cut through a secret flag or Bearer still redacts hunter2", () => {
    expect(findMaskedFailure("ord hunter2 2 failed", "cmd --passw")).not.toContain("hunter2");
    expect(findMaskedFailure("rer hunter2 2 failed", "Authorization: Bea")).not.toContain("hunter2");
  });

  test("a secret inside the look-behind is stripped by prefix-matching, leaving the failure line", () => {
    const line = findMaskedFailure("2 failed", "cmd --password hunter2xyz ");
    expect(line).toBe("2 failed");
    expect(line).not.toContain("hunter2");
  });

  test("returns the trimmed signal line", () => {
    expect(findMaskedFailure("ok\n  2 failed, 3 passed  \n")).toBe("2 failed, 3 passed");
  });

  test("never throws", () => {
    expect(findMaskedFailure(undefined as unknown as string)).toBeNull();
  });

  test("a flake8 diagnostic line is a failure; a timestamp with E200 is not", () => {
    expect(findMaskedFailure("src/a.py:1:1: F401 'os' imported but unused")).not.toBeNull();
    const esc = String.fromCharCode(27);
    expect(findMaskedFailure(`${esc}[31msrc/a.py:1:1: F401 'os' imported but unused`)).not.toBeNull();
    expect(findMaskedFailure("2026-12-01T12:34:56: E200 ok")).toBeNull();
  });
});

describe("passing test results under masked exits (S-58)", () => {
  const pytestPass = "tests/test_parse.py::test_handles_state[FAILED] PASSED [100%]";
  const vitestPass = " ✓ src/parse.test.ts > renders 2 failed jobs";
  const tapPass = "    ok 2 - displays the word FAILED";

  test.each([
    pytestPass,
    "tests/test_parse.py::test_handles_state[FAILED] \u001b[32mPASSED\u001b[0m [ 50%]",
    vitestPass,
    "✓ 2 failed jobs are displayed",
    "✓ 2 failed, 3 passed jobs are displayed",
    "✓ 2 failed | 3 passed jobs are displayed",
    " \u001b[32m✓\u001b[0m renders 2 failed jobs",
    tapPass,
    "ok 3 - reports 2 failed attempts",
  ])("ignores generic failure words in %s", (line) => {
    expect(findMaskedFailure(line)).toBeNull();
  });

  test.each([
    "FAILED tests/test_parse.py::test_handles_state - assert False",
    "tests/test_parse.py::test_handles_state FAILED [100%]",
    " × src/parse.test.ts > reports 2 failed jobs",
    "not ok 2 - displays the word FAILED",
    "2 failed, 3 passed",
    "✓ 2 failed",
    "✓ 2 failed, 3 passed",
    "✓ Tests  2 failed | 3 passed",
    "✓ Test Files  3 passed | 2 failed (5)",
    "✓ Tests  1 skipped | 2 failed | 3 passed (6) in 4ms",
    "✓ Tests  2 failed (5)",
    "✓ 2 failed in 1.7s",
    "warning: update FAILED",
    "✓ reports exit code 1",
    "✓ shows 2 errors",
  ])("keeps failure evidence in %s", (line) => {
    expect(findMaskedFailure(line)).toBe(line.trim());
  });

  test("finds a separate failure before or after a passing test result", () => {
    const failure = "FAILED tests/test_other.py::test_crash";
    expect(findMaskedFailure([pytestPass, vitestPass, failure, tapPass].join("\n"))).toBe(failure);
    expect(findMaskedFailure([failure, pytestPass, vitestPass, tapPass].join("\n"))).toBe(failure);
  });

  test("recognizes a passing result split at the tail cut without losing the next genuine positive count", () => {
    const first = "2 failed jobs";
    const failure = "3 failed";
    const lines = first + "\n" + failure + "\n";
    const tail = lines + "o".repeat(4096 - lines.length);
    const lead = " ✓ renders ";
    expect(findMaskedFailure(tail, lead)).toBe(failure);
    expect(findMaskedFailure(lead + tail)).toBe(failure);
  });

  test("keeps a failure signal if the start of the first line is unknown", () => {
    const lead = "✓ " + "x".repeat(509) + " ";
    const first = "2 failed jobs\n";
    const tail = first + "o".repeat(4096 - first.length);
    expect(findMaskedFailure(tail, lead)).toBe(first.trim());
  });
});

describe("checkScope", () => {
  const rows: [string, string[] | null][] = [
    ["pnpm test", ["."]],
    ["cd packages/web && pnpm test", ["packages/web"]],
    ["cd packages/web && cd src && pnpm test", ["packages/web/src"]],
    ["cd /abs/x && pnpm test", ["/abs/x"]],
    ["cd $DIR && pnpm test", null],
    ["cd && pnpm test", null],
    ["cd - && pnpm test", null],
    ["cd ~/x && pnpm test", null],
    ["pushd packages/core && pnpm test", ["packages/core"]],
    ["(cd packages/web && pnpm test)", ["packages/web"]],
    ["(cd packages/web && pnpm test) && pnpm test", ["packages/web", "."]],
    ["(cd packages/web && pnpm test); pnpm test", ["packages/web", "."]],
    ["cd packages && (cd web && pnpm test) && pnpm test", ["packages/web", "packages"]],
    ["pnpm -C packages/web test", ["packages/web"]],
    ["pnpm --dir=packages/web test", ["packages/web"]],
    ["pnpm --filter ./packages/web test", ["packages/web"]],
    ["pnpm --filter '{packages/web}' test", ["packages/web"]],
    ["pnpm --filter '...{packages/web}' test", ["packages/web"]],
    ["pnpm --filter '{packages/*}' test", null],
    ["pnpm --filter '@acme/web{packages/web}' test", null],
    ["pnpm --filter './packages/*' test", null],
    ["pnpm --filter './packages/{web,core}' test", null],
    ["pnpm --filter ./packages/web... test", ["packages/web"]],
    ["pnpm -F @acme/web test", null],
    ["pnpm --filter web test", null],
    ["pnpm -r test", null],
    ["pnpm --recursive test", null],
    ["npm --prefix packages/web test", ["packages/web"]],
    ["npm test --prefix packages/web", ["packages/web"]],
    ["npm test --prefix=packages/web", ["packages/web"]],
    ["npm -w packages/web test", ["packages/web"]],
    ["npm test -w packages/web", ["packages/web"]],
    ["npm test --workspace packages/core", ["packages/core"]],
    ["npm --workspace=@acme/web test", null],
    ["npm test --workspace @acme/web", null],
    ["yarn workspace web test", null],
    ["yarn --cwd packages/web test", ["packages/web"]],
    ["pnpm exec vitest run tests/api", ["tests/api"]],
    ["pnpm vitest run tests/api", ["tests/api"]],
    ["pnpm vitest", ["."]],
    ["pnpm -C packages/core vitest run", ["packages/core"]],
    ["pnpm --filter ./packages/web vitest run", ["packages/web"]],
    ["pnpm --filter web vitest run", null],
    ["pnpm -C packages/core vitest run tests/x", null],
    ["yarn eslint src", ["src"]],
    ["bun tsc --noEmit", ["."]],
    ["deno test", ["."]],
    ["just test", ["."]],
    ["just -d sub test", ["sub"]],
    ["python -m ruff check src", ["src"]],
    ["pnpm exec vitest run packages/e2e", ["packages/e2e"]],
    ["pnpm exec vitest run apps/e2e", ["apps/e2e"]],
    ["vitest run -t adds src/math", ["src/math"]],
    ["vitest run --bail 1", ["."]],
    ["vitest run --maxWorkers 2 --minWorkers 1 --testTimeout 5000 --hookTimeout 3000 --retry 2 --repeats 1 --exclude dist --include src src/a.test.ts", ["src/a.test.ts"]],
    ["vitest related src/a.ts", null],
    ["npx vitest --dir packages/core", ["packages/core"]],
    ["jest --bail 1", ["."]],
    ["jest --retry 2 src/a.test.ts", ["src/a.test.ts"]],
    ["jest --testTimeout 5000 src/a.test.ts", ["src/a.test.ts"]],
    ["jest --testPathPattern api", ["api"]],
    ["jest --testPathPatterns api", ["api"]],
    ["pytest tests/test_cart.py::test_total -q", ["tests/test_cart.py"]],
    ["uv run pytest tests/test_cart.py", ["tests/test_cart.py"]],
    ["pytest -k total", ["."]],
    ["pytest -q --password hunter2", ["."]],
    ["pytest --token s3cr3t", ["."]],
    ["pytest -q --api-key mykey tests/unit", ["tests/unit"]],
    ["pytest -q 2>&1 | tail -1", ["."]],
    ["pytest -q > log 2>&1", ["."]],
    ["dotnet test 2>&1 | tail -5", ["."]],
    ["python -m pytest tests/unit", ["tests/unit"]],
    ["go test ./...", ["."]],
    ["go test -run TestX ./internal/foo/...", ["internal/foo"]],
    ["go test github.com/x/y", null],
    ["tsc -p packages/core/tsconfig.json", ["packages/core"]],
    ["tsc -p packages/core", ["packages/core"]],
    ["tsc --noEmit", ["."]],
    ["tsc --noEmit packages/web/src/index.ts", ["packages/web/src/index.ts"]],
    ["eslint 'src/**/*.ts'", ["src"]],
    ["eslint packages/web/src/index.ts", ["packages/web/src/index.ts"]],
    ["shellcheck scripts/deploy.sh", ["scripts/deploy.sh"]],
    ["ruff check app/", ["app"]],
    ["mypy -p pkg", null],
    ["cargo test -p core", null],
    ["make -C backend test", ["backend"]],
    ["make -Cbackend test", ["backend"]],
    ["turbo run test", ["."]],
    ["turbo run build lint", ["."]],
    ["turbo test --filter ./packages/web", ["packages/web"]],
    ["turbo run test --filter '{packages/web}'", ["packages/web"]],
    ["turbo run test --filter=./packages/web", ["packages/web"]],
    ["turbo run test -F ./packages/core", ["packages/core"]],
    ["turbo run test --filter ./packages/web...", ["packages/web"]],
    ["turbo run test --filter ./packages/web --filter ./packages/core", ["packages/web", "packages/core"]],
    ["turbo run test --filter @acme/web", null],
    ["turbo run test --filter web", null],
    ["turbo run test --filter './packages/*'", null],
    ["turbo run test --filter '{packages/*}'", null],
    ["turbo run test --affected", null],
    ["turbo --affected run test", null],
    ["cd packages/web && turbo run test", ["packages/web"]],
    ["pnpm turbo run test", ["."]],
    ["pnpm turbo run test --filter ./packages/web", ["packages/web"]],
    ["pnpm -C packages/web turbo run test", ["packages/web"]],
    ["pnpm --filter ./packages/web turbo run test", ["packages/web"]],
    ["pnpm -r turbo run test", null],
    ["npx turbo run test", ["."]],
    ["yarn turbo run test --filter ./packages/core", ["packages/core"]],
    ["nx run-many -t test", ["."]],
    ["nx run-many --targets lint,test", ["."]],
    ["nx affected -t test", ["."]],
    ["nx run-many -t test -p web", null],
    ["nx run-many -t test --projects=web,core", null],
    ["nx affected -t test --projects web", null],
    ["nx run web:test", null],
    ["nx test web", null],
    ["pnpm exec nx affected -t test", ["."]],
    ["pnpm nx run web:test", null],
    ["bash scripts/check.sh", null],
    ["gh run watch 1 --exit-status", null],
    ["pnpm lint && cd packages/web && pnpm test", [".", "packages/web"]],
    ["pnpm test && pnpm --filter @x/y test", null],
    ["ls src", null],
  ];
  test.each(rows)("%s", (cmd, expected) => {
    expect(checkScope(cmd)).toEqual(expected);
  });
});

describe("quoted option values are not scope roots (S-43)", () => {
  test("vitest -t 'a b' is the cwd", () => {
    expect(checkScope("vitest -t 'a b'")).toEqual(["."]);
  });

  test("pytest -k \"a and b\" is the cwd", () => {
    expect(checkScope('pytest -k "a and b"')).toEqual(["."]);
  });

  test("an attached --flag=\"a b\" is the cwd", () => {
    expect(checkScope('vitest --testNamePattern="a b"')).toEqual(["."]);
    expect(checkScope('pytest -k="a and b"')).toEqual(["."]);
  });

  test("an unterminated quote fails safe as the cwd", () => {
    expect(checkScope("vitest -t 'a b")).toEqual(["."]);
    expect(checkScope('pytest -k "a and b')).toEqual(["."]);
  });

  test("a real path argument still scopes", () => {
    expect(checkScope("vitest -t 'a b' src/math")).toEqual(["src/math"]);
    expect(checkScope('pytest -k "a and b" tests/unit')).toEqual(["tests/unit"]);
  });

  test("a quoted restore --source value is not a path", () => {
    expect(treeOps("git restore --source 'a b' src/a.ts")).toEqual([{ kind: "revert", paths: ["src/a.ts"] }]);
    expect(treeOps('git restore --source="a b" src/a.ts')).toEqual([{ kind: "revert", paths: ["src/a.ts"] }]);
  });
});

describe("outside path arguments are scope roots (S-43)", () => {
  test("vitest --root is a scope", () => {
    expect(checkScope("vitest --root packages/core")).toEqual(["packages/core"]);
    expect(checkScope("vitest --root=packages/core")).toEqual(["packages/core"]);
  });

  test("vitest --root joins onto relative positionals only", () => {
    expect(checkScope("vitest --root a b/c.test.ts")).toEqual(["a/b/c.test.ts"]);
    expect(checkScope("vitest --root=a b/c.test.ts")).toEqual(["a/b/c.test.ts"]);
    expect(checkScope("vitest --root a /abs/x.test.ts")).toEqual(["/abs/x.test.ts"]);
  });

  test("jest --rootDir is a scope", () => {
    expect(checkScope("jest --rootDir ../x")).toEqual(["../x"]);
    expect(checkScope("jest --rootDir=../x")).toEqual(["../x"]);
  });

  test("cargo --manifest-path is the manifest directory", () => {
    expect(checkScope("cargo test --manifest-path ../x/Cargo.toml")).toEqual(["../x"]);
    expect(checkScope("cargo test --manifest-path=../x/Cargo.toml")).toEqual(["../x"]);
  });

  test("mvn -f is a file or directory root", () => {
    expect(checkScope("mvn -f ../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope("mvn -f=../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope("mvn --file ../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope("mvn --file=../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope("mvn -f ../x test")).toEqual(["../x"]);
    expect(checkScope("mvn -f pom.xml test")).toEqual(["."]);
  });

  test("pytest --rootdir is not a scope", () => {
    expect(checkScope("pytest --rootdir ../x")).toEqual(["."]);
    expect(checkScope("pytest --rootdir=../x")).toEqual(["."]);
    expect(checkScope("pytest --rootdir ../x tests/unit")).toEqual(["tests/unit"]);
  });

  test("placeCheckScope keeps a cd prefix when the command is whole", () => {
    expect(placeCheckScope("cd ../x && pnpm -r test")).toEqual(["../x"]);
  });
});

describe("status-accuracy-7 stripHeredocs forms", () => {
  test("backslash delimiter is recognised", () => {
    expect(stripHeredocs("cat <<\\EOF\nbody\nEOF\npnpm check")).toBe("cat <<\\EOF\npnpm check");
  });
  test("plain delimiter must match exactly", () => {
    expect(stripHeredocs("cat <<EOF\n  EOF\nEOF \nEOF\npnpm check")).toBe("cat <<EOF\npnpm check");
  });
  test("dash delimiter allows leading tabs only", () => {
    expect(stripHeredocs("cat <<-EOF\n  EOF\n\tEOF\npnpm check")).toBe("cat <<-EOF\npnpm check");
  });
});

describe("status-accuracy-8 stripHeredocs delimiter words", () => {
  test("a delimiter with - . + digits is the whole word", () => {
    expect(stripHeredocs("cat <<END-1\nbody\nEND-1\npnpm check")).toBe("cat <<END-1\npnpm check");
    expect(stripHeredocs("cat <<E.x\nbody\nE.x\npnpm check")).toBe("cat <<E.x\npnpm check");
    expect(stripHeredocs("cat <<E'-'1\nbody\nE-1\npnpm check")).toBe("cat <<E'-'1\npnpm check");
  });
});

describe("status-accuracy-9 multiple heredocs on one line", () => {
  test("stripHeredocs drops both bodies", () => {
    const cmd = "cat <<A >notes.txt; cat <<B >other.txt\nx\nA\nbody-b\nB\npnpm check";
    expect(stripHeredocs(cmd)).toBe("cat <<A >notes.txt; cat <<B >other.txt\npnpm check");
  });

  test("parseHeredocStarts unit tests", () => {
    expect(parseHeredocStarts("cat <<A; cat <<B")).toEqual([
      { delim: "A", quoted: false, dash: false },
      { delim: "B", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<-A; cat <<'Q'")).toEqual([
      { delim: "A", quoted: false, dash: true },
      { delim: "Q", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<-A; x=$((1<<2)); cat <<'Q'")).toEqual([
      { delim: "A", quoted: false, dash: true },
      { delim: "Q", quoted: true, dash: false },
    ]);
  });
});

describe("status-accuracy-10 quote- and arithmetic-aware heredoc starts", () => {
  test("sa10: a << inside single quotes, double quotes or ANSI quotes is not a heredoc start", () => {
    expect(parseHeredocStarts('python3 -c "print(1 << 2)"')).toEqual([]);
    expect(parseHeredocStarts('grep "<<EOF" "a b"')).toEqual([]);
    expect(parseHeredocStarts("echo 'a <<B'")).toEqual([]);
    expect(parseHeredocStarts("echo $'foo <<EOF bar'")).toEqual([]);
    expect(parseHeredocStarts('python3 -c "import sys; print(1 << 2)"')).toEqual([]);
  });

  test("sa10: arithmetic context $(( ... )) or $[ ... ] preserves shift across pipe or semicolon", () => {
    expect(parseHeredocStarts("echo $((8 | 1<<2)); cat <<E | python3")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("echo $[8 | 1<<2]; cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
  });

  test("sa10: let unquoted vs quoted heredoc start detection", () => {
    expect(parseHeredocStarts('let "x = 1 << 2"; cat <<A')).toEqual([
      { delim: "A", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("let x=1<<2; cat <<A")).toEqual([
      { delim: "2", quoted: false, dash: false },
      { delim: "A", quoted: false, dash: false },
    ]);
  });

  test("sa10 review F2: # after escaped space is not a comment", () => {
    expect(parseHeredocStarts("echo \\ #x; cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
  });

  test("sa10 review F3: backslash-escaped << is not a heredoc start", () => {
    expect(parseHeredocStarts("echo \\<<E")).toEqual([]);
    expect(parseHeredocStarts("echo \\\\<<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("echo \\\\\\<<E")).toEqual([]);
  });

  test("sa11 R1: ( (( and { (( start arithmetic when closed by ))", () => {
    expect(parseHeredocStarts("( (( 1 << 2 )) ); cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("{ (( 1 << 2 )); }; cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("if false; then :; else (( 1 << 2 )); fi; cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
    expect(parseHeredocStarts("for x in 1; do (( 1 << 2 )); done; cat <<E")).toEqual([
      { delim: "E", quoted: false, dash: false },
    ]);
  });

  test("sa11 R2: $'...' in heredoc delimiter honours backslash escapes", () => {
    expect(parseHeredocStarts("cat <<E$'a\\'b'")).toEqual([
      { delim: "Ea'b", quoted: true, dash: false },
    ]);
  });

  test("sa11 R4: stripHeredocs handles arithmetic spanning newline", () => {
    expect(stripHeredocs("echo $((\n1 << 2)) ; cat <<E\nZZB1\nE\necho ZZB2")).toBe(
      "echo $((\n1 << 2)) ; cat <<E\necho ZZB2",
    );
  });

  test("sa11 review F2: parseHeredocStarts decodes numeric, hex, unicode and control escapes in $''", () => {
    expect(parseHeredocStarts("cat <<E$'\\x41'")).toEqual([
      { delim: "EA", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<E$'\\101'")).toEqual([
      { delim: "EA", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<E$'\\u0041'")).toEqual([
      { delim: "EA", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<E$'\\U00000041'")).toEqual([
      { delim: "EA", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<E$'\\cA'")).toEqual([
      { delim: "E\x01", quoted: true, dash: false },
    ]);
    expect(parseHeredocStarts("cat <<E$'\\c?'")).toEqual([
      { delim: "E\x7f", quoted: true, dash: false },
    ]);
  });

  test("sa13 R1: check commands in subshells and groupings with redirections", () => {
    expect(classifyCommand("(pnpm check) 2>&1 > results.txt")).toMatchObject({
      isCheck: true,
      label: "pnpm check 2>&1 > results.txt",
      unreliable: false,
    });
    expect(classifyCommand("(pnpm test) > results.txt")).toMatchObject({
      isCheck: true,
      label: "pnpm test > results.txt",
      unreliable: false,
    });
    expect(classifyCommand("{ pnpm check; } 2>&1 > results.txt")).toMatchObject({
      isCheck: true,
      label: "pnpm check 2>&1 > results.txt",
      unreliable: false,
    });
  });
});

describe("treeOps (S-37)", () => {
  test("stash, checkout and restore revert; pop and apply restore; a check segment is marked in order", () => {
    expect(treeOps("git stash && pnpm test; git stash pop")).toEqual([{ kind: "revert", paths: null }, { kind: "check" }, { kind: "restore" }]);
    expect(treeOps("git checkout -- src/a.ts")).toEqual([{ kind: "revert", paths: ["src/a.ts"] }]);
    expect(treeOps("git checkout -- .")).toEqual([{ kind: "revert", paths: null }]);
    expect(treeOps("git restore src/a.ts src/b.ts")).toEqual([{ kind: "revert", paths: ["src/a.ts", "src/b.ts"] }]);
    expect(treeOps("git restore --source=HEAD~1 src/a.ts")).toEqual([{ kind: "revert", paths: ["src/a.ts"] }]);
    expect(treeOps("git stash apply")).toEqual([{ kind: "restore" }]);
    expect(treeOps("git stash push -- src/a.ts")).toEqual([{ kind: "revert", paths: ["src/a.ts"] }]);
  });

  test("read-only and unrelated forms are not operations", () => {
    for (const c of ["git stash list", "git stash show -p", "git stash drop", "git restore --staged a.ts", "git checkout -b x", "git checkout main", "git status", "", "ls"]) {
      expect(treeOps(c), c).toEqual([]);
    }
  });

  test("redirections and transparent git options do not hide a revert", () => {
    for (const c of ["git stash 2>&1", "git stash >/dev/null 2>&1", "git --no-pager stash", "git -c core.x=1 stash", "git -C ../repo stash"]) {
      expect(treeOps(c), c).toEqual([{ kind: "revert", paths: null }]);
    }
    expect(treeOps("git -C sub checkout -- a.ts")).toEqual([{ kind: "revert", paths: null }]);
    expect(treeOps("git stash pop >/dev/null")).toEqual([{ kind: "restore" }]);
  });

  test("a forced checkout or switch throws the changes away", () => {
    for (const c of ["git checkout -f main", "git checkout --force main", "git switch -f main", "git switch --discard-changes main", "git checkout -fq main"]) {
      expect(treeOps(c), c).toEqual([{ kind: "revert", paths: null }]);
    }
    expect(treeOps("git switch main")).toEqual([]);
  });

  test("a glob or a variable path reverts everything", () => {
    expect(treeOps("git restore 'src/*.ts'")).toEqual([{ kind: "revert", paths: null }]);
    expect(treeOps("git checkout -- $FILE")).toEqual([{ kind: "revert", paths: null }]);
  });
});

describe("placeCheckScope (S-37)", () => {
  test("a named package selector is unplaced; the other unplaced shapes stay whole-project", () => {
    expect(placeCheckScope("pnpm --filter @a/web test")).toEqual({ unplaced: ["web"] });
    expect(placeCheckScope("pnpm -F web... -F '!db' test")).toEqual({ unplaced: ["web"] });
    for (const c of ["pnpm -F web test", "turbo run test --filter=web", "npm test -w web"]) expect(placeCheckScope(c), c).toEqual({ unplaced: ["web"] });
    // An exclusion selects a package by name too, but covers none.
    expect(placeCheckScope("pnpm --filter '!web' test")).toEqual({ unplaced: [] });
    expect(placeCheckScope("pnpm test")).toEqual(["."]);
    for (const c of ["pnpm -r test", "pnpm --filter './packages/*' test", "nx run web:test", "bash scripts/check.sh", "cd $X && pnpm test"]) expect(placeCheckScope(c), c).toBe("whole");
    expect(placeCheckScope("pnpm -C packages/web test")).toEqual(["packages/web"]);
  });
});

describe("checkFamilies (S-38)", () => {
  const fam = (c: string, repo?: Parameters<typeof checkFamilies>[1]) => checkFamilies(c, repo);
  test.each([
    ["pnpm test", ["test"]],
    ["pnpm -r test:unit", ["test"]],
    ["npx vitest run", ["test"]],
    ["pnpm vitest", ["test"]],
    ["pytest -q", ["test"]],
    ["python -m pytest", ["test"]],
    ["go test ./...", ["test"]],
    ["cargo test", ["test"]],
    ["tsc --noEmit", ["typecheck"]],
    ["pnpm typecheck", ["typecheck"]],
    ["mypy src", ["typecheck"]],
    ["cargo check", ["typecheck"]],
    ["pnpm lint", ["lint"]],
    ["eslint .", ["lint"]],
    ["ruff check .", ["lint"]],
    ["cargo clippy", ["lint"]],
    ["go vet ./...", ["lint"]],
    ["pnpm build", ["build"]],
    ["go build ./...", ["build"]],
    ["cargo build", ["build"]],
    ["make test", ["test"]],
    ["just lint", ["lint"]],
    ["turbo run test lint", ["test", "lint"]],
    ["pnpm lint && pnpm test", ["test", "lint"]],
    ["gh pr checks", ["other"]],
    ["pnpm exec vitest", ["test"]],
  ])("%s -> %j", (cmd, families) => {
    expect(fam(cmd)).toEqual({ families, aggregate: false });
  });

  test.each(["pnpm check", "make check", "bash scripts/verify.sh", "scripts/ci.sh"])("aggregate: %s", (cmd) => {
    expect(fam(cmd).aggregate).toBe(true);
  });

  test("a repo script that is not named after a family is other", () => {
    expect(fam("pnpm e2e", { packageScripts: ["e2e"], makeTargets: [], scriptFiles: [] })).toEqual({ families: ["other"], aggregate: false });
    expect(fam("bash scripts/smoke.sh")).toEqual({ families: ["other"], aggregate: false });
  });

  test("never throws; a non-check is other", () => {
    expect(fam("")).toEqual({ families: ["other"], aggregate: false });
    expect(fam("echo hi")).toEqual({ families: ["other"], aggregate: false });
  });
});

describe("status-evidence (S-38) phase 2", () => {
  // [output, failure signal expected?]
  const signals: [string, boolean][] = [
    ["src/a.ts(3,5): error TS2304: Cannot find name 'x'.", true],
    ["error TS5083: Cannot read file 'tsconfig.json'.", true],
    ["error[E0425]: cannot find value `x` in this scope", true],
    ["npm ERR! code ELIFECYCLE", true],
    ["make: *** [test] Error 1", true],
    ["make[2]: *** [all] Error 2", true],
    ["bash: vitest: command not found", true],
    ["zsh: command not found: pytest", true],
    [" ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL @acme/core@1.0.0 test: `vitest run`", true],
    ["FAILED tests/test_a.py::test_x - assert 1 == 2", true],
    ["=== short test summary info ===\nFAILED tests/test_a.py::test_x", true],
    // prose and clean output that must not match
    ["The error TS codes are documented in the handbook", false],
    ["error TSConfig is not a code", false],
    ["error[E] is not a rust code", false],
    ["use the command to see if a file was not found", false],
    ["make: Nothing to be done for 'test'.", false],
    ["ERR is short for error; PNPM runs scripts", false],
    ["npm notice created a lockfile", false],
    ["Failed tests: 0\nAll tests passed", false],
  ];
  test.each(signals)("signal %j", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });

  const noops: [string, boolean][] = [
    ["tsc --showConfig", false],
    ["npx tsc -p tsconfig.json --showConfig", false],
    ["tsc --init", false],
    ["eslint --init", false],
    ["pnpm eslint --init", false],
    ["jest --init", false],
    ["jest --list", false],
    ["jest --listTests", false],
    ["pnpm test -- --listTests", false],
    ["pnpm vitest --list", false],
    ["vitest --version", false],
    ["eslint --version", false],
    ["pytest --help", false],
    ["tsc --noEmit", true],
    ["tsc -p tsconfig.json", true],
    ["eslint .", true],
    ["jest --coverage", true],
    ["pnpm test", true],
    ["vitest run --reporter=verbose", true],
    ["bash scripts/check.sh --list", true],
  ];
  test.each(noops)("no-op %j -> isCheck %s", (cmd, isCheck) => {
    expect(classifyCommand(cmd).isCheck).toBe(isCheck);
  });

  const unobserved: [string, boolean][] = [
    ["pnpm test &", true],
    ["pnpm test & echo started", true],
    ["pnpm test > /dev/null 2>&1 &", true],
    ["pnpm test > /dev/null 2>&1 || true", true],
    ["pnpm test >/dev/null 2>&1; echo done", true],
    ["pnpm test &>/dev/null || true", true],
    ["pnpm test &> /dev/null; true", true],
    ["pnpm test 2>/dev/null >/dev/null || true", true],
    ["pnpm test | wc -l", true],
    ["pnpm test 2>&1 | wc -l", true],
    ["pnpm test | grep -c FAIL", true],
    ["pnpm test | grep --count FAIL", true],
    ["pytest -q | grep FAIL | wc -l", true],
    // observed: unchanged
    ["pnpm test", false],
    ["pnpm test > /dev/null 2>&1", false],
    ["pnpm test &>/dev/null", false],
    ["pnpm test > /dev/null 2>&1 && echo ok", false],
    ["pnpm test > out.log 2>&1 || true", false],
    ["pnpm test > /dev/null || true", false],
    ["pnpm test 2>&1 | tail -5", false],
    ["pnpm test | grep FAIL", false],
    ["pnpm test | tee out.log", false],
    ["set -o pipefail; pnpm test | wc -l", false],
    ["pnpm test; echo EXIT=$?", false],
    ["echo hi | wc -l", false],
    ["ls > /dev/null 2>&1 || true", false],
    ["pnpm test && pnpm lint &", true],
  ];
  test.each(unobserved)("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });

  test("never throws", () => {
    expect(resultUnobserved(undefined as unknown as string)).toBe(false);
    expect(resultUnobserved("")).toBe(false);
  });
});

describe("status-evidence review round 1", () => {
  test.each([
    ["pnpm check:types", ["typecheck"], false],
    ["pnpm check:lint", ["lint"], false],
    ["pnpm run check:tsc", ["typecheck"], false],
    ["pnpm check:test", ["test"], false],
    ["pnpm check:foo", ["other"], false],
    ["pnpm check", ["other"], true],
    ["pnpm test:unit", ["test"], false],
  ])("family of %s", (cmd, families, aggregate) => {
    expect(checkFamilies(cmd)).toEqual({ families, aggregate });
  });

  test.each([
    // prose and passing output under a masked exit must not match the new signals
    "  \u2713 rejects error TS2304 in tsc output",
    "\u2713 prints npm ERR! when the script fails",
    "  \u2713 reports bash: vitest: command not found",
    "it logs error[E0425] for a missing name",
    "see ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL in the docs",
  ])("prose row %j is not a failure", (line) => {
    expect(findMaskedFailure(`${line}\n Tests  3 passed (3)`)).toBeNull();
  });

  test.each([
    "src/a.ts(3,5): error TS2304: Cannot find name 'x'.",
    "src/a.ts:3:5 - error TS2304: Cannot find name 'x'.",
    "  npm ERR! code ELIFECYCLE",
    "\u001b[31merror[E0425]\u001b[0m: cannot find value",
    "bash: line 1: vitest: command not found",
    " ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL x",
  ])("anchored signal %j still matches", (line) => {
    expect(findMaskedFailure(line)).not.toBeNull();
  });

  test("a coloured line start still matches", () => {
    expect(findMaskedFailure("\u001b[31merror[E0425]\u001b[0m: cannot find value")).not.toBeNull();
    expect(findMaskedFailure("\u001b[1m\u001b[31mnpm ERR!\u001b[0m code 1")).not.toBeNull();
  });

  test.each([
    ["pnpm test | grep -q passed", true],
    ["pnpm test | grep -l FAIL", true],
    ["pnpm test | grep -L FAIL", true],
    ["pnpm test | grep --quiet passed", true],
    ["pnpm test | grep --silent passed", true],
    ["pnpm test | grep passed", false],
    ["pnpm test & wait", false],
    ["pnpm test & wait $!", false],
    ["pnpm lint & pnpm test", false],
    ["pnpm test & pnpm lint", false],
    ["pnpm test && pnpm lint &", true],
    ["pnpm lint & pnpm test &", true],
  ])("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });

  test("per segment: only the backgrounded check is hidden", () => {
    expect([...unobservedSegments("pnpm lint & pnpm test")]).toEqual([0]);
    expect([...unobservedSegments("pnpm test && pnpm lint &")].sort()).toEqual([0, 1]);
    expect([...unobservedSegments("pnpm test & wait")]).toEqual([]);
  });

  test.each(["go test -list . ./...", "go test -list=Test.* ./..."])("%s is a no-op", (cmd) => {
    expect(classifyCommand(cmd).isCheck).toBe(false);
  });
  test("go test is still a check", () => {
    expect(classifyCommand("go test ./...").isCheck).toBe(true);
  });
});

describe("status-exit-owner (S-42)", () => {
  test.each([
    ["pnpm test && echo ok", false],
    ["pytest && echo ok", false],
    ["gh run watch --exit-status 12345 && echo done", false],
    ["pnpm test && echo ok || true", true],
    ["pnpm lint && pnpm test || true", true],
    ["pnpm test && echo ok; true", true],
    ["pnpm test && echo ok\ntrue", true],
    ["pnpm test && echo ok | cat", true],
    ["pnpm test &", true],
    ["flake8 --exit-zero", true],
    ["eslint . --exit-zero", true],
    ["pnpm test --exit-zero", true],
    ["flake8", false],
  ])("later operator or --exit-zero: %j unreliable %s", (cmd, unreliable) => {
    expect(classifyCommand(cmd, repo)).toMatchObject({ isCheck: true, unreliable });
  });

  test.each([
    "eslint --print-config src/a.ts",
    "pnpm eslint --print-config src/a.ts",
    "make -q test",
    "make --question test",
    "make -qk test",
    "make test -q",
    "make -C sub -q test",
  ])("%s is not a check", (cmd) => {
    expect(classifyCommand(cmd).isCheck).toBe(false);
  });

  test("make keep-going and an ordinary target are still checks", () => {
    expect(classifyCommand("make -k test").isCheck).toBe(true);
    expect(classifyCommand("make -j4 test").isCheck).toBe(true);
    expect(classifyCommand("make test").isCheck).toBe(true);
  });

  test("a script file keeps --print-config (its arguments are its own)", () => {
    expect(classifyCommand("bash scripts/check.sh --print-config").isCheck).toBe(true);
  });

  test.each([
    ["pnpm test | grep FAIL", true],
    ["pnpm test | egrep x", true],
    ["pnpm test | fgrep x", true],
    ["pnpm test | rg x", true],
    ["pnpm test | awk '/x/'", true],
    ["pnpm test | gawk '/x/'", true],
    ["pnpm test | mawk '/x/'", true],
    ["pnpm test | sed -n '1p'", true],
    ["pnpm test | sed -ne '/x/p'", true],
    ["pnpm test | sed --quiet 's/a/b/p'", true],
    ["pnpm test | sed --silent -e '/x/p'", true],
    ["pnpm test | grep FAIL | rg x", true],
    ["pytest -q | grep FAIL | awk '/x/'", true],
    ["pnpm test | sed 's/a/b/'", false],
    ["pnpm test | sed -e 's/a/b/'", false],
    ["pnpm test | grep FAIL | tail", false],
    ["pnpm test | tail", false],
    ["pnpm test", false],
    ["pnpm test && echo ok || true", false],
    ["echo hi | grep x", false],
    ["", false],
  ])("filtered %j -> %s", (cmd, filtered) => {
    expect(isFilteredCheck(cmd)).toBe(filtered);
  });

  test("isFilteredCheck never throws", () => {
    expect(isFilteredCheck(undefined as unknown as string)).toBe(false);
  });

  test.each([
    ["ℹ fail 1", true],
    ["ℹ fail 2", true],
    ["  ℹ fail 12", true],
    ["# fail 1", true],
    ["# fail 2", true],
    ["ℹ fail 0", false],
    ["# fail 0", false],
    ["ℹ failed to start", false],
    ["the node summary says ℹ fail 2 when tests fail", false],
    ["note that # fail 2 is a TAP count, not a failure by itself", false],
  ])("node:test / TAP signal %j -> %s", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });
});

describe("status-chain-2 (S-53) phase 2: later operator masks discarded output", () => {
  test.each([
    ["pnpm test >/dev/null 2>&1 && echo ok || true", true],
    ["pnpm test >/dev/null 2>&1 && echo ok; true", true],
    ["pnpm test >/dev/null 2>&1 && echo ok\ntrue", true],
    ["pnpm test >/dev/null 2>&1 && echo ok | cat", false],
    ["pnpm test >/dev/null 2>&1 && echo ok", false],
  ])("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });
});

describe("status-chain-2 (S-53) phase 3: a check that may not have run", () => {
  test.each([
    ["true || pnpm test", true],
    ["foo || pnpm test", true],
    ["pnpm test || pnpm lint", false],
    ["npm ci || npm install && npm test", false],
    ["true || false && pnpm test", false],
    ["false && pnpm test", true],
    ["cd x && pnpm test", false],
  ])("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });

  test.each([
    ["go vet && go test | grep FAIL", false],
    ["cd x && pnpm test | grep FAIL", true],
    ["pnpm test | grep FAIL", true],
  ])("filtered %j -> %s", (cmd, filtered) => {
    expect(isFilteredCheck(cmd)).toBe(filtered);
  });
});

describe("status-chain-2 (S-53) review round 1", () => {
  test.each([
    ["true || echo x | pnpm test", true],
    ["false && echo x | pnpm test", true],
    ["! pnpm lint || pnpm test", true],
    ["! false && pnpm test", false],
  ])("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });

  test.each([
    ["go vet; go test | grep FAIL", true],
    ["go vet\ngo test | grep FAIL", true],
    ["go vet && go test | grep FAIL", false],
  ])("filtered %j -> %s", (cmd, filtered) => {
    expect(isFilteredCheck(cmd)).toBe(filtered);
  });
});

describe("status-chain-2 (S-53) phase 4: negation", () => {
  test.each([
    ["! pnpm test", true],
    ["time ! pnpm test", true],
    ["! time pnpm test", true],
    ["! FOO=1 pnpm test", true],
    ["! echo x", true],
    ["pnpm test", false],
    ["time pnpm test", false],
    ["FOO=1 pnpm test", false],
    ["( pnpm test )", false],
  ])("isNegated %j -> %s", (seg, negated) => {
    expect(isNegated(seg)).toBe(negated);
  });

  test.each([
    ["! pnpm test", true],
    ["time ! pnpm test", true],
    ["! time pnpm test", true],
    ["! FOO=1 pnpm test", true],
    ["! echo x | pnpm test", true],
    ["pnpm test", false],
    ["true || pnpm test", false],
  ])("exitNotOwned %j -> %s", (cmd, owned) => {
    expect(resultExitNotOwned(cmd)).toBe(owned);
  });
});

describe("status-chain-2 (S-53) phase 5: pipe sinks head, true, :", () => {
  test.each([
    ["pnpm test | head -n 20", true],
    ["pnpm test | true", true],
    ["pnpm test | :", true],
    ["set -o pipefail; pnpm test | head -n 20", false],
    ["set -o pipefail; pnpm test | true", false],
    ["set -o pipefail; pnpm test | :", false],
    ["pnpm test | tail -5", false],
    ["pnpm test 2>&1 | tail -5", false],
  ])("unobserved %j -> %s", (cmd, hidden) => {
    expect(resultUnobserved(cmd)).toBe(hidden);
  });
});

describe("S-43 review round 1: scope roots", () => {
  test("jest --rootDir joins onto relative path arguments (F1)", () => {
    expect(checkScope("jest --rootDir ../other foo.test.ts")).toEqual(["../other/foo.test.ts"]);
    expect(checkScope("jest --rootDir=../other foo.test.ts")).toEqual(["../other/foo.test.ts"]);
    expect(checkScope("jest --rootDir ../other --testPathPattern foo")).toEqual(["../other/foo"]);
    expect(checkScope("jest --rootDir ../other /abs/foo.test.ts")).toEqual(["/abs/foo.test.ts"]);
  });

  test("jest --rootDir alone scopes to the rootDir; `--rootDir .` plus a path stays on that path (F1)", () => {
    expect(checkScope("jest --rootDir ../other")).toEqual(["../other"]);
    expect(checkScope("jest --rootDir . foo.test.ts")).toEqual(["foo.test.ts"]);
    expect(checkScope("jest --rootDir . --testPathPattern foo")).toEqual(["foo"]);
  });

  test("cargo --manifest-path wins over -p/--workspace (F3)", () => {
    expect(checkScope("cargo test --manifest-path ../other/Cargo.toml --workspace")).toEqual(["../other"]);
    expect(checkScope("cargo test -p core --manifest-path=../other/Cargo.toml")).toEqual(["../other"]);
    expect(checkScope("cargo test --workspace")).toBeNull();
  });

  test("mvn -f wins over -pl/-p, also quoted (F3)", () => {
    expect(checkScope("mvn -pl a -f ../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope("mvn -pl a --file ../x/pom.xml test")).toEqual(["../x"]);
    expect(checkScope('mvn -f="../x/pom.xml" test')).toEqual(["../x"]);
    expect(checkScope("mvn -pl a test")).toBeNull();
  });

  test("an escaped backslash inside double quotes closes the quote (F6)", () => {
    expect(checkScope('vitest -t "foo\\\\" src/a.ts')).toEqual(["src/a.ts"]);
    expect(checkScope('vitest -t "foo\\"bar" src/a.ts')).toEqual(["src/a.ts"]);
  });

  test("a cd prefix is normalised (F7)", () => {
    expect(placeCheckScope("cd ../x/.. && pnpm -r test")).toEqual([".."]);
    expect(placeCheckScope("cd a/b/../c && pnpm -r test")).toEqual(["a/c"]);
  });
});

describe("check-runners (S-50) phase 1: wrappers and yarn workspace", () => {
  const isCheck = (c: string): boolean => classifyCommand(c).isCheck;

  test.each([
    "docker compose exec web pytest",
    "docker compose exec -T web pytest -x",
    "docker-compose exec web pytest",
    "docker compose -f ci.yml exec web pytest",
    "docker compose --profile dev run --rm web pytest",
    "docker compose run -e FOO=bar --rm web pytest",
    "docker compose exec -u root web pytest",
    "docker compose exec -itu root web pytest",
    "docker compose exec -eFOO=1 web pytest",
    "docker compose exec --env=FOO=1 web pytest",
    "docker exec web pytest",
    "docker exec -it web pytest",
    "docker exec -itu root web pytest",
    "docker exec -e TOKEN=x -w /app web vitest run",
    "docker exec web bundle exec pytest",
    'docker exec web sh -c "pytest"',
    "docker exec web bash -lc 'pytest tests/'",
    "bundle exec vitest",
    "bundle exec eslint .",
    "bin/bundle exec pytest",
    "hatch run pytest",
    "hatch run test:pytest",
    "hatch run -e test pytest",
    "yarn workspace web test",
    "yarn workspace web run test",
    "yarn workspace web vitest run",
    "yarn workspace web lint",
  ])("wrapped runner is a check: %s", (c) => {
    expect(isCheck(c)).toBe(true);
  });

  test.each([
    "docker compose up",
    "docker compose exec db psql -U x",
    "docker exec web ls",
    "docker compose exec web sh -c \"pytest || true\"",
    'docker exec web sh -c "pytest | tail"',
    'docker exec web sh -c "cd /app && pytest"',
    'docker exec web sh -c "pytest; echo done"',
    'docker exec web sh -c "pytest &"',
    "docker exec web sh -c pytest",
    "docker exec --help web pytest",
    "docker compose exec --help web pytest",
    "docker compose --version",
    "docker compose run --entrypoint pytest web",
    "docker compose run --entrypoint=pytest web -x",
    "docker compose --dry-run exec web pytest",
    "docker compose exec --nonsense web pytest",
    "docker run --rm img pytest",
    "podman exec web pytest",
    "bundle install",
    "bundle exec rails server",
    "hatch run lint:style",
    "hatch run test",
    "hatch run --help",
    "yarn workspace web lint --fix",
    "yarn workspace web run lint --fix",
    "yarn workspace web",
    "yarn workspaces foreach run test",
    "yarn workspace web vitest -u",
    "yarn workspace web test -u",
  ])("not a check: %s", (c) => {
    expect(isCheck(c)).toBe(false);
  });

  test("a wrapped check keeps its label and family, without the container option values", () => {
    expect(classifyCommand("docker exec -e TOKEN=sekret web pytest -x").label).toBe("pytest -x");
    expect(classifyCommand("bundle exec vitest run").label).toBe("vitest run");
    expect(checkFamilies("docker compose exec web pytest")).toEqual({ families: ["test"], aggregate: false });
    expect(checkFamilies("yarn workspace web test")).toEqual({ families: ["test"], aggregate: false });
    expect(checkFamilies("yarn workspace web lint")).toEqual({ families: ["lint"], aggregate: false });
    expect(checkFamilies("hatch run pytest")).toEqual({ families: ["test"], aggregate: false });
  });

  test("a masked exit inside the wrapper command line is still unreliable", () => {
    expect(classifyCommand("docker exec web pytest | tail").unreliable).toBe(true);
    expect(classifyCommand('docker exec web sh -c "pytest"').unreliable).toBe(false);
  });

  test("container scope: inner roots kept, workdir and project overrides make it whole", () => {
    expect(checkScope("docker exec web pytest tests/api")).toEqual(["tests/api"]);
    expect(checkScope("docker compose exec web pytest")).toEqual(["."]);
    expect(checkScope("docker exec -w /app web pytest tests/api")).toBeNull();
    expect(checkScope("docker exec --workdir=/app web pytest")).toBeNull();
    expect(checkScope("docker compose exec -w /app web pytest")).toBeNull();
    expect(checkScope("docker compose --project-directory sub exec web pytest")).toBeNull();
    expect(checkScope("docker compose -f sub/c.yml exec web pytest")).toBeNull();
    expect(checkScope("bundle exec vitest run tests/api")).toEqual(["tests/api"]);
    expect(checkScope("hatch run pytest tests/api")).toEqual(["tests/api"]);
  });

  test("a host cd before a container run is not applied to the container command", () => {
    expect(checkScope("cd sub && docker exec web pytest tests/api")).toEqual(["tests/api"]);
    expect(checkScope("cd sub && docker exec web pytest")).toEqual(["."]);
    expect(checkScope("cd sub && docker exec -w /app web pytest")).toBeNull();
    expect(checkScope("cd sub && bundle exec vitest run")).toEqual(["sub"]);
  });

  test("yarn workspace scope stays unplaced", () => {
    expect(checkScope("yarn workspace web test")).toBeNull();
    expect(checkScope("yarn workspace web vitest run")).toBeNull();
    expect(placeCheckScope("yarn workspace web test")).toEqual({ unplaced: ["web"] });
  });
});

describe("check-runners (S-50) phase 2: tox, nox, mocha, playwright, cypress", () => {
  const isCheck = (c: string): boolean => classifyCommand(c).isCheck;

  test.each([
    "tox",
    "tox -e py311",
    "tox run",
    "tox r -e py311",
    "tox run-parallel",
    "tox p",
    "tox -p",
    "tox legacy",
    "tox -- -k foo",
    "nox",
    "nox -s tests",
    "nox --sessions a b",
    "nox -e tests-3.11",
    "mocha",
    "mocha test/unit",
    "npx mocha",
    "pnpm mocha",
    "yarn mocha test/",
    "mocha --reporter spec 'test/**/*.js'",
    "playwright test",
    "npx playwright test",
    "pnpm playwright test",
    "pnpm exec playwright test",
    "yarn playwright test --project=chromium",
    "cypress run",
    "npx cypress run",
    "pnpm cypress run",
    "yarn cypress run --headed",
    "cypress run --browser chrome",
    "docker compose exec web tox",
    "bundle exec mocha",
  ])("runner is a check: %s", (c) => {
    expect(isCheck(c)).toBe(true);
  });

  test.each([
    "echo tox",
    "tox -l",
    "tox --listenvs",
    "tox -a",
    "tox --listenvs-all",
    "tox --showconfig",
    "tox --notest",
    "tox -e py311 --notest",
    "tox --version",
    "tox --help",
    "tox config",
    "tox c",
    "tox list",
    "tox l",
    "tox devenv venv",
    "tox exec -e py311 -- python -V",
    "tox depends",
    "tox quickstart",
    "nox -l",
    "nox --list",
    "nox --list-sessions",
    "nox --json",
    "nox --version",
    "mocha --help",
    "mocha -V",
    "mocha --version",
    "mocha -w",
    "mocha --watch",
    "mocha --list-interfaces",
    "mocha --list-reporters",
    "mocha --dry-run",
    "pnpm mocha -w",
    "playwright install",
    "playwright install-deps",
    "playwright show-report",
    "playwright show-trace trace.zip",
    "playwright codegen",
    "playwright merge-reports",
    "playwright --version",
    "playwright test --list",
    "playwright test --ui",
    "playwright test -u",
    "playwright test --update-snapshots",
    "pnpm playwright install",
    "yarn playwright install",
    "npx playwright install",
    "pnpm playwright test -u",
    "cypress open",
    "cypress verify",
    "cypress install",
    "cypress info",
    "cypress cache list",
    "cypress version",
    "cypress run --help",
    "yarn cypress open",
    "pnpm cypress open",
    "npx cypress open",
  ])("not a check: %s", (c) => {
    expect(isCheck(c)).toBe(false);
  });

  test.each([
    "tox -e py311",
    "nox -s tests",
    "mocha test",
    "pnpm mocha",
    "playwright test",
    "pnpm playwright test",
    "cypress run",
    "yarn cypress run",
  ])("family is test: %s", (c) => {
    expect(checkFamilies(c)).toEqual({ families: ["test"], aggregate: false });
  });

  test.each([
    ["tox -e py311", ["."]],
    ["nox -s tests", ["."]],
    ["mocha", ["."]],
    ["mocha test/unit", ["test/unit"]],
    ['mocha "test/**/*.js"', ["test"]],
    ["mocha --spec test/a.js", ["test/a.js"]],
    ["mocha -r ts-node/register test/a.js", ["test/a.js"]],
    ["pnpm mocha test/unit", ["test/unit"]],
    ["playwright test", ["."]],
    ["playwright test e2e/login.spec.ts", ["e2e"]],
    ["playwright test -c e2e/playwright.config.ts", ["e2e"]],
    ["playwright test login", ["."]],
    ["playwright test --project chromium", ["."]],
    ["pnpm playwright test e2e/a.spec.ts", ["e2e"]],
    ["cypress run", ["."]],
    ["cypress run --project web", ["web"]],
    ['cypress run --spec "cypress/e2e/**/*.cy.ts"', ["cypress/e2e"]],
    ['cypress run -P web --spec "e2e/**/*.cy.js"', ["web/e2e"]],
    ["cypress run --key abc123", ["."]],
    ["cypress run --browser chrome", ["."]],
  ])("scope %s", (c, roots) => {
    expect(checkScope(c)).toEqual(roots);
  });

  test.each([
    ["  py311: FAIL code 1 (2.34 seconds)\n  evaluation failed :( (2.50 seconds)\n", true],
    ["  evaluation failed :( (3.1 seconds)\n", true],
    ["\u001b[31m  py311: FAIL code 2 (1.0 seconds)\u001b[0m\n", true],
    ["nox > Session tests-3.11 failed.\n", true],
    ["  2 failing\n", true],
    ["\u001b[31m  12 failing\u001b[0m\n", true],
    ["  py311: OK (1.2 seconds)\n  congratulations :) (1.3 seconds)\n", false],
    ["  py311: FAIL code 0 (1.0 seconds)\n", false],
    ["note: the evaluation failed earlier in the CI log\n", false],
    ["  0 failing\n  5 passing\n", false],
    ["we saw 2 failing tests yesterday\n", false],
    ["nox > Session tests-3.11 was successful.\n", false],
    ["log: nox > Session lint failed earlier\n", false],
  ])("signal %j", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });

  test("the cypress record key is not shown in the label and is not a path", () => {
    for (const c of ["cypress run --key abc123secret", "cypress run --key=abc123secret", "npx cypress run -k abc123secret --record", "cypress run --record-key abc123secret"]) {
      const label = classifyCommand(c).label;
      expect(label).toContain("cypress run");
      expect(label).not.toContain("abc123secret");
    }
    expect(classifyCommand("pytest -k slow").label).toBe("pytest -k slow");
    expect(checkScope("cypress run -k abc123secret")).toEqual(["."]);
  });
});

describe("check-runners (S-50) phase 3: rspec, mix, swift, ctest, bazel, phpunit", () => {
  const isCheck = (c: string): boolean => classifyCommand(c).isCheck;

  test.each([
    "rspec",
    "rspec spec/models",
    "bundle exec rspec",
    "bin/rspec spec/a_spec.rb:12",
    "docker compose exec web bundle exec rspec",
    "docker exec web sh -c \"bundle exec rspec\"",
    "mix test",
    "mix test test/a_test.exs:10",
    "MIX_ENV=test mix test --trace",
    "swift test",
    "swift test --filter FooTests",
    "swift test --package-path sub",
    "ctest",
    "ctest --test-dir build",
    "ctest -R x -j8 --output-on-failure",
    "bazel test //...",
    "bazelisk test //x:y",
    "bazel --output_base=/tmp/b test //...",
    "phpunit",
    "vendor/bin/phpunit",
    "php vendor/bin/phpunit tests/Unit",
    "phpunit --filter testFoo",
  ])("runner is a check: %s", (c) => {
    expect(isCheck(c)).toBe(true);
  });

  test.each([
    "echo rspec",
    "cat spec.rb",
    "rspec -v",
    "rspec --version",
    "rspec --help",
    "rspec --init",
    "rspec --dry-run",
    "mix test.coverage",
    "mix tests",
    "mix compile",
    "mix deps.get",
    "mix test --help",
    "swift build",
    "swift package resolve",
    "swift test --list-tests",
    "swift test -l",
    "swift test list",
    "swift test --build-tests",
    "swift test --show-codecov-path",
    "swift test --help",
    "ctest -N",
    "ctest --show-only",
    "ctest --show-only=json-v1",
    "ctest --help",
    "ctest --help-command add_test",
    "ctest --version",
    "cmake --build build",
    "bazel build //...",
    "bazel run //x:test",
    "bazel query //...",
    "bazel coverage //...",
    "bazel test --nobuild //...",
    "bazel test --help",
    "bazel --batch test",
    "bazel info",
    "phpunit --list-tests",
    "phpunit --list-suites",
    "phpunit --list-groups",
    "phpunit --list-tests-xml out.xml",
    "phpunit --version",
    "phpunit --help",
    "phpunit --generate-configuration",
    "phpunit --migrate-configuration",
    "phpunit --check-version",
    "vendor/bin/phpunit --list-tests",
    "rake spec",
    "rails test",
    "composer test",
    "pest",
    "php artisan test",
    "docker compose exec web mix compile",
  ])("not a check: %s", (c) => {
    expect(isCheck(c)).toBe(false);
  });

  test.each([
    "rspec",
    "bundle exec rspec",
    "mix test",
    "swift test",
    "ctest",
    "bazel test //...",
    "phpunit",
    "php vendor/bin/phpunit",
  ])("family is test: %s", (c) => {
    expect(checkFamilies(c)).toEqual({ families: ["test"], aggregate: false });
  });

  test.each([
    ["rspec", ["."]],
    ["rspec spec/models spec/a_spec.rb", ["spec/models", "spec/a_spec.rb"]],
    ["rspec spec/a_spec.rb:12", ["spec/a_spec.rb"]],
    ["rspec spec/a_spec.rb[1:2]", ["spec/a_spec.rb"]],
    ["rspec -e foo --format documentation spec/b_spec.rb", ["spec/b_spec.rb"]],
    ["bundle exec rspec spec/models", ["spec/models"]],
    ["mix test", ["."]],
    ["mix test test/a_test.exs:10", ["test/a_test.exs"]],
    ["mix test --only slow test/b", ["test/b"]],
    ["swift test", ["."]],
    ["swift test --filter FooTests", ["."]],
    ["swift test --package-path sub", ["sub"]],
    ["ctest", ["."]],
    ["ctest -R x -j8", ["."]],
    ["ctest --test-dir build", ["build"]],
    ["bazel test //...", ["."]],
    ["bazel test //pkg/...", ["pkg"]],
    ["bazel test //pkg:t -//pkg/slow:t", ["pkg"]],
    ["bazelisk test //a/b:c //d:e", ["a/b", "d"]],
    ["bazel --output_base=/tmp/b test //x/y:z", ["x/y"]],
    ["bazel test @ext//:t", null],
    ["phpunit", ["."]],
    ["phpunit tests/Unit", ["tests/Unit"]],
    ["vendor/bin/phpunit tests/Unit/FooTest.php", ["tests/Unit"]],
    ["php vendor/bin/phpunit -c app/phpunit.xml.dist", ["app"]],
    ["phpunit --filter testFoo", ["."]],
  ])("scope %s", (c, roots) => {
    expect(checkScope(c)).toEqual(roots);
  });

  test("a container run keeps the inner roots; a workdir makes it whole", () => {
    expect(checkScope("docker compose exec web bundle exec rspec spec/models")).toEqual(["spec/models"]);
    expect(checkScope("docker compose exec -w /app web bundle exec rspec spec/models")).toBeNull();
  });

  test.each([
    ["  1) Failure:\n\nFAILURES!\nTests: 5, Assertions: 7, Failures: 1.\n", true],
    ["ERRORS!\nTests: 5, Assertions: 7, Errors: 2.\n", true],
    ["Tests: 5, Assertions: 7, Failures: 1.\n", true],
    ["Tests: 5, Assertions: 7, Failures: 0, Errors: 1.\n", true],
    ["Test Suite 'FooTests' failed at 2026-01-01 10:00:00.000.\n", true],
    ["\u001b[31mTest Suite 'All tests' failed at 2026-01-01 10:00:00.000.\u001b[0m\n", true],
    ["✘ Test run with 3 tests in 1 suite failed after 0.002 seconds with 1 issue.\n", true],
    ["Test run with 3 tests in 1 suite failed after 0.002 seconds with 1 issue.\n", true],
    ["Tests: 5, Assertions: 7, Failures: 0.\n", false],
    ["OK (5 tests, 7 assertions)\n", false],
    ["Tests: 5, Assertions: 7, Skipped: 10.\n", false],
    ["the output said FAILURES! once, long ago\n", false],
    ["Test Suite 'All tests' passed at 2026-01-01 10:00:00.000.\n", false],
    ["✔ Test run with 3 tests in 1 suite passed after 0.001 seconds.\n", false],
    ["see: Test run with 3 tests failed in the CI docs\n", false],
    ["note: Test Suite 'X' failed at earlier\n", false],
  ])("signal %j", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });
});

describe("check-runners (S-50) review round 1", () => {
  const isCheck = (c: string): boolean => classifyCommand(c).isCheck;

  test.each([
    "docker exec -d web pytest",
    "docker exec --detach web pytest",
    "docker compose run -d web pytest",
    "docker compose exec -d web pytest",
    "docker exec -itd web pytest",
    "docker compose run --detach web pytest",
  ])("a detached container run is not a check: %s", (c) => {
    expect(isCheck(c)).toBe(false);
  });

  test.each([
    "playwright test-server",
    "pnpm playwright test-server",
    "cypress run-ct",
  ])("subcommand prefix is not a check: %s", (c) => {
    expect(isCheck(c)).toBe(false);
  });

  test.each([
    ["mocha --parallel test/unit", ["test/unit"]],
    ["mocha --sort test/unit", ["test/unit"]],
    ["mocha -S test/unit", ["test/unit"]],
    ["mocha --diff test/unit", ["test/unit"]],
    ["mix test --color test/a_test.exs", ["test/a_test.exs"]],
    ["swift test --parallel --package-path sub", ["sub"]],
    ["swift test --scratch-path .build-ci", ["."]],
    ["ctest --schedule-random --test-dir build", ["build"]],
    ["phpunit --colors tests/Unit", ["tests/Unit"]],
    ["phpunit --coverage-text tests/Unit", ["tests/Unit"]],
    ["bazel test --config ci //pkg:t", ["pkg"]],
    ["bazel test -c opt //pkg:t", ["pkg"]],
    ["bazel test --test_filter foo -- //pkg:t", ["pkg"]],
    ["playwright test -c e2e/playwright.config.ts e2e/login.spec.ts", ["e2e"]],
    ["docker exec web cd /app && pytest", ["."]],
  ])("scope %s", (c, roots) => {
    expect(checkScope(c)).toEqual(roots);
  });

  test.each([
    ["  2 failing\n", true],
    ["  2 failing\r\n", true],
    ["  1 failing test was skipped\n", false],
    ["✘ Test run with 3 tests in 1 suite failed after 0.002 seconds with 1 issue.\n", true],
    ["Test run with 0 tests failed? no\n", false],
    ["✘ Test run with 3 tests failed to start\n", false],
  ])("signal %j", (output, failing) => {
    expect(findMaskedFailure(output) !== null).toBe(failing);
  });
});
