import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./coverage-floor.mjs", import.meta.url));
const coreTargets = [
  "packages/core/src/analyze.ts",
  "packages/core/src/parse.ts",
  "packages/core/src/shell-edits.ts",
  "packages/core/src/redact.ts",
];
const cliTarget = "packages/cli/src/security.ts";
const coreReport = "packages/core/coverage/coverage-summary.json";
const cliReport = "packages/cli/coverage/coverage-summary.json";

function branchCounts(covered = 9, total = 10) {
  return { branches: { covered, total, pct: 100 } };
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-coverage-floor-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const core = Object.fromEntries(coreTargets.map((file) => [join(root, file), branchCounts()]));
  const cli = { [cliTarget]: branchCounts() };

  function writeReport(report, contents) {
    const path = join(root, report);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof contents === "string" ? contents : JSON.stringify(contents));
  }

  return {
    root,
    core,
    cli,
    run(options = {}) {
      writeReport(coreReport, options.coreText ?? core);
      if (!options.omitCli) writeReport(cliReport, cli);
      const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
      assert.ifError(result.error);
      return result;
    },
  };
}

test("passes at exactly 9/10 for each checkout target", (t) => {
  const { run } = fixture(t);
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  for (const file of [...coreTargets, cliTarget]) {
    assert.ok(stdout.includes(`${file}: 9/10`), stdout);
  }
});

test("rejects 899/1000 even when the report average and percentage pass", (t) => {
  const { core, root, run } = fixture(t);
  core[join(root, coreTargets[0])] = branchCounts(899, 1000);
  core.total = branchCounts(9999, 10000);
  const { status, stderr } = run();
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/core\/src\/analyze\.ts: 899\/1000/);
});

test("rejects a missing target even with a passing namesake and aggregate", (t) => {
  const { core, root, run } = fixture(t);
  delete core[join(root, coreTargets[0])];
  core["src/analyze.ts"] = branchCounts(10, 10);
  core.total = branchCounts(10, 10);
  const { status, stderr } = run();
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/core\/src\/analyze\.ts: missing/);
});

test("rejects a missing report", (t) => {
  const { run } = fixture(t);
  const { status, stderr } = run({ omitCli: true });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/cli\/coverage\/coverage-summary\.json: cannot read/);
});

test("rejects malformed JSON", (t) => {
  const { run } = fixture(t);
  const { status, stderr } = run({ coreText: "{" });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/core\/coverage\/coverage-summary\.json: invalid JSON/);
});

test("rejects an ambiguous target with multiple keys resolving to the same file", (t) => {
  const { core, run } = fixture(t);
  core[coreTargets[0]] = branchCounts();
  const { status, stderr } = run();
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/core\/src\/analyze\.ts: ambiguous/);
});

for (const [covered, total] of [[0, 0], [-1, 10], [11, 10], [9.5, 10], [9, 10.5], ["9", 10], [9, 9007199254740992]]) {
  test(`rejects invalid counts ${JSON.stringify(covered)}/${total}`, (t) => {
    const { cli, run } = fixture(t);
    cli[cliTarget] = branchCounts(covered, total);
    const { status, stderr } = run();
    assert.equal(status, 1, stderr);
    assert.match(stderr, /packages\/cli\/src\/security\.ts: invalid branch counts/);
  });
}

test("rejects a ratio below 90% even when products round to the same Number", (t) => {
  const { cli, run } = fixture(t);
  cli[cliTarget] = branchCounts(8106479329266891, 9007199254740991);
  const { status, stderr } = run();
  assert.equal(status, 1, stderr);
  assert.match(stderr, /packages\/cli\/src\/security\.ts: 8106479329266891\/9007199254740991/);
});
