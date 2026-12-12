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
  const { html } = renderExport(input, { titles: true, diffs: true, exportedAt: "2026-01-01", redact: options });
  return { analysis, input, html };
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
