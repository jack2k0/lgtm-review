import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removedLines, run, tierOf } from "./gate.mjs";

function hasHistory() {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", "21416d7^^{commit}"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("removedLines and test.each table detection", () => {
  test("Case 1: exact sa12 diff shape (rows deleted from test.each table -> 3 removals; fails on old code)", () => {
    const oldContent = `
describe("classifyShellMutation: edits", () => {
  test.each([
    "sed 's/a/b/' x.js",
    "echo hi 2> err.txt",
    "ls 2>&1",
    "ls >&2",
    "ls &> all.txt",
    "cmd > \\"$OUT\\"",
    "echo hi | tee /tmp/out.txt",
  ])("%s", () => {});
});
`.trimStart();

    const diff = `
--- a/packages/core/src/shell-edits.test.ts
+++ b/packages/core/src/shell-edits.test.ts
@@ -4 +3,0 @@
-    "echo hi 2> err.txt",
@@ -7,2 +5,0 @@
-    "ls &> all.txt",
-    "cmd > \\"$OUT\\"",
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, [
      'packages/core/src/shell-edits.test.ts:4: "echo hi 2> err.txt",',
      'packages/core/src/shell-edits.test.ts:7: "ls &> all.txt",',
      'packages/core/src/shell-edits.test.ts:8: "cmd > \\"$OUT\\"",',
    ]);
  });

  test("Case 2: it.each with template-literal table", () => {
    const oldContent = `
it.each\`
  a | b | expected
  1 | 2 | 3
  4 | 5 | 9
\`("adds", () => {});
`.trimStart();

    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -3 +2,0 @@
-  1 | 2 | 3
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, ["test.ts:3: 1 | 2 | 3"]);
  });

  test("Case 3: row moved within the table (0 removals)", () => {
    const oldContent = `
test.each([
  "case-1",
  "case-2",
])("%s", () => {});
`.trimStart();

    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -2,2 +2,2 @@
-  "case-1",
-  "case-2",
+  "case-2",
+  "case-1",
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, []);
  });

  test("Case 4: row edited (counted as removal)", () => {
    const oldContent = `
test.each([
  "case-old",
])("%s", () => {});
`.trimStart();

    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -2 +2 @@
-  "case-old",
+  "case-new",
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, ['test.ts:2: "case-old",']);
  });

  test("Case 5: removed expect( line still counted", () => {
    const oldContent = `
test("something", () => {
  expect(1).toBe(1);
});
`.trimStart();

    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -2 +1,0 @@
-  expect(1).toBe(1);
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, ["test.ts:2: expect(1).toBe(1);"]);
  });

  test("Case 6: removed plain helper line outside any table not counted", () => {
    const oldContent = `
const helper = (x) => x + 1;
test("something", () => {});
`.trimStart();

    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -1 +0,0 @@
-const helper = (x) => x + 1;
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, []);
  });

  test("Case 7: unreadable old file -> fail closed", () => {
    const diff = `
--- a/test.ts
+++ b/test.ts
@@ -1 +0,0 @@
-const helper = (x) => x + 1;
`.trimStart();

    const removed = removedLines(diff, () => null);
    assert.deepEqual(removed, ["test.ts:1: const helper = (x) => x + 1;"]);
  });

  test(
    "Case 8: check against real history on commit 21416d7 (must report the 3 rows)",
    {
      skip:
        !process.env.CI && !hasHistory()
          ? "commit 21416d7 is missing, this looks like a shallow clone, run `git fetch --unshallow` to run this test"
          : false,
    },
    () => {
      const diff = execFileSync(
        "git",
        ["diff", "-U0", "21416d7^", "21416d7", "--", "packages/core/src/shell-edits.test.ts"],
        { encoding: "utf8" }
      );
      const removed = removedLines(diff, (p) =>
        execFileSync("git", ["show", `21416d7^:${p}`], { encoding: "utf8" })
      );
      assert.deepEqual(removed, [
        'packages/core/src/shell-edits.test.ts:81: "echo hi 2> err.txt",',
        'packages/core/src/shell-edits.test.ts:84: "ls &> all.txt",',
        'packages/core/src/shell-edits.test.ts:85: "cmd > \\"$OUT\\"",',
      ]);
    }
  );

  test("F1: .each(cases) with external array is detected; fail closed if unresolved", () => {
    const oldContent = `
const cases = [
  {
    cmd: "a",
    want: 1,
  },
  {
    cmd: "b",
    want: 2,
  },
];
test.each(cases)("t %s", () => {});
`.trimStart();

    const diff = `
--- a/n.test.ts
+++ b/n.test.ts
@@ -6,4 +5,0 @@
-  {
-    cmd: "b",
-    want: 2,
-  },
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, [
      'n.test.ts:6: {',
      'n.test.ts:7: cmd: "b",',
      'n.test.ts:8: want: 2,',
      'n.test.ts:9: },',
    ]);

    // Unresolved external call -> fail closed
    const oldUnresolved = `
test.each(makeCases())("t", () => {});
const helper = 1;
`.trimStart();
    const diffUnresolved = `
--- a/u.test.ts
+++ b/u.test.ts
@@ -2 +1,0 @@
-const helper = 1;
`.trimStart();
    const removedUnresolved = removedLines(diffUnresolved, () => oldUnresolved);
    assert.deepEqual(removedUnresolved, ["u.test.ts:2: const helper = 1;"]);
  });

  test("F2: E3 moves are scoped to the same enclosing unit", () => {
    // Cross-table move: not excused
    const oldTables = `
test.each([
  { cmd: "echo hi", want: 1 },
])("x", () => {});
test.each([
  { cmd: "z", want: 9 },
])("y", () => {});
`.trimStart();

    const diffTables = `
--- a/q.test.ts
+++ b/q.test.ts
@@ -2 +1,0 @@
-  { cmd: "echo hi", want: 1 },
@@ -5,0 +5 @@
+  { cmd: "echo hi", want: 1 },
`.trimStart();

    const removedTables = removedLines(diffTables, () => oldTables);
    assert.deepEqual(removedTables, ['q.test.ts:2: { cmd: "echo hi", want: 1 },']);

    // Cross-test move: not excused
    const oldTests = `
test("a", () => {
  expect(f(1)).toBe(2);
});
test("b", () => {
  const x = 1;
});
`.trimStart();

    const diffTests = `
--- a/r.test.ts
+++ b/r.test.ts
@@ -2 +1,0 @@
-  expect(f(1)).toBe(2);
@@ -5,0 +5 @@
+  expect(f(1)).toBe(2);
`.trimStart();

    const removedTests = removedLines(diffTests, () => oldTests);
    assert.deepEqual(removedTests, ["r.test.ts:2: expect(f(1)).toBe(2);"]);
  });

  test("F3: diff header parse boundary and table comment preservation", () => {
    // Content starting with -- drop must not break diff parsing
    const oldM3 = `
test.each([
  { s: \`
-- drop
\`, w: 1 },
])("x", () => {});
`.trimStart();

    const diffM3 = `
--- a/m3.test.ts
+++ b/m3.test.ts
@@ -3 +2,0 @@
--- drop
`.trimStart();

    const removedM3 = removedLines(diffM3, () => oldM3);
    assert.deepEqual(removedM3, ["m3.test.ts:3: -- drop"]);

    // Comment line inside table template is preserved and not skipped
    const oldP2 = `
test.each([
  { out: \`
// keep
* keep2
\` },
])("y", () => {});
`.trimStart();

    const diffP2 = `
--- a/p2.test.ts
+++ b/p2.test.ts
@@ -3 +2,0 @@
-// keep
`.trimStart();

    const removedP2 = removedLines(diffP2, () => oldP2);
    assert.deepEqual(removedP2, ["p2.test.ts:3: // keep"]);
  });

  test("F4: backslash newline continuation does not drift line counter", () => {
    const oldContent = `
const a = \`1 \\
2\`;
const b = \`3 \\
4\`;
const c = \`5 \\
6\`;
test.each([
  { cmd: "a", want: 1 },
  {
    cmd: "b",
    want: 2,
    extra: 3,
  },
])("x", () => {});
`.trimStart();

    const diff = `
--- a/l3.test.ts
+++ b/l3.test.ts
@@ -9,5 +8,0 @@
-  {
-    cmd: "b",
-    want: 2,
-    extra: 3,
-  },
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, [
      'l3.test.ts:9: {',
      'l3.test.ts:10: cmd: "b",',
      'l3.test.ts:11: want: 2,',
      'l3.test.ts:12: extra: 3,',
      'l3.test.ts:13: },',
    ]);
  });

  test("F5: removed commented expectation // expect(...) is reported", () => {
    const oldContent = `
test("a", () => {
  // expect(f(1)).toBe(2);
  const x = 1;
});
`.trimStart();

    const diff = `
--- a/s.test.ts
+++ b/s.test.ts
@@ -2 +1,0 @@
-  // expect(f(1)).toBe(2);
`.trimStart();

    const removed = removedLines(diff, () => oldContent);
    assert.deepEqual(removed, ["s.test.ts:2: // expect(f(1)).toBe(2);"]);
  });
});

/** Temp repo with a base commit on main; `edit` runs on a change branch; `inspect(dir)` runs after the gate. */
function gateIn(base, edit, argv = ["--base", "main"], inspect = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "gate-cov-"));
  const cwd = process.cwd();
  const sh = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  const put = (rel, text) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  try {
    sh("init", "-q", "-b", "main");
    sh("config", "user.email", "t@t");
    sh("config", "user.name", "t");
    for (const [k, v] of Object.entries(base)) put(k, v);
    sh("add", "-A");
    sh("commit", "-q", "-m", "base");
    sh("checkout", "-q", "-b", "change");
    process.chdir(dir);
    edit({ dir, put, sh });
    let text = "";
    const code = run(argv, process.env, (t) => (text += t));
    inspect(dir);
    return { code, text };
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("gate coverage (S-39)", () => {
  const fx = "packages/core/fixtures/sessions/a.jsonl";
  test("modified existing session fixture is a hard fail", () => {
    const r = gateIn({ [fx]: "{}\n" }, ({ put }) => put(fx, '{"x":1}\n'));
    assert.equal(r.code, 1);
    assert.match(r.text, /FAIL ground-truth.*session fixture/);
  });
  test("deleted existing session fixture is a hard fail", () => {
    const r = gateIn({ [fx]: "{}\n" }, ({ dir }) => rmSync(join(dir, fx)));
    assert.equal(r.code, 1);
    assert.match(r.text, /FAIL ground-truth/);
  });
  test("a new session fixture stays allowed", () => {
    const r = gateIn({ "README.md": "x\n" }, ({ put }) => put(fx, "{}\n"));
    assert.match(r.text, /PASS ground-truth/);
  });
  test("non-ASCII session fixture name is still caught", () => {
    const f = "packages/core/fixtures/sessions/caf\u00e9.jsonl";
    const r = gateIn({ [f]: "{}\n" }, ({ put }) => put(f, '{"x":1}\n'));
    assert.equal(r.code, 1);
    assert.match(r.text, /FAIL ground-truth/);
  });
  test("removed expectation in a non-ASCII test file name is reported", () => {
    const f = "packages/a/src/caf\u00e9.test.ts";
    const r = gateIn({ [f]: 'test("a", () => {\n  expect(1).toBe(1);\n});\n' }, ({ put }) => put(f, 'test("a", () => {\n});\n'));
    assert.equal(r.code, 2);
    assert.match(r.text, /EYES removed-expectations/);
  });
  test("pnpm-workspace.yaml needs deps: yes", () => {
    const r = gateIn({ "pnpm-workspace.yaml": "a: 1\n" }, ({ put }) => put("pnpm-workspace.yaml", "a: 2\n"));
    assert.equal(r.code, 1);
    assert.match(r.text, /FAIL dependencies/);
  });
  test("removed expectation in .mjs, .spec and perf tests is reported", () => {
    for (const f of ["scripts/x.test.mjs", "packages/a/src/y.spec.ts", "scripts/z.perf.test.mjs"]) {
      const r = gateIn({ [f]: 'test("a", () => {\n  assert.equal(1, 1);\n});\n' }, ({ put }) => put(f, 'test("a", () => {\n});\n'));
      assert.equal(r.code, 2, f);
      assert.match(r.text, /EYES removed-expectations/, f);
    }
  });
  test("tiers: new High files, spec/mjs tests Low, gate.test.mjs High", () => {
    for (const f of [
      "packages/cli/src/format.ts",
      "packages/cli/src/map.ts",
      "packages/cli/src/llm.ts",
      "packages/cli/src/paths.ts",
      "packages/core/src/llm-input.ts",
      "packages/core/src/steps.ts",
      "packages/core/src/node/discover.ts",
      "packages/core/src/node/worktrees.ts",
      "scripts/gate.test.mjs",
    ]) assert.equal(tierOf(f), "High", f);
    for (const f of ["packages/a/src/x.spec.ts", "scripts/other.test.mjs"]) assert.equal(tierOf(f), "Low", f);
  });
  test("gate does not rewrite .git/index (git --no-optional-locks)", () => {
    let before;
    let after;
    gateIn(
      { "a.txt": "a\n" },
      ({ dir, put }) => {
        put("b.txt", "b\n");
        execFileSync("git", ["add", "-A"], { cwd: dir });
        execFileSync("git", ["commit", "-q", "-m", "c"], { cwd: dir });
        const t = new Date(Date.now() + 5000); // stale stat cache: a plain `git status` would refresh the index
        utimesSync(join(dir, "b.txt"), t, t);
        before = readFileSync(join(dir, ".git", "index"));
      },
      ["--base", "main", "--merge"],
      (dir) => (after = readFileSync(join(dir, ".git", "index")))
    );
    assert.ok(before.equals(after));
  });
});

describe("gate integrity (S-49)", () => {
  const multilineFile = "packages/core/src/multi.test.ts";
  const gateEdit = (before, after) => gateIn(
    { [multilineFile]: before },
    ({ put }) => put(multilineFile, after),
  );

  test("finds changed multiline expect and matcher arguments by their old lines", () => {
    const before = [
      'test("assertions", () => {',
      "  expect({",
      "    count: sum(1, 2),",
      "  }).toEqual({",
      "    count: 3,",
      "  });",
      "  expect(",
      "    value,",
      "  ).toBe(",
      "    10,",
      "  );",
      "});",
      "",
    ].join("\n");
    for (const [from, to, line] of [
      ["    count: sum(1, 2),", "    count: sum(1, 3),", 3],
      ["    count: 3,", "    count: 4,", 5],
      ["    value,", "    anotherValue,", 8],
      ["    10,\n", "", 10],
    ]) {
      const result = gateEdit(before, before.replace(from, to));
      assert.equal(result.code, 2, from);
      assert.ok(result.text.includes(`${multilineFile}:${line}: ${from.trim()}`), result.text);
    }
    const inserted = gateEdit(before, before.replace("    count: 3,", "    count: 3,\n    other: true,"));
    assert.equal(inserted.code, 2);
    assert.ok(inserted.text.includes(`${multilineFile}:2: expect({`), inserted.text);
  });

  test("keeps unchanged multiline assertions quiet when formatted or moved within one test", () => {
    const before = [
      'test("formatting", () => {',
      '  expect({',
      '    text: "two words",',
      '  }).toEqual({ text: "two words" });',
      '  const other = 1;',
      '});',
      '',
    ].join("\n");
    const formatted = [
      'test("formatting", () => {',
      '  const other = 2;',
      '  expect({ text: "two words", }).toEqual(',
      '    { text: "two words" }',
      '  );',
      '  expect("new assertion").toBe("new assertion");',
      '});',
      '',
    ].join("\n");
    const result = gateEdit(before, formatted);
    assert.equal(result.code, 0, result.text);
  });

  test("does not excuse changed multiline argument lines moved between assertions", () => {
    const before = [
      'test("swapped", () => {',
      '  expect({ first: true }).toEqual({',
      '    result: 1,',
      '  });',
      '  expect({ second: true }).toEqual({',
      '    result: 2,',
      '  });',
      '});',
      '',
    ].join("\n");
    const after = before.replace(/result: ([12]),/g, (_, value) => `result: ${3 - Number(value)},`);
    const result = gateEdit(before, after);
    assert.equal(result.code, 2, result.text);
    assert.ok(result.text.includes(`${multilineFile}:3: result: 1,`), result.text);
    assert.ok(result.text.includes(`${multilineFile}:6: result: 2,`), result.text);
  });

  test("preserves evidence for removed expectations in comments or outside a multiline assertion on the same line", () => {
    const before = [
      'test("mixed", () => {',
      '  expect(',
      '    // expect(1).toBe(1);',
      '    input,',
      '  ).toBe(true); expect(9).toBe(9);',
      '});',
      '',
    ].join("\n");
    const result = gateEdit(before, before.replace('    // expect(1).toBe(1);\n', '').replace(' expect(9).toBe(9);', ''));
    assert.equal(result.code, 2, result.text);
    assert.ok(result.text.includes(`${multilineFile}:3: // expect(1).toBe(1);`), result.text);
    assert.ok(result.text.includes(`${multilineFile}:5: ).toBe(true); expect(9).toBe(9);`), result.text);
  });

  test("reports the old argument when the new assertion scan is incomplete", () => {
    const before = [
      'test("incomplete", () => {',
      '  expect(',
      '    convert(input),',
      '  ).toBe(true);',
      '});',
      '',
    ].join("\n");
    const result = gateEdit(before, before.replace("convert(input),", "convert(input,"));
    assert.equal(result.code, 2, result.text);
    assert.ok(result.text.includes(`${multilineFile}:3: convert(input),`), result.text);
  });

  test("does not excuse intact multiline assertions moved to another parameterized test", () => {
    const assertion = '  expect(\n    value,\n  ).toBe(true);\n';
    for (const testStart of ['test.each([true])(', 'test.each`value\n${true}`(']) {
      const first = `${testStart}"first", (value) => {\n`;
      const second = `${testStart}"second", (value) => {\n`;
      const before = `${first}${assertion}});\n${second}});\n`;
      const after = `${first}});\n${second}${assertion}});\n`;
      const result = gateEdit(before, after);
      assert.equal(result.code, 2, result.text);
      const line = first.split("\n").length;
      assert.ok(result.text.includes(`${multilineFile}:${line}: expect(`), result.text);
    }
  });

  test("sets High on the gate, build, and CLI boundary files without matching neighbors", () => {
    for (const path of [
      "packages/cli/src/cli.ts",
      "packages/cli/src/http.ts",
      "packages/cli/src/open.ts",
      "packages/core/src/diff.ts",
      "packages/cli/tsup.config.ts",
      "pnpm-workspace.yaml",
      "turbo.json",
      "eslint.config.mjs",
      "scripts/gate-ci.mjs",
    ]) {
      assert.equal(tierOf(path), "High", path);
    }
    for (const path of [
      "packages/cli/src/http-client.ts",
      "packages/core/src/diff-utils.ts",
      "packages/core/tsup.config.ts",
      "scripts/gate-ci-examples.mjs",
    ]) {
      assert.equal(tierOf(path), "Medium", path);
    }
    assert.equal(tierOf("packages/cli/src/http.test.ts"), "Low");
    assert.equal(tierOf("docs/turbo.json"), "Low");
  });

  test("lint rejects shell mode, namespace imports, and browser-side builtin access", async () => {
    const { ESLint } = await import("eslint");
    const eslint = new ESLint();
    for (const [filePath, code, message] of [
      ["scripts/example.mjs", "export const options = { shell: true };", "fixed arguments"],
      ["packages/cli/src/example.ts", 'export const options = { "shell": true };', "fixed arguments"],
      ["packages/core/src/node/example.ts", 'import * as child from "node:child_process"; export { child };', "namespace imports"],
      ["packages/cli/src/example.ts", 'import * as child from "child_process"; export { child };', "namespace imports"],
      ["packages/core/src/example.ts", 'export const load = process.getBuiltinModule;', "getBuiltinModule"],
      ["packages/web/src/example.ts", 'export const load = process["getBuiltinModule"];', "getBuiltinModule"],
      ["packages/web/src/example.ts", 'export const load = () => import("node:fs");', "Dynamic import"],
    ]) {
      const [result] = await eslint.lintText(code, { filePath });
      assert.ok(result.messages.some((item) => item.ruleId === "no-restricted-syntax" && item.message.includes(message)), filePath);
    }
    for (const [filePath, code] of [
      ["scripts/example.mjs", 'import { spawn } from "node:child_process"; export { spawn };'],
      ["packages/cli/src/example.ts", 'export const options = { shell: false };'],
      ["packages/core/src/node/example.ts", "export const load = process.getBuiltinModule;"],
      ["packages/core/src/testing/example.ts", "export const load = process.getBuiltinModule;"],
      ["packages/core/src/example.test.ts", "export const load = process.getBuiltinModule;"],
      ["packages/cli/src/example.test.ts", 'import * as child from "node:child_process"; export { child };'],
    ]) {
      const [result] = await eslint.lintText(code, { filePath });
      assert.deepEqual(result.messages, [], filePath);
    }
  });
});

describe("test selection gate (K4)", () => {
  const file = "selection.test.ts";
  const original = 'test("original", () => {});\n';

  function selection(before, after, path = file) {
    return gateIn({ [path]: before }, ({ put }) => put(path, after));
  }

  for (const modifier of ["skip", "only"]) {
    test(`rejects a new test.${modifier} declaration while keeping existing tests intact`, () => {
      const result = selection(original, `${original}test.${modifier}("new", () => {});\n`);
      assert.equal(result.code, 1, result.text);
      assert.match(result.text, /FAIL test-selection: 1 /);
      assert.ok(result.text.includes(`${file}:2: test.${modifier}`), result.text);
      assert.match(result.text, /PASS removed-expectations/);
    });
  }

  test("counts direct chained and parameterized declarations, not table rows", () => {
    const result = gateIn({ "README.md": "synthetic\n" }, ({ put }) => put(file, [
      "it.concurrent /* split chain */",
      '  .skip.each(makeRows([1, 2]))("rows", () => {});',
      'describe.only.shuffle.each`value\n${1}\n${2}`("suite", () => {});',
      'test.skip.concurrent.each(rows)("external rows", () => {});',
      'it.only("focused", () => {});',
    ].join("\n")));
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /FAIL test-selection: 4 /);
    for (const [line, chain] of [[1, "it.concurrent.skip.each"], [3, "describe.only.shuffle.each"], [6, "test.skip.concurrent.each"], [7, "it.only"]]) {
      assert.ok(result.text.includes(`${file}:${line}: ${chain}`), result.text);
    }
  });

  test("ignores data, conditional and runtime guards, and non-registration member references", () => {
    const after = [original, '// test.skip("comment")', '/* describe.only("comment") */',
      `const source = 'it.only("snippet")';`, 'const template = `test.skip("snippet")`;',
      'if (flag) /test.only[(]/.test(source);', 'while (flag) /it.skip[(]/.test(source);',
      'for await (const item of items) /test.only[(]/.test(item);', 'const ratio = left / right; value /= 2;',
      'const candidate = test.skip;', 'const partial = it.only.each(rows);',
      'fixture.test.skip("other object");', 'expect(x).skip();',
      'test.skipIf(flag)("conditional", () => {});', 'it.runIf(flag)("conditional", () => {});',
      'test("runtime", (t) => t.skip());', '',
    ].join("\n");
    const result = gateIn({ [file]: original }, ({ put }) => {
      put(file, after);
      put("snippet.ts", 'test.only("outside test paths", () => {});\n');
    });
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /PASS test-selection/);
  });

  test("scans executable JSX and template expressions and resumes after nested fragments", () => {
    const after = [
      'const identity = <T,>(arg: T) => arg;',
      'type Transform = <T>(arg: T) => T;',
      'const flag = compare<number>(a, b) < 0 && a > b;',
      '<><main data-source="test.skip(1)"><span>it.only(1)</span>',
      '{test.skip("in jsx", () => {})}</main></>;',
      'test.only("after fragment", () => {});',
      'const text = `raw it.skip(1) ${it.only("in template", () => {})}`;', '',
    ].join("\n");
    const result = selection(original, after, "selection.test.tsx");
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /FAIL test-selection: 3 /);
    for (const [line, chain] of [[5, "test.skip"], [6, "test.only"], [7, "it.only"]]) {
      assert.ok(result.text.includes(`selection.test.tsx:${line}: ${chain}`), result.text);
    }
  });

  test("recognizes typed each factories followed by a registration", () => {
    const result = selection(original, original + 'test.skip.each<{value: number}>([{value: 1}])("typed", () => {});\n');
    assert.equal(result.code, 1, result.text);
    assert.ok(result.text.includes(`${file}:2: test.skip.each`), result.text);
  });

  test("distinguishes a defaulted TSX generic from a JSX tag", () => {
    const result = selection(original, original + "const identity = <T = string,>(value: T) => value;\n", "defaulted.test.tsx");
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /PASS test-selection/);
  });

  test("ignores regex text after a function declaration and in a for-of head", () => {
    const after = [original, 'function ordinary() {}', '/describe.only("regex")/.test("text");',
      'for (const m of /it.skip("regex")/.exec("text") ?? []) { void m; }', '',
    ].join("\n");
    const result = selection(original, after);
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /PASS test-selection/);
  });

  for (const [label, separator] of [["CR", "\r"], ["CRLF", "\r\n"], ["U+2028", "\u2028"], ["U+2029", "\u2029"]]) {
    test(`registers a focused test after a ${label} line comment`, () => {
      const result = selection(original, `// baseline comment${separator}test.only("introduced", () => {});${separator}`);
      assert.equal(result.code, 1, result.text);
      assert.ok(result.text.includes(`${file}:2: test.only`), result.text);
    });
  }

  test("preserves a checkout root ending with a space", () => {
    const result = gateIn({ "README.md": "synthetic\n" }, ({ dir }) => {
      const checkout = join(dir, "checkout ");
      mkdirSync(checkout);
      const git = (...args) => execFileSync("git", args, { cwd: checkout, stdio: "ignore" });
      git("init", "-qb", "main");
      git("config", "user.name", "Synthetic test");
      git("config", "user.email", "t@t.example");
      git("commit", "--allow-empty", "-qm", "base");
      writeFileSync(join(checkout, file), 'test.only("introduced", () => {});\n');
      process.chdir(checkout);
    });
    assert.equal(result.code, 1, result.text);
    assert.ok(result.text.includes(`${file}:1: test.only`), result.text);
  });

  test("loads TypeScript only for a comparison with changed tests", () => {
    gateIn({ "README.md": "synthetic\n" }, ({ dir, put }) => {
      const copy = join(dir, ".git", "gate.mjs");
      writeFileSync(copy, readFileSync(new URL("./gate.mjs", import.meta.url)));
      const audit = () => spawnSync(process.execPath, [fs.realpathSync(copy), "--base", "main"], {
        cwd: dir, encoding: "utf8", env: { ...process.env, NODE_PATH: "" },
      });
      put("README.md", "updated\n");
      const docs = audit();
      assert.equal(docs.status, 0, docs.stderr + docs.stdout);
      assert.match(docs.stdout, /result: PASS/);
      put(file, original);
      const tests = audit();
      assert.equal(tests.status, 1, tests.stderr + tests.stdout);
      assert.match(tests.stdout, /FAIL test-selection/);
      assert.match(tests.stdout, /pnpm install --frozen-lockfile --ignore-scripts/);
    });
  });

  test("matches preserved, moved, and removed occurrences but reports a copied declaration", () => {
    const existing = 'test.skip("existing", () => {});\n';
    const shared = 'test.skip("existing", () => useDifferentBody());\n';
    const duplicate = selection(existing + original, existing + original + existing + shared);
    assert.equal(duplicate.code, 1, duplicate.text);
    assert.match(duplicate.text, /FAIL test-selection: 2 /);
    for (const line of [3, 4]) assert.ok(duplicate.text.includes(`${file}:${line}: test.skip`), duplicate.text);
    const moved = gateIn({ [file]: existing, "other.test.ts": shared }, ({ put, dir }) => {
      rmSync(join(dir, file));
      put("other.test.ts", 'test /* preserved */ .skip("existing", () => {});\n');
    });
    assert.equal(moved.code, 0, moved.text);
    assert.match(moved.text, /PASS test-selection/);
    const swapped = selection(existing, existing.replace(".skip", ".only"));
    assert.match(swapped.text, /FAIL test-selection: 1 /);
    assert.ok(swapped.text.includes(`${file}:1: test.only`), swapped.text);
  });

  test("uses the committed candidate rather than unrelated checkout source", () => {
    const result = gateIn({ [file]: original }, ({ put, sh }) => {
      put(file, original + 'test.only("committed", () => {});\n');
      sh("add", file);
      sh("commit", "-qm", "candidate");
      put(file, original);
    }, ["--base", "main", "--head", "HEAD"]);
    assert.equal(result.code, 1, result.text);
    assert.ok(result.text.includes(`${file}:2: test.only`), result.text);
  });

  test("finds a selection beside recoverable ordinary assertion syntax", () => {
    const before = 'test("ordinary", () => {\n  expect(\n    convert(input),\n  ).toBe(true);\n});\n';
    const after = before.replace("convert(input),", "convert(input,") + 'test.only("introduced", () => {});\n';
    const result = selection(before, after);
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /EYES removed-expectations/);
    assert.ok(result.text.includes(`${file}:6: test.only`), result.text);
  });

  test("reports a checkout source read failure as a selection failure", (t) => {
    const open = fs.openSync;
    try {
      const result = gateIn({ [file]: original }, ({ dir, put }) => {
        put(file, original + "// touched\n");
        const selected = join(fs.realpathSync(dir), file);
        t.mock.method(fs, "openSync", (location, ...args) => {
          if (location === selected) throw Object.assign(new Error("synthetic read failure"), { code: "EACCES" });
          return open(location, ...args);
        });
        syncBuiltinESMExports();
      });
      assert.equal(result.code, 1, result.text);
      assert.match(result.text, /FAIL test-selection/);
      assert.ok(result.text.includes(`${file} (after): unreadable test source (EACCES)`), result.text);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  test("fails closed on unreadable selection syntax and non-regular test snapshots", () => {
    for (const committed of [false, true]) {
      for (const kind of ["invalid UTF-8", "non-regular", "incomplete selection", "unsupported lexical region"]) {
        const result = gateIn({ [file]: original }, ({ put, dir, sh }) => {
          if (kind === "invalid UTF-8") put(file, Buffer.from([0xff]));
          else if (kind === "incomplete selection") put(file, 'test.only("unclosed"');
          else if (kind === "unsupported lexical region") put(file, 'const data = `unclosed');
          else {
            put("target.ts", 'describe.only("outside test paths", () => {});\n');
            rmSync(join(dir, file));
            symlinkSync("target.ts", join(dir, file));
          }
          if (committed) {
            sh("add", file);
            sh("commit", "-qm", "candidate");
            rmSync(join(dir, file));
            put(file, original);
          }
        }, committed ? ["--base", "main", "--head", "HEAD"] : ["--base", "main"]);
        assert.equal(result.code, 1, result.text);
        assert.match(result.text, /FAIL test-selection/);
        assert.ok(result.text.includes(`${file} (after): ${kind}`), result.text);
        assert.doesNotMatch(result.text, /describe\.only/);
      }
    }
  });
});

describe("CI gate (S-49)", () => {
  test("keeps each main push in its own CI concurrency group", () => {
    const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
    const concurrency = /^concurrency:\n((?: +[^\n]+\n)+)/m.exec(workflow)?.[1];
    assert.match(concurrency ?? "", /^ {2}group: ci-\$\{\{ github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && github\.run_id \|\| github\.ref \}\}$/m);
    assert.match(concurrency ?? "", /^ {2}cancel-in-progress: true$/m);
  });

  test("separates the dependency audit from check and covers Node 26", () => {
    const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
    assert.doesNotMatch(ci, /pnpm audit/);
    assert.match(ci, /^ {8}node: \[22, 24, 26\]$/m);
    for (const job of ["check", "coverage", "e2e", "other-os"]) {
      assert.match(ci, new RegExp(`^ {2}${job}:$`, "m"));
      assert.doesNotMatch(ci, new RegExp(`^ {2}${job}:\\n {4}name:`, "m"));
    }
    assert.match(ci, /^ {8}os: \[macos-latest\]$/m);

    const audit = readFileSync(new URL("../.github/workflows/audit.yml", import.meta.url), "utf8");
    assert.match(audit, /^ {2}audit:$/m);
    const onBlock = /^on:\n((?: {2}\S[^\n]*\n(?: {4}[^\n]+\n)*)+)/m.exec(audit)?.[1] ?? "";
    assert.deepEqual(
      [...onBlock.matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]),
      ["push", "pull_request", "schedule", "workflow_dispatch"],
    );
    assert.match(onBlock, /^ {2}push:\n {4}branches: \[main, master\]$/m);
    const permissions = /^permissions:\n((?: {2}[^\n]+\n)+)/m.exec(audit)?.[1] ?? "";
    assert.equal(permissions.replace(/\n$/, ""), "  contents: read");
    assert.match(audit, /persist-credentials: false/);
    const used = (text) => [...text.matchAll(/^\s+- uses: ([^\s#]+)/gm)].map((match) => match[1]);
    const ciPins = new Set(used(ci));
    const auditUses = used(audit);
    assert.ok(auditUses.length > 0);
    for (const ref of auditUses) {
      assert.match(ref, /@[0-9a-f]{40}$/, ref);
      assert.ok(ciPins.has(ref), ref);
    }
    assert.match(audit, /pnpm install --frozen-lockfile --ignore-scripts/);
    assert.match(audit, /pnpm audit --audit-level=high/);
    assert.doesNotMatch(audit, /continue-on-error/);
  });

  function history(runCase) {
    const dir = mkdtempSync(join(tmpdir(), "gate-ci-history-"));
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const put = (path, body) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    };
    const head = () => git("rev-parse", "HEAD");
    const save = (subject) => {
      git("add", "-A");
      git("commit", "-qm", subject);
      return head();
    };
    const merge = (id, message = `Merge branch 'change/${id}'`) => {
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", message, `change/${id}`);
      return head();
    };
    const invoke = (name, event, sha = head()) => {
      const file = join(dir, "event.json");
      writeFileSync(file, JSON.stringify(event));
      try {
        return spawnSync(process.execPath, [fileURLToPath(new URL("./gate-ci.mjs", import.meta.url))], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file, GITHUB_SHA: sha },
        });
      } finally {
        rmSync(file);
      }
    };
    const push = (before, after = head()) => invoke("push", { ref: "refs/heads/main", before, after });
    const plan = (id, allow, decisions = "") => put(
      `context/changes/${id}/plan.md`,
      `# plan\n\n\`\`\`gate\nallow: ^context/changes/${id}/\n${allow.map((path) => `allow: ${path}\n`).join("")}${decisions}\n\`\`\`\n`,
    );
    try {
      git("init", "-q", "-b", "main");
      git("config", "user.email", "t@t");
      git("config", "user.name", "Synthetic CI");
      put("README.md", "base\n");
      runCase({ dir, git, put, save, head, merge, invoke, push, plan });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("gates the tested PR merge against the exact event base and committed plan", () => history(
    ({ git, put, save, merge, invoke, plan }) => {
      const originalBase = save("base");
      git("checkout", "-qb", "change/docs");
      plan("docs", ["^docs/pr\\.md$"]);
      put("docs/pr.md", "change\n");
      const source = save("PR notes");
      git("checkout", "-q", "main");
      put("elsewhere.md", "advanced base only\n");
      const base = save("advance main");
      const tested = merge("docs");
      const payload = (baseSha, ref = "change/docs") => ({
        pull_request: { base: { sha: baseSha }, head: { sha: source, ref } },
      });
      const pass = invoke("pull_request", payload(base));
      assert.equal(pass.status, 0, pass.stderr + pass.stdout);
      assert.match(pass.stdout, /^changed files: 2$/m);
      assert.match(pass.stdout, /^- PASS scope:/m);
      assert.match(invoke("pull_request", payload(originalBase)).stderr, /does not match the event parents/);
      assert.match(invoke("pull_request", payload(base, "change/no-plan")).stderr, /no committed plan matches/);
      assert.match(invoke("pull_request", payload(base, "change/invalid_slug")).stderr, /invalid change plan identifier/);
      assert.match(invoke("pull_request", payload(base), source).stderr, /checkout does not match GITHUB_SHA/);
      assert.equal(git("rev-parse", "HEAD"), tested);
      assert.equal(git("status", "--porcelain"), "");
    },
  ));

  test("keeps a PR advisory nonzero", () => history(({ git, put, save, merge, invoke, plan }) => {
    put("scripts/sample.test.mjs", "expect(1).toBe(1);\n");
    const base = save("base");
    git("checkout", "-qb", "change/expectations");
    plan("expectations", ["^scripts/sample\\.test\\.mjs$"]);
    put("scripts/sample.test.mjs", "expect(1).toBeGreaterThan(0);\n");
    const source = save("adjust synthetic check");
    merge("expectations");
    const result = invoke("pull_request", {
      pull_request: { base: { sha: base }, head: { sha: source, ref: "change/expectations" } },
    });
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.match(result.stdout, /^- EYES removed-expectations:/m);
  }));

  test("checks each first-parent range using its own plan before and after archive", () => history(
    ({ dir, git, put, save, merge, push, plan }) => {
      const base = save("base");
      for (const id of ["one", "two"]) {
        git("checkout", "-qb", `change/${id}`);
        plan(id, [`^docs/${id}\\.md$`]);
        put(`docs/${id}.md`, "notes\n");
        save(`document ${id}`);
        merge(id);
      }
      put("docs/independent.md", "no plan required\n");
      save("docs without a plan");
      mkdirSync(join(dir, "context/archive"), { recursive: true });
      git("mv", "context/changes/one", "context/archive/2026-12-02-one");
      save("archive one");
      put("docs/one.md", "updated\n");
      save("docs update\n\nGate-Plan: one");
      const result = push(base);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.equal((result.stdout.match(/^Push range /gm) ?? []).length, 5);
      assert.match(result.stdout, /using context\/changes\/one\/plan.md/);
      assert.match(result.stdout, /using context\/changes\/two\/plan.md/);
      assert.match(result.stdout, /using context\/archive\/2026-12-02-one\/plan.md/);
      assert.equal(git("status", "--porcelain"), "");
    },
  ));

  test("rejects malformed, missing, and non-first-parent push boundaries", () => history(
    ({ git, put, save, push, invoke }) => {
      const base = save("base");
      git("checkout", "-qb", "ordinary");
      put("branch.md", "branch\n");
      const side = save("docs branch");
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", "docs merge", "ordinary");
      assert.match(push(side).stderr, /not on the first-parent chain/);
      assert.match(push("no sha").stderr, /nonzero commit SHA/);
      assert.match(push("e".repeat(40)).stderr, /commit is missing from the checkout/);
      assert.match(push(base, base).stderr, /tested commit does not match push after/);
      assert.match(invoke("push", { ref: "refs/heads/master", before: base, after: base }).stderr, /requires refs\/heads\/main/);
      put("docs/unscoped.md", "notes\n");
      save("bad plan reference\n\nGate-Plan: invalid_slug");
      assert.match(push(base).stderr, /invalid change plan identifier/);
    },
  ));


  test("requires a committed plan for direct changes outside documentation", () => history(
    ({ git, put, save, push, plan }) => {
      const base = save("base");
      put("scripts/synthetic.mjs", "export const sample = 1;\n");
      save("direct code change");
      const missing = push(base);
      assert.equal(missing.status, 1, missing.stderr + missing.stdout);
      assert.match(missing.stderr, /non-documentation direct commit .* requires a Gate-Plan reference/);

      git("commit", "--amend", "-qm", "direct code change\n\nGate-Plan: direct");
      const unresolved = push(base);
      assert.equal(unresolved.status, 1, unresolved.stderr + unresolved.stdout);
      assert.match(unresolved.stderr, /no committed plan matches direct/);

      plan("direct", ["^scripts/synthetic\\.mjs$"]);
      git("add", "context/changes/direct/plan.md");
      git("commit", "--amend", "--no-edit", "-q");
      const accepted = push(base);
      assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);
      assert.match(accepted.stdout, /^- PASS scope:/m);
    },
  ));

  test("requires a committed plan when an ordinary merge changes code", () => history(
    ({ git, put, save, push, plan }) => {
      const base = save("base");
      git("checkout", "-qb", "ordinary");
      put("scripts/synthetic.mjs", "export const sample = 1;\n");
      plan("ordinary", ["^scripts/synthetic\\.mjs$"]);
      save("ordinary branch code change");
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", "ordinary merge", "ordinary");

      const missing = push(base);
      assert.equal(missing.status, 1, missing.stderr + missing.stdout);
      assert.match(missing.stderr, /non-documentation merge commit .* requires a Gate-Plan reference/);

      git("commit", "--amend", "-qm", "ordinary merge\n\nGate-Plan: missing");
      const unresolved = push(base);
      assert.equal(unresolved.status, 1, unresolved.stderr + unresolved.stdout);
      assert.match(unresolved.stderr, /no committed plan matches missing/);

      git("commit", "--amend", "-qm", "ordinary merge\n\nGate-Plan: ordinary");
      const accepted = push(base);
      assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);
      assert.match(accepted.stdout, /^- PASS scope:/m);
    },
  ));

  test("accepts only matching reviewed merge advice with explanations for every advisory", () => history(
    ({ dir, git, put, save, merge, push, plan }) => {
      put("package.json", '{"private":true}\n');
      put("scripts/sample.test.mjs", "expect(1).toBe(1);\n");
      const base = save("base");
      git("checkout", "-qb", "change/receipt");
      plan("receipt", ["^package\\.json$", "^scripts/sample\\.test\\.mjs$", "^README\\.md$"], "deps: yes");
      put("context/changes/receipt/reviews/findings.md", "reviewers: test-a, test-b\nfindings: none\n");
      put("package.json", '{"private":true,"description":"synthetic"}\n');
      put("scripts/sample.test.mjs", "expect(1).toBeGreaterThan(0);\n");
      save("review synthetic changes");
      const script = fileURLToPath(new URL("./gate.mjs", import.meta.url));
      const fixtureBin = join(dir, ".git", "test-bin");
      mkdirSync(fixtureBin);
      writeFileSync(join(fixtureBin, "pnpm"), `#!/usr/bin/env node
process.exitCode = Number(process.argv.slice(2).join(" ") !== "check" || process.env.TURBO_FORCE !== "true");
`, { mode: 0o755 });
      const receipt = spawnSync(process.execPath,
        [script, "--base", "main", "--plan", "context/changes/receipt/plan.md", "--run-check", "--merge"],
        {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, PATH: [fixtureBin, process.env.PATH].filter(Boolean).join(delimiter) },
        },
      );
      assert.equal(receipt.status, 2, receipt.stderr + receipt.stdout);
      const message = (block, notes) => `Merge branch 'change/receipt'\n\nGate:\n${block}\n${notes}\n`;
      const notes = "EYES explained removed-expectations: synthetic regression revised.\nEYES explained dependencies: synthetic manifest revised.";
      merge("receipt", message(receipt.stdout, notes));
      const accepted = push(base);
      assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);
      assert.match(accepted.stdout, /matches the recorded merge review/);
      for (const [block, explanation] of [
        [receipt.stdout, "EYES explained dependencies: one explanation only."],
        [receipt.stdout.replace("expect(1).toBe(1);", "expect(2).toBe(2);"), notes],
        [receipt.stdout.replace("PASS review:", "SKIP review:"), notes],
        [receipt.stdout.replace("PASS check:", "SKIP check:"), notes],
        [receipt.stdout.replace("result: NEEDS-EYES", `${notes}\nresult: NEEDS-EYES`), ""],
      ]) {
        git("commit", "--amend", "-qm", message(block, explanation));
        const failed = push(base);
        assert.equal(failed.status, 2, failed.stderr + failed.stdout);
        assert.match(failed.stdout, /requires matching reviewed merge evidence/);
      }
      put("README.md", "merge-tree override\n");
      git("add", "README.md");
      git("commit", "--amend", "-qm", message(receipt.stdout, notes));
      const differentTree = push(base);
      assert.equal(differentTree.status, 2, differentTree.stderr + differentTree.stdout);
      assert.match(differentTree.stdout, /requires matching reviewed merge evidence/);
    },
  ));

  test("a hard failure takes precedence over an advisory on the main push", () => history(
    ({ git, put, save, push, plan }) => {
      const labels = "packages/core/fixtures/sessions/synthetic.labels.json";
      put(labels, "{}\n");
      put("package.json", '{"private":true}\n');
      const base = save("base");
      plan("both", ["^package\\.json$", "synthetic\\.labels\\.json$"], "deps: yes");
      put(labels, '{"2":"checked"}\n');
      put("package.json", '{"private":true,"description":"synthetic"}\n');
      save("direct change\n\nGate-Plan: both");
      const result = push(base);
      assert.equal(result.status, 1, result.stderr + result.stdout);
      assert.match(result.stdout, /^- FAIL ground-truth:/m);
      assert.match(result.stdout, /^- EYES dependencies:/m);
      assert.doesNotMatch(result.stdout, /matches the recorded merge review/);
      assert.equal(git("status", "--porcelain"), "");
    },
  ));
});
