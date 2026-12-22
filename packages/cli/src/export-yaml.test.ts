import { createAnalyzer, condenseForTitle } from "@lgtm/core";
import { expect, test } from "vitest";
import { buildExportInput } from "./export.js";
import { renderExport } from "./export-html.js";
import { formatText, redactAnalysis } from "./format.js";
import { formatSummary } from "./summary.js";

const CWD = "/home/user/project";
const SID = "99999999-9999-4999-8999-999999999999";
const PATH = CWD + "/config.yaml";
const OLD = "h7pQ2s";
const NEW = "v8mR3k";
const SHARED = "u6wN4t";
const options = { usernames: [], repoDir: CWD };

function analyzeEdit(prompt: string, patches: string[][]) {
  const analyzer = createAnalyzer({ detail: true, sessionId: SID, file: "yaml-export.jsonl" });
  const entries = [
    { type: "user", message: { role: "user", content: prompt } },
    { type: "assistant", message: { role: "assistant", content: [{
      type: "tool_use", id: "edit", name: "Edit",
      input: {
        file_path: PATH,
        old_string: patches[0]?.filter((row) => row[0] !== "+").map((row) => row.slice(1)).join("\n"),
        new_string: patches[0]?.filter((row) => row[0] !== "-").map((row) => row.slice(1)).join("\n"),
      },
    }] } },
    {
      type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "edit", content: "ok" }] },
      toolUseResult: {
        filePath: PATH,
        structuredPatch: patches.map((lines, index) => ({ oldStart: index * 20 + 1, newStart: index * 20 + 1, lines })),
      },
    },
  ];
  for (const [i, entry] of entries.entries()) {
    analyzer.push(JSON.stringify({
      uuid: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      sessionId: SID, cwd: CWD, gitBranch: "main",
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      ...entry,
    }));
  }
  const analysis = analyzer.finish();
  const { input } = buildExportInput(analysis, analyzer, { diffs: true });
  const { html, redactions } = renderExport(input, { titles: true, diffs: true, exportedAt: "2026-01-01", redact: options });
  return { analysis, input, html, redactions };
}

function expectHidden(out: string, secret: string) {
  expect(out.includes(secret), "complete synthetic secret").toBe(false);
  expect(out.includes(secret.slice(2)), "synthetic secret suffix").toBe(false);
}

test("Edit export redacts YAML on each side while preserving diff rows and hunk boundaries", () => {
  const patches = [
    [" credentials:", "-  password:", "+  secret_key:", `-    ${OLD}`, `+    ${NEW}`, "   retries: 3"],
    ["-password:", "+display:", `   ${SHARED}`, "+timeout: 4", "+password:"],
    ["   visible-scalar", "-mode: old", "+mode: new"],
  ];
  const { input, html } = analyzeEdit("Update credentials.", patches);

  expect([...input.diffs.values()].flat()[0]?.hunks.map((h) => h.lines.length)).toEqual([6, 5, 3]);
  for (const secret of [OLD, NEW, SHARED]) expectHidden(html, secret);
  expect(html).toContain("3 hunks +6 -4");
  expect(html.match(/class="dl dl-hunk"/g)).toHaveLength(3);
  expect(html.match(/class="dl dl-(?:add|del|ctx)"/g)).toHaveLength(14);
  expect(html).toContain('class="dl dl-del"><span class="dp">-</span>    [redacted:secret]');
  expect(html).toContain('class="dl dl-add"><span class="dp">+</span>    [redacted:secret]');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>  [redacted:secret]');
  for (const ordinary of ["  retries: 3", "timeout: 4", "  visible-scalar", "mode: old", "mode: new"]) {
    expect(html).toContain(ordinary);
  }
});

