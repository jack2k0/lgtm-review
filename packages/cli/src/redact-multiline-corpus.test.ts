import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Analysis, buildBeats, condenseForTitle } from "@lgtm/core";
import { analyzeFileDetail } from "@lgtm/core/node";
import { buildExportInput } from "./export.js";
import { renderExport } from "./export-html.js";
import { formatText, redactAnalysis } from "./format.js";
import { formatSummary } from "./summary.js";

/**
 * Multi-line shapes through `--summary`, `--list`, `--json`, HTML export, LLM input and play captions (S-46 / research §5).
 * Secrets are assembled from fragments (fixture secret scan). Every YAML list item is asserted (Phase 4).
 */
const PROJECT = "/home/user/project";
const SID = "99999999-9999-4999-8999-999999999999";
const MIN_LEAK = 8;

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const B64URL = ALNUM + "-_";

function body(n: number, seed: number, alphabet = ALNUM): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    s += alphabet[(x >>> 8) % alphabet.length];
  }
  return "7" + s.slice(1, n - 1) + "Q";
}

const V = body(12, 21);
const V2 = body(12, 22);
const pemLine = body(64, 90, B64URL);
const pem = ["-----BEGIN " + "RSA PRIVATE KEY-----", pemLine, "-----END " + "RSA PRIVATE KEY-----"].join("\n");

type Shape = {
  name: string;
  text: string;
  secrets: string[];
  /** `--json` keeps a line break when pass 1 already finds the secrets (fail closed). */
  keepBreaks: boolean;
};

const SHAPES: Shape[] = [
  { name: "API_TOKEN next line", text: `API_TOKEN=\n${V}`, secrets: [V], keepBreaks: true },
  { name: "client_secret next line", text: `client_secret:\n${V}`, secrets: [V], keepBreaks: true },
  { name: "yaml list 2 quoted api_keys", text: `api_keys:\n  - "${V}"\n  - "${V2}"`, secrets: [V, V2], keepBreaks: true },
  { name: "yaml list 3 bare password", text: `password:\n  - ${V}\n  - ${V2}\n  - ${body(12, 23)}`, secrets: [V, V2, body(12, 23)], keepBreaks: true },
  { name: "yaml list 2 quoted password", text: `password:\n  - "${V}"\n  - "${V2}"`, secrets: [V, V2], keepBreaks: true },
  {
    name: "password table",
    text: `| user | password |\n|---|---|\n| alice | ${V} |\n| bob | ${V2} |`,
    secrets: [V, V2],
    keepBreaks: true,
  },
  {
    name: "api_key table",
    text: `| name | api_key |\n|---|---|\n| svc | ${V} |\n| job | ${V2} |`,
    secrets: [V, V2],
    keepBreaks: true,
  },
  { name: "yaml list tokens", text: `tokens:\n  - ${V}\n  - ${V2}`, secrets: [V, V2], keepBreaks: true },
  { name: "vertical tab password", text: `password:\v${V}`, secrets: [V], keepBreaks: false },
  { name: "PEM block", text: pem, secrets: [pemLine], keepBreaks: true },
  { name: "netrc across lines", text: `machine example.test\nlogin deploy\npassword ${V}`, secrets: [V], keepBreaks: true },
  { name: "Authorization Bearer next line", text: `Authorization:\nBearer ${V}`, secrets: [V], keepBreaks: true },
  { name: "pretty JSON password", text: `"password":\n"${V}"`, secrets: [V], keepBreaks: false },
  { name: "flag password next line", text: `--password\n${V}`, secrets: [V], keepBreaks: false },
  { name: "env-file lines", text: `API_TOKEN=${V}\nDB_PASSWORD=${V2}`, secrets: [V, V2], keepBreaks: true },
  {
    name: "heredoc YAML bash",
    text: `cat <<EOF\napi_keys:\n  - ${V}\nEOF`,
    secrets: [V],
    keepBreaks: true,
  },
  { name: "yaml block scalar password |", text: `password: |\n  ${V}\n  ${V2}`, secrets: [V, V2], keepBreaks: true },
  { name: "yaml block scalar secret_key >-", text: `secret_key: >-\n  ${V}\nnext: 1`, secrets: [V], keepBreaks: true },
  { name: "yaml block scalar after blank line", text: `client_secret: |\n\n  ${V}`, secrets: [V], keepBreaks: true },
];

const rec = (type: string, n: number, message: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type,
    uuid: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    sessionId: SID,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + n * 1000).toISOString(),
    cwd: PROJECT,
    gitBranch: "main",
    version: "2.1.0",
    message,
    ...extra,
  });
const user = (n: number, content: unknown) => rec("user", n, { role: "user", content });
const use = (n: number, id: string, name: string, input: unknown) =>
  rec("assistant", n, { role: "assistant", content: [{ type: "tool_use", id, name, input }] });
const result = (n: number, id: string, content: string, extra: Record<string, unknown> = {}, isError = false) =>
  rec("user", n, { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, extra);

function sessionLines(shape: Shape, tag: string): string[] {
  const text = shape.text;
  const slash = `<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>${text}</command-args>`;
  const heredoc = `cat <<EOF\n${text}\nEOF`;
  const check = `pnpm test -- <<EOF\n${text}\nEOF`;
  return [
    user(1, `first ${tag}\n${text}`),
    use(2, `${tag}-g0`, "Grep", { description: text }),
    result(3, `${tag}-g0`, "ok"),
    user(4, `later ${tag}\n${text}`),
    user(5, slash),
    use(6, `${tag}-b0`, "Bash", { command: heredoc }),
    result(7, `${tag}-b0`, "ok"),
    use(8, `${tag}-a0`, "Agent", { description: text, prompt: "x" }),
    result(9, `${tag}-a0`, "done"),
    use(10, `${tag}-w0`, "Write", { file_path: `${PROJECT}/src/${tag}.ts`, content: "x\n" }),
    result(
      11,
      `${tag}-w0`,
      "ok",
      {
        toolUseResult: {
          type: "create",
          filePath: `${PROJECT}/src/${tag}.ts`,
          content: "x\n",
          structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ["+x"] }],
        },
      },
    ),
    use(12, `${tag}-c0`, "Bash", { command: check }),
    result(13, `${tag}-c0`, `Exit code 1\n${text}`, {}, true),
  ];
}

