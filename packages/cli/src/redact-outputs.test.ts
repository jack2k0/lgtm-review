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