test("redacted text outputs hide the same short YAML shape", () => {
  const { analysis, input, html } = analyzeEdit(`Update credentials.\npassword:\n  ${NEW}\nmode: safe`, [
    [" password:", `+  ${NEW}`, " mode: safe"],
  ]);
  const outputs = [
    html,
    formatSummary(analysis, { titles: true, root: CWD, usernames: [] }),
    formatText([analysis], { color: false, dir: CWD, redact: options }),
    JSON.stringify(redactAnalysis({ dir: CWD, sessions: [analysis] }, options)),
    JSON.stringify(condenseForTitle(analysis.prompts[0]!, input.details[0] ?? null, options)),
  ];
  for (const output of outputs) {
    expectHidden(output, NEW);
    expect(output).toContain("Update credentials.");
  }
});

test("an ambiguous row suppresses its projection and keeps the other side aligned", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    "-password:", `-  ${OLD}\nannotation: embedded`, "+display: enabled", " mode: safe",
  ], ["+retries: 3"]]);
  expectHidden(html, OLD);
  expect(html).toContain('class="dl dl-del"><span class="dp">-</span>[redacted]');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>[redacted]');
  expect(html).toContain("display: enabled");
  expect(html).toContain("retries: 3");
  expect(html.match(/class="dl dl-(?:add|del|ctx)"/g)).toHaveLength(5);
});

test.each([
  ["continued scalar", ["+password:", `+  ${OLD}`, `+    ${NEW}`]],
  ["after a blank row", ["+password:", "+", `+  ${NEW}`]],
  ["after a comment", ["+password:", "+  # hint", `+  ${NEW}`]],
  ["after an inline comment", ["+password: # hint", `+  ${NEW}`]],
])("Edit export redacts a short YAML value %s", (_, patch) => {
  const { html } = analyzeEdit("Update credentials.", [[...patch, " mode: safe"], ["+  ordinary"]]);
  expectHidden(html, NEW);
  expectHidden(html, OLD);
  expect(html).toContain("mode: safe");
  expect(html).toContain("  ordinary");
  expect(html.match(/class="dl dl-(?:add|del|ctx)"/g)).toHaveLength(patch.length + 2);
});

test("Edit export counts a redaction in context once, with an unrelated edit in the same hunk", () => {
  const patches = [[" password:", `   ${SHARED}`, "-mode: strict", "+mode: safe"]];
  const visible = analyzeEdit("Update credentials.", patches);
  const control = analyzeEdit("Update credentials.", [[" display:", "   ordinary", "-mode: strict", "+mode: safe"]]);
  expectHidden(visible.html, SHARED);
  expect(visible.redactions - control.redactions).toBe(1);
});

test("Edit export preserves whole-hunk protection for a credential shape split across sides", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    "-machine example.test", " login deploy", `+password ${NEW}`,
  ]]);
  expectHidden(html, NEW);
  expect(html).toContain("password [redacted:secret]");
});

test("added ordinary YAML text does not inherit a removed password key", () => {
  const { html } = analyzeEdit("Move credential settings.", [[
    "-password:", "+  ordinary", `-  ${OLD}`, " mode: safe",
  ]]);
  expectHidden(html, OLD);
  expect(html).toContain("  ordinary");
  expect(html).toContain("mode: safe");
});

test("literal tildes inside secrets do not cancel displayed redactions", () => {
  const hidden = analyzeEdit("Update credentials.", [["+password=hunt~er", " mode: safe"]]);
  const control = analyzeEdit("Update credentials.", [["+display=public", " mode: safe"]]);
  expect(hidden.html).toContain("password=[redacted:secret]");
  expect(hidden.redactions - control.redactions).toBe(1);
});

test("Edit export redacts a YAML block list under a secret key", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    " passwords:",
    `-  - ${OLD}`,
    `+  - ${NEW}`,
    `   - ${SHARED}`,
    "  retries: 3",
  ]]);
  for (const secret of [OLD, NEW, SHARED]) expectHidden(html, secret);
  expect(html).toContain("retries: 3");
  expect(html).toContain('class="dl dl-del"><span class="dp">-</span>  - [redacted:secret]');
  expect(html).toContain('class="dl dl-add"><span class="dp">+</span>  - [redacted:secret]');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>  - [redacted:secret]');
});