function leaks(text: string, secret: string): string[] {
  const found: string[] = [];
  for (let n = MIN_LEAK; n <= secret.length; n++) if (text.includes(secret.slice(0, n))) found.push(secret.slice(0, n));
  return found;
}

type Rendered = {
  summaryOn: string;
  summaryOff: string;
  list: string;
  jsonText: string;
  jsonObj: Analysis;
  html: string;
  llm: string[];
  play: string[];
};

const EMPTY_MAP = { nodes: [] as never[], edges: [] as never[] };

let tmp = "";
const rendered = new Map<string, Rendered>();

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "lgtm-redact-ml-corpus-"));
  await Promise.all(
    SHAPES.map(async (shape, i) => {
      const tag = `s${i}`;
      const file = join(tmp, `${tag}.jsonl`);
      writeFileSync(file, sessionLines(shape, tag).join("\n") + "\n");
      const { analysis, analyzer } = await analyzeFileDetail(file, { sessionId: SID, file: `${tag}.jsonl` });
      const summaryOn = formatSummary(analysis, { titles: true, root: PROJECT, usernames: [] });
      const summaryOff = formatSummary(analysis, { titles: false, root: PROJECT, usernames: [] });
      const list = formatText([analysis], { color: false, dir: PROJECT, redact: { usernames: [], repoDir: PROJECT } });
      const jsonObj = redactAnalysis({ dir: PROJECT, sessions: [analysis] }, { usernames: [], repoDir: PROJECT });
      const jsonText = JSON.stringify(jsonObj, null, 2);
      const { input } = buildExportInput(analysis, analyzer, { diffs: true });
      const html = renderExport(input, {
        titles: true,
        diffs: true,
        exportedAt: "2026-01-01",
        redact: { usernames: [], repoDir: PROJECT },
        diffsCapped: false,
      }).html;
      const details = analyzer.details();
      const llm = analysis.prompts.map((p) =>
        condenseForTitle(p, details.find((d) => d.index === p.index) ?? null, { usernames: [], repoDir: PROJECT }),
      );
      const play = details.flatMap((d) => buildBeats({ steps: d.steps, diffs: new Map(), map: EMPTY_MAP }).beats.map((b) => b.text));
      rendered.set(shape.name, { summaryOn, summaryOff, list, jsonText, jsonObj, html, llm, play });
    }),
  );
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("multi-line redaction corpus (S-46)", () => {
  test("every shape was analysed", () => {
    expect(rendered.size).toBe(SHAPES.length);
    for (const shape of SHAPES) {
      const r = rendered.get(shape.name)!;
      expect(r.summaryOn.length).toBeGreaterThan(20);
      expect(r.html.length).toBeGreaterThan(100);
    }
  });

  test("positive control: outputs contain a redaction placeholder", () => {
    for (const shape of SHAPES) {
      const r = rendered.get(shape.name)!;
      const blob = [r.summaryOn, r.list, r.jsonText, r.html, ...r.llm].join("\n");
      expect(blob, shape.name).toContain("[redacted");
    }
  });

  test("redactAnalysis is idempotent", () => {
    for (const shape of SHAPES) {
      const r = rendered.get(shape.name)!;
      const again = redactAnalysis(r.jsonObj, { usernames: [], repoDir: PROJECT });
      expect(JSON.stringify(again), shape.name).toBe(JSON.stringify(r.jsonObj));
    }
  });

  test.each(SHAPES)("no secret survives $name", (shape) => {
    const r = rendered.get(shape.name)!;
    const outputs: Array<[string, string]> = [
      ["summaryOn", r.summaryOn],
      ["summaryOff", r.summaryOff],
      ["list", r.list],
      ["json", r.jsonText],
      ["html", r.html],
      ...r.llm.map((s, i) => [`llm-${i}`, s] as [string, string]),
      ...r.play.map((s, i) => [`play-${i}`, s] as [string, string]),
    ];
    for (const secret of shape.secrets) {
      for (const [label, out] of outputs) {
        expect({ shape: shape.name, label, leaks: leaks(out, secret) }).toEqual({ shape: shape.name, label, leaks: [] });
      }
    }
    expect(() => Analysis.parse(r.jsonObj)).not.toThrow();
  });

  test.each(SHAPES.filter((s) => s.keepBreaks))("--json keeps newlines for $name", (shape) => {
    const r = rendered.get(shape.name)!;
    const promptText = r.jsonObj.sessions[0]?.prompts[0]?.text ?? "";
    expect(promptText, shape.name).toMatch(/[\r\n\u2028\u2029]/);
  });

  test("a heredoc command in --json keeps its newlines", () => {
    const r = rendered.get("heredoc YAML bash")!;
    const text = r.jsonObj.sessions[0]?.prompts[0]?.text ?? "";
    expect(text).toContain("<<EOF");
    expect(text).toMatch(/[\r\n\u2028\u2029]/);
    expect(leaks(r.jsonText, V)).toEqual([]);
  });

  test(`pretty JSON "password":\\n"V" in --json is still redacted`, () => {
    const r = rendered.get("pretty JSON password")!;
    expect(leaks(r.jsonText, V)).toEqual([]);
    expect(r.jsonText).toContain("[redacted");
  });
});
