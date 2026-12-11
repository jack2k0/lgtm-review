import type { SessionAnalysis } from "@lgtm/core";
import { formatText, redactAnalysis } from "./format.js";
import { formatSummary } from "./summary.js";
import { renderExport } from "./export-html.js";

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { createTitler } from "./llm.js";
import { startServer } from "./server.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const cli = join(dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
const PROJECT = "/home/user/project";
const NAME = "zqxuser";

let tmp: string;
let projects: string;

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("node", [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
}

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-cli-redact-")));
  projects = join(tmp, "projects");
  const pd = join(projects, "-home-user-project");
  mkdirSync(pd, { recursive: true });
  const base = { sessionId: "usr-1", cwd: PROJECT, version: "2.0.0" };
  const lines = [
    { ...base, type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: `ask ${NAME} to review the notes` } },
    { ...base, type: "assistant", uuid: "a1", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
  ];
  writeFileSync(join(pd, "usr-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("redacted CLI outputs (S-33)", () => {
  test("--summary replaces the OS user name with <user>", () => {
    const r = run(["--summary", "--projects-dir", projects, "--dir", PROJECT], { USER: NAME, LOGNAME: NAME, USERNAME: NAME });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("ask \\<user\\> to review");
    expect(r.stdout).not.toContain(NAME);
  });

  test("--json shows the repository directory as <repo>; --raw keeps it", () => {
    const red = JSON.parse(run(["--projects-dir", projects, "--dir", PROJECT, "--json"]).stdout) as { dir: string };
    expect(red.dir).toBe("<repo>");
    const raw = JSON.parse(run(["--projects-dir", projects, "--dir", PROJECT, "--json", "--raw"]).stdout) as { dir: string };
    expect(raw.dir).toBe(PROJECT);
    const none = JSON.parse(run(["--projects-dir", projects, "--dir", "/home/user/other", "--json"]).stdout) as { dir: string };
    expect(none.dir).toBe("<repo>");
  });

  test.each(["team@example.com", "password=hunter2secret"])("--json dir is <repo> even when the path contains %s", (part) => {
    const dir = join(tmp, part, "proj");
    mkdirSync(dir, { recursive: true });
    const r = run(["--projects-dir", projects, "--dir", dir, "--json"]);
    expect(r.status, r.stderr).toBe(0);
    expect((JSON.parse(r.stdout) as { dir: string }).dir).toBe("<repo>");
  });
});

describe("symlinked --dir (S-47)", () => {
  let phys = "";
  let logical = "";
  let sprojects = "";
  beforeAll(() => {
    const real = join(tmp, "realroot");
    phys = join(real, "proj");
    mkdirSync(phys, { recursive: true });
    const link = join(tmp, "linkroot");
    symlinkSync(real, link);
    logical = join(link, "proj");
    sprojects = join(tmp, "sprojects");
    const pd = join(sprojects, phys.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(pd, { recursive: true });
    const base = { sessionId: "sym-1", cwd: phys, version: "2.0.0" };
    const lines = [
      { ...base, type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: `look at ${phys}/src/a.ts and ${logical}/src/b.ts` } },
      { ...base, type: "assistant", uuid: "a1", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
    ];
    writeFileSync(join(pd, "sym-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  });

  const clean = (out: string): void => {
    expect(out).not.toContain(phys);
    expect(out).not.toContain(logical);
  };

  test("--list, --json, --summary hide both the physical and the logical path", () => {
    for (const mode of [["--list"], ["--json"], ["--summary"]]) {
      const r = run([...mode, "--projects-dir", sprojects, "--dir", logical]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.replace(/\\/g, ""), mode.join(" ")).toContain("<repo>/src/");
      clean(r.stdout);
    }
  });

  test("--export hides both paths", () => {
    const out = join(tmp, "sym.html");
    const r = run(["--export", "sym-1", "--out", out, "--projects-dir", sprojects, "--dir", logical]);
    expect(r.status, r.stderr).toBe(0);
    const html = readFileSync(out, "utf8");
    expect(html).toContain("&lt;repo&gt;/src/");
    clean(html);
  });
});

describe("ANSI-wrapped secrets in CLI outputs (S-56)", () => {
  const E = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  const TOK = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const PW = "hunter" + "2xyz9";
  const text = [
    `colour ${E}[31m${TOK}${E}[0m end`,
    `split ${TOK.slice(0, 10)}${E}[0m${TOK.slice(10)} end`,
    `link ${E}]8;;http://example.test${BEL}${TOK}${E}]8;;${BEL} end`,
    `password=${E}[1m${PW}${E}[0m end`,
    `ctrl ${TOK.slice(0, 12)}\u0000${TOK.slice(12)} end`,
  ].join("\n");
  let dir: string;
  let proj: string;

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-cli-ansi-")));
    proj = join(dir, "projects");
    const pd = join(proj, "-home-user-project");
    mkdirSync(pd, { recursive: true });
    const base = { sessionId: "ansi-1", cwd: PROJECT, version: "2.0.0" };
    const lines = [
      { ...base, type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: text } },
      { ...base, type: "assistant", uuid: "a1", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
    ];
    writeFileSync(join(pd, "ansi-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const clean = (out: string) => {
    expect(out).not.toContain(TOK.slice(4, 16));
    expect(out).not.toContain(TOK.slice(14, 26));
    expect(out).not.toContain(PW);
  };

  test.each([
    ["--json", ["--json"]],
    ["--summary", ["--summary"]],
    ["--list", ["--list"]],
  ])("%s leaks nothing", (_n, args) => {
    const r = run([...args, "--projects-dir", proj, "--dir", PROJECT], { NO_COLOR: "1" });
    expect(r.status, r.stderr).toBe(0);
    clean(r.stdout);
    expect(r.stdout).toContain("[redacted:");
  });

  test("--raw keeps the escape sequences", () => {
    const r = run(["--json", "--raw", "--projects-dir", proj, "--dir", PROJECT]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("\\u001b[31m");
  });
});

const E = String.fromCharCode(27);
const AWS = "AKIA" + "IOSFODNN7EXAMPLE";
const GH = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const CASES: Array<[string, string, string]> = [
  ["CSI + AWS key", `${E}[${AWS}`, AWS],
  ["charset + AWS key", `${E}(${AWS}`, AWS],
  ["unfinished CSI + GitHub token", `${E}[1;1; ${GH}`, GH],
];

function run8(out: string, secret: string): boolean {
  for (let i = 0; i + 8 <= secret.length; i++) if (out.includes(secret.slice(i, i + 8))) return true;
  return false;
}

function session(text: string): SessionAnalysis {
  return {
    sessionId: "abcdef123456",
    title: text,
    branch: "main",
    startedAt: "2026-01-01T00:00:00Z",
    prompts: [
      {
        index: 0,
        uuid: "u",
        text,
        status: "failing",
        reason: text,
        files: [],
        partial: false,
        timeSplit: { readMs: 0, writeMs: 0, checkMs: 0, fixMs: 0 },
        activeMs: 0,
        headline: "No timing data",
        hints: [],
        recommendation: "read-flagged",
      },
    ],
    warnings: [],
  };
}

describe("CLI outputs redact the raw text before stripping controls (S-56 round 2)", () => {
  describe.each(CASES)("%s", (_n, text, secret) => {
    test("formatText (--list)", () => {
      expect(run8(formatText([session(text)], { color: false, dir: "/x" }), secret)).toBe(false);
    });
    test("redactAnalysis (--json)", () => {
      expect(run8(JSON.stringify(redactAnalysis({ dir: "/x", sessions: [session(text)] })), secret)).toBe(false);
    });
    test("formatSummary", () => {
      expect(run8(formatSummary(session(text), { titles: true, root: "/x", usernames: [] }), secret)).toBe(false);
    });
    test("renderExport", () => {
      const r = renderExport({ analysis: session(text), details: [], diffs: new Map() }, { titles: true, diffs: false, exportedAt: "2026-10-23", redact: { usernames: [], repoDir: "/x" } });
      expect(run8(r.html, secret)).toBe(false);
    });
  });
});

describe("December S-56 acceptance across output boundaries", () => {
  const cases = [
    { label: "Colour row", value: E + "[31m" + AWS + E + "[0m", privateParts: [AWS.slice(4)] },
    { label: "Split row", value: GH.slice(0, 15) + E + "[0m" + GH.slice(15), privateParts: [GH.slice(4, 15), GH.slice(15, 25)] },
    { label: "Link row", value: E + "]8;;https://example.test/HiddenOrchid" + E + "\\" + "public link" + E + "]8;;" + E + "\\", privateParts: ["HiddenOrchid"] },
    { label: "Bracket row", value: 'password: "BracketLarch[BracketSpruce"', privateParts: ["BracketLarch", "BracketSpruce"] },
    { label: "Multiline row", value: 'password: "FirstWillow(\nSecondAspen]"', privateParts: ["FirstWillow", "SecondAspen"] },
  ];
  const sid = "december-corpus";
  let projectRoot: string;
  const text = cases.map(({ label, value }) => `${label} ${value}`);

  beforeAll(() => {
    projectRoot = join(tmp, "december-projects");
    const dir = join(projectRoot, "-home-user-project");
    mkdirSync(dir, { recursive: true });
    const records = text.map((content, index) => JSON.stringify({
      type: "user", uuid: `december-${index}`, sessionId: sid, cwd: PROJECT, gitBranch: "main",
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      message: { role: "user", content },
    }));
    writeFileSync(join(dir, `${sid}.jsonl`), records.join("\n") + "\n");
  });

  function cliOutput(args: string[]): string {
    const result = run([...args, "--dir", PROJECT, "--projects-dir", projectRoot, "--archive-dir", join(tmp, "december-archive")], { NO_COLOR: "1" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  }

  function assertRedacted(output: string): void {
    for (const { label, privateParts } of cases) {
      expect(output).toContain(label);
      for (const part of privateParts) expect(output, label).not.toContain(part);
    }
  }

  test.each(["--list", "--json", "--summary"])("%s contains every public label and hides every private fragment", (mode) => {
    assertRedacted(cliOutput([mode]));
  });

  test("HTML export contains every public label and hides every private fragment", () => {
    const out = join(tmp, "december-export.html");
    cliOutput(["--export", sid, "--out", out]);
    assertRedacted(readFileSync(out, "utf8"));
  });

  test("the opt-in raw JSON retains the prompts and the raw list shows their fragments", () => {
    const raw = JSON.parse(cliOutput(["--json", "--raw"])) as { sessions: SessionAnalysis[] };
    expect(raw.sessions[0]?.prompts.map((prompt) => prompt.text)).toEqual(text);
    const list = cliOutput(["--list", "--raw"]);
    for (const { label, privateParts } of cases) {
      expect(list).toContain(label);
      for (const part of privateParts) expect(list).toContain(part);
    }
  });

  test("the local model receives all five redacted prompts", { timeout: 10_000 }, async () => {
    const bodies: string[] = [];
    const model = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => { body += chunk; });
      req.on("end", () => {
        bodies.push(body);
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Reviewed the fixture" } }] }));
      });
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    try {
      const endpoint = new URL(`http://127.0.0.1:${(model.address() as AddressInfo).port}/v1/chat/completions`);
      const llm = createTitler({ endpoint, model: "fixture", cacheDir: join(tmp, "december-titles") });
      const server = await startServer({ dir: PROJECT, projectsDir: projectRoot, webRoot: join(tmp, "no-web"), llm });
      try {
        const response = await fetch(`${server.origin}/api/sessions/${sid}/titles`, { headers: { "X-Lgtm-Token": server.token } });
        expect(response.status).toBe(200);
        await response.arrayBuffer();
        await llm.settled();
        expect(bodies).toHaveLength(cases.length);
        assertRedacted(bodies.join("\n"));
      } finally {
        await server.close();
      }
    } finally {
      await new Promise<void>((resolve) => model.close(() => resolve()));
    }
  });
});