test("Edit export redacts a YAML flow list under a secret key", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    `-passwords: [${OLD}, ${SHARED}]`,
    `+passwords: [${NEW}, ${SHARED}]`,
    " retries: 3",
  ]]);
  for (const secret of [OLD, NEW, SHARED]) expectHidden(html, secret);
  expect(html).toContain("retries: 3");
  expect(html).toContain("passwords: [[redacted:secret], [redacted:secret]]");
});

test("Edit export redacts a JS array under a password key with line comments", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    " const passwords = [",
    "   // staging",
    `-  "${OLD}",`,
    `+  "${NEW}",`,
    "   // staging",
    `   "${SHARED}"`,
    " ]",
    " retries: 3",
  ]]);
  for (const secret of [OLD, NEW, SHARED]) expectHidden(html, secret);
  expect(html).toContain("retries: 3");
  expect(html).toContain("// staging");
  expect(html).toContain('class="dl dl-del"><span class="dp">-</span>  &quot;[redacted:secret]&quot;,');
  expect(html).toContain('class="dl dl-add"><span class="dp">+</span>  &quot;[redacted:secret]&quot;,');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>  &quot;[redacted:secret]&quot;');
});

test("Edit export redacts a multi-line JSON array under a secret key", () => {
  const { html } = analyzeEdit("Update credentials.", [[
    ' "passwords": [',
    `-  "${OLD}",`,
    `+  "${NEW}",`,
    `   "${SHARED}"`,
    " ]",
    " retries: 3",
  ]]);
  for (const secret of [OLD, NEW, SHARED]) expectHidden(html, secret);
  expect(html).toContain("retries: 3");
  expect(html).toContain('class="dl dl-del"><span class="dp">-</span>  &quot;[redacted:secret]&quot;,');
  expect(html).toContain('class="dl dl-add"><span class="dp">+</span>  &quot;[redacted:secret]&quot;,');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>  &quot;[redacted:secret]&quot;');
});


test("YAML punctuation stays private in each version and in text outputs", () => {
  const oldSuffix = "w3hD6r";
  const newSuffix = "y4jF9n";
  const prompt = ["Update credentials.", "password:", "  ---", "  ...", "  ~~~" + NEW, "  " + newSuffix, "mode: safe"].join("\r\n");
  const { analysis, input, html } = analyzeEdit(prompt, [
    [
      " password:", "-  ---", "+  ...", "-  # before the old suffix", "+", `-  ~~~${OLD}`, `+  ~~~${NEW}`,
      `-  [${oldSuffix}`, `+  key: ${newSuffix}`, " mode: safe", " ...", " ---",
    ],
    ["+  display: next-hunk"],
  ]);
  const outputs = [
    html,
    formatSummary(analysis, { titles: true, root: CWD, usernames: [] }),
    formatText([analysis], { color: false, dir: CWD, redact: options }),
    JSON.stringify(redactAnalysis({ dir: CWD, sessions: [analysis] }, options)),
    JSON.stringify(condenseForTitle(analysis.prompts[0]!, input.details[0] ?? null, options)),
  ];
  for (const output of outputs) {
    for (const secret of [OLD, NEW, oldSuffix, newSuffix]) expectHidden(output, secret);
    expect(output).toContain("Update credentials.");
  }
  expect(html.match(/class="dl dl-del"><span class="dp">-<\/span> {2}\[redacted:secret\]/g)).toHaveLength(3);
  expect(html.match(/class="dl dl-add"><span class="dp">\+<\/span> {2}\[redacted:secret\]/g)).toHaveLength(3);
  expect(html.match(/class="dl dl-(?:add|del|ctx)"/g)).toHaveLength(13);
  for (const ordinary of ["  # before the old suffix", "mode: safe", "display: next-hunk"]) {
    expect(html).toContain(ordinary);
  }
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>...');
  expect(html).toContain('class="dl dl-ctx"><span class="dp"> </span>---');
});
