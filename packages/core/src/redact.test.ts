import { describe, expect, test } from "vitest";
import { isEnvFilePath, redact } from "./redact.js";
import { redactRules } from "./redact.js";
import { cutForDisplay, cutPath, trimPartialSecret } from "./redact.js";
import { redactThenFlat } from "./redact.js";
import { redactKeepBreaks } from "./redact.js";
import { PROMPT_TEXT_MAX, parseLines } from "./parse.js";
import { prompt, toolUse } from "./testing/records.js";

// Every secret below is assembled at test time from fragments and a deterministic pseudo-random body, so that no file
// of the repository contains a complete realistic secret (fixture secret scan, push protection).

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const B64URL = ALNUM + "-_";
const UPPER_DIGIT = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const HEXCH = "0123456789abcdef";

/** Deterministic body of `n` characters out of `alphabet` (LCG, seed-dependent, always contains a digit and a letter). */
function body(n: number, seed: number, alphabet = ALNUM): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    s += alphabet[(x >>> 8) % alphabet.length];
  }
  // guarantee at least one digit and one letter at fixed positions
  return "7" + s.slice(1, n - 1) + "Q";
}

interface Sample {
  name: string;
  text: string;
  /** Substrings that must not survive. */
  secrets: string[];
  kind?: string;
}

function sample(name: string, secret: string, wrap: (s: string) => string, kind?: string, extra: string[] = []): Sample {
  const base = { name, text: wrap(secret), secrets: [secret, ...extra] };
  // Without a kind the key is left out instead of being set to `undefined`.
  return kind === undefined ? base : { ...base, kind };
}

const id = (s: string): string => s;
const b = (n: number, seed: number, alphabet?: string): string => body(n, seed, alphabet);
/** Lowercase-only body (for a bearer token with no digits or uppercase letters). */
const lower = (n: number, seed: number): string => body(n, seed, "abcdefghijklmnopqrstuvwxyz").toLowerCase().replace(/[^a-z]/g, "q");

// Example UUID used as an npm automation token; not a real credential.
const NPM_UUID = "123e4567-e89b-12d3-a456-426614174000";

const POSITIVES: Sample[] = [
  // vendor tokens
  sample("anthropic key", "sk-" + "ant-" + "api03-" + b(60, 1, B64URL), id, "anthropic-key"),
  sample("anthropic key in sentence", "sk-" + "ant-" + b(30, 2), (s) => `use ${s} for the call`, "anthropic-key"),
  sample("openai key", "sk-" + b(48, 3), id, "openai-key"),
  sample("openai project key", "sk-" + "proj-" + b(60, 4, B64URL), id, "openai-key"),
  sample("github pat classic", "gh" + "p_" + b(36, 5), id, "github-token"),
  sample("github oauth", "gh" + "o_" + b(36, 6), id, "github-token"),
  sample("github server", "gh" + "s_" + b(36, 7), id, "github-token"),
  sample("github fine-grained", "github" + "_pat_" + b(22, 8) + "_" + b(40, 9), id, "github-token"),
  sample("gitlab token", "gl" + "pat-" + b(24, 10, B64URL), id, "gitlab-token"),
  sample("npm token", "np" + "m_" + b(36, 11), id, "npm-token"),
  sample("huggingface token", "h" + "f_" + b(34, 12, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"), id, "huggingface-token"),
  sample("sendgrid key", "S" + "G." + b(22, 13, B64URL) + "." + b(43, 14, B64URL), id, "sendgrid-key"),
  sample("aws access key id", "AK" + "IA" + b(16, 15, UPPER_DIGIT), (s) => `aws_access_key_id ${s}`, "aws-key-id"),
  sample("aws temp key id", "AS" + "IA" + b(16, 16, UPPER_DIGIT), (s) => `key ${s}.`, "aws-key-id"),
  sample("google api key", "AI" + "za" + b(35, 17, B64URL), (s) => `?key=${s}&x=1`, "google-key"),
  sample("google oauth", "ya" + "29." + b(60, 18, B64URL), id, "google-oauth"),
  sample("slack bot", "xo" + "xb-" + "1234567890-" + b(24, 19), id, "slack-token"),
  sample("slack user", "xo" + "xp-" + "1234567890-" + b(24, 20), id, "slack-token"),
  sample("slack app", "xa" + "pp-1-" + b(30, 21, B64URL), id, "slack-token"),
  sample("stripe live", "sk" + "_live_" + b(24, 22), id, "stripe-key"),
  sample("stripe restricted", "rk" + "_live_" + b(24, 23), id, "stripe-key"),
  sample("stripe test", "sk" + "_test_" + b(24, 24), id, "stripe-key"),
  sample("jwt", "ey" + "J" + b(30, 25, B64URL) + "." + "ey" + "J" + b(50, 26, B64URL) + "." + b(43, 27, B64URL), (s) => `token in log: ${s}`, "jwt"),
  sample("jwt unsigned", "ey" + "J" + b(20, 28, B64URL) + "." + b(30, 29, B64URL) + ".", id, "jwt"),
  // headers
  sample("authorization bearer", b(40, 30, B64URL), (s) => `Authorization: Bearer ${s}`, "auth-header"),
  sample("authorization basic", "dXNlcjpwYXNz" + b(12, 31), (s) => `authorization: Basic ${s}`, "auth-header"),
  sample("authorization token scheme", b(30, 32), (s) => `Authorization: token ${s}`, "auth-header"),
  sample("authorization json", b(34, 33, B64URL), (s) => `"Authorization": "Bearer ${s}"`, "auth-header"),
  sample("bearer standalone", b(32, 34, B64URL), (s) => `curl with Bearer ${s} done`, "bearer"),
  sample("x-api-key header", b(30, 35), (s) => `curl -H "x-api-key: ${s}" https://example.test`),
  sample("api-key header (azure)", b(32, 36, HEXCH), (s) => `api-key: ${s}`),
  sample("set-cookie session", b(32, 37), (s) => `Set-Cookie: session_id=${s}; Path=/; HttpOnly`, "cookie"),
  sample("cookie header", b(24, 38), (s) => `Cookie: theme=dark; auth_token=${s}; lang=en`, "cookie"),
  sample("cookie sid", b(20, 39), (s) => `cookie: connect.sid=${s}`, "cookie"),
  // urls
  sample("url credentials postgres", "s3" + "cr3t" + b(10, 40), (s) => `postgres://admin:${s}@db.example.test:5432/app`, "url-credentials"),
  sample("url credentials https", "p4" + "ssw0rd" + b(6, 41), (s) => `git clone https://bob:${s}@example.test/repo.git`, "url-credentials"),
  sample("url credentials mongodb+srv", b(14, 42), (s) => `mongodb+srv://svc:${s}@cluster0.example.test/db`, "url-credentials"),
  // assignments
  sample("env style token", b(30, 43), (s) => `GITHUB_TOKEN=${s}`, "secret"),
  sample("export api key", b(30, 44), (s) => `export OPENAI_API_KEY=${s}`, "secret"),
  sample("export anthropic key name", b(30, 45), (s) => `ANTHROPIC_API_KEY="${s}"`, "secret"),
  sample("password colon", "hunter2" + b(6, 46), (s) => `password: ${s}`, "secret"),
  sample("password quoted", "Tr0ub4dor&" + "3x", (s) => `password = "${s}"`, "secret"),
  sample("json secret", b(26, 47), (s) => `{"client_secret": "${s}"}`, "secret"),
  sample("json access_token", b(26, 48), (s) => `{"access_token":"${s}","expires_in":3600}`, "secret"),
  sample("auth_token", b(26, 49), (s) => `auth_token=${s}`, "secret"),
  sample("api-token", b(26, 50), (s) => `api-token: ${s}`, "secret"),
  sample("apikey camel", b(26, 51), (s) => `const cfg = { apiKey: '${s}' }`, "secret"),
  sample("private_key assignment", b(26, 52), (s) => `private_key=${s}`, "secret"),
  sample("credentials yaml", b(26, 53), (s) => `credentials: ${s}`, "secret"),
  sample("passwd", "pa" + "ss" + b(8, 54), (s) => `DB_PASSWD=${s}`, "secret"),
  sample("aws secret assignment", b(40, 55, B64URL), (s) => `aws_secret_access_key = ${s}`, "secret"),
  sample("aws secret with slashes", "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCY" + b(8, 56), (s) => `aws_secret_access_key=${s}`, "secret"),
  sample("assignment inside a quoted value of a harmless key", "ab&" + b(10, 70), (s) => `x = "PASSWORD=${s}"`, "secret"),
  sample("assignment inside a single-quoted value", b(26, 71), (s) => `cmd: 'GITHUB_TOKEN=${s} node run.js'`, "secret"),
  sample("assignment inside an unquoted value", b(26, 72), (s) => `env=API_KEY=${s}`, "secret"),
  sample("password with ampersand", "ab&" + b(10, 57), (s) => `PASSWORD=${s}`, "secret"),
  sample("url query token", b(24, 58), (s) => `GET /cb?access_token=${s}&state=1`, "secret"),
  sample("cli flag", b(24, 59), (s) => `deploy --token ${s} --env prod`, "secret"),
  sample("cli flag quoted", "my pass" + b(8, 60), (s) => `login --password "${s}"`, "secret"),
  sample("cli flag single quoted", "my pass" + b(8, 60), (s) => `login --password '${s}'`, "secret"),
  sample("cli flag equals", b(24, 61), (s) => `tool --api-key=${s}`, "secret"),
  sample("azure account key", b(44, 62, ALNUM) + "==", (s) => `DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${s};EndpointSuffix=core`, "azure-key", []),
  sample("x-api-key lowercase json", b(28, 63), (s) => `{"x-api-key": "${s}"}`, "secret"),
  // review 2026-10-26 (S-06 F3-F7, F9-F11)
  sample("slack client xoxc", "xo" + "xc-" + "123456789012-1234567890123-" + b(24, 90), (s) => `excerpt ${s}`, "slack-token"),
  sample("slack xoxd", "xo" + "xd-" + "123456789012-1234567890123-" + b(24, 91), id, "slack-token"),
  sample("slack rotated xoxe.xoxp", "xo" + "xe.xo" + "xp-1-" + b(40, 92), id, "slack-token"),
  sample("stripe webhook secret", "wh" + "sec_" + b(28, 93), (s) => `signing ${s}`, "stripe-webhook"),
  sample("stripe key name", b(28, 94), (s) => `STRIPE_KEY=${s}`, "secret"),
  sample("url credentials empty user", "S3" + "cret" + b(8, 95), (s) => `redis://:${s}@127.0.0.1:6379/0`, "url-credentials"),
  sample("url credentials slash in password", b(10, 96) + "/" + b(10, 97), (s) => `https://admin:${s}@127.0.0.1:5432/app`, "url-credentials"),
  sample("url credentials at in password", "p" + "@ss" + b(8, 98), (s) => `postgres://admin:${s}@db.example.test/app`, "url-credentials"),
  sample("authorization lowercase bearer", lower(26, 99), (s) => `Authorization: Bearer ${s}`, "auth-header"),
  sample("authorization bot", b(24, 100) + "." + b(26, 101), (s) => `Authorization: Bot ${s}`, "auth-header"),
  sample("authorization digest response", b(32, 102, HEXCH), (s) => `Authorization: Digest username="admin", realm="x", nonce="abc123", response="${s}"`, "auth-header"),
  sample("npm authToken uuid", NPM_UUID, (s) => `//registry.npmjs.org/:_authToken=${s}`, "secret"),
  sample("long quoted passphrase", "correct horse battery staple " + b(30, 103), (s) => `password = "${s}"`, "secret"),
  sample("short cli flag value", "hun" + "ter2", (s) => `pytest -q --password ${s}`, "secret"),
  sample("json escaped quotes", b(16, 104), (s) => `{\\"password\\": \\"${s}\\"}`, "secret"),
  sample("json unicode quotes", b(16, 105), (s) => `{\\u0022api_key\\u0022: \\u0022${s}\\u0022}`, "secret"),
  sample("json escaped underscore", "gh" + "p\\u005f" + b(36, 106), id, undefined, ["gh" + "p_" + b(36, 106)]),
  // entropy with context
  sample("hex with context", b(40, 64, HEXCH), (s) => `the token is ${s}`, "secret"),
  sample("hex64 with context", b(64, 65, HEXCH), (s) => `secret: ${s}`, "secret"),
  sample("mixed with context", b(24, 66), (s) => `my api key is ${s} ok`, "secret"),
  // entropy without context
  sample("long random free", b(48, 67), (s) => `the value ${s} appeared`, "high-entropy"),
  sample("long random base64", b(44, 68, ALNUM + "+/"), (s) => `blob ${s}==`, "high-entropy"),
  sample("long random in quotes", b(52, 69, B64URL), (s) => `x = "${s}"`, "high-entropy"),
  // review 2026-10-30 (redact-coverage)
  sample("db pass", "hun" + "ter2secret", (s) => `DB_PASS=${s}`, "secret"),
  sample("mysql pwd", "hun" + "ter2xyz", (s) => `MYSQL_PWD=${s}`, "secret"),
  sample("pwd assignment", "hun" + "ter2xyz", (s) => `pwd=${s}`, "secret"),
  sample("passphrase", "correct" + "horse", (s) => `passphrase=${s}`, "secret"),
  sample("access key", "ab" + "cd1234efgh", (s) => `ACCESS_KEY=${s}`, "secret"),
  sample("auth key", "ab" + "cd1234efgh", (s) => `AUTH_KEY=${s}`, "secret"),
  sample("short password", "ab" + "c12", (s) => `password=${s}`, "secret"),
  sample("pass flag", "hun" + "ter2xyz", (s) => `--pass ${s}`, "secret"),
  sample("mysql attached pass", "hun" + "ter2xyz", (s) => `mysql -u root -p${s}`, "secret"),
  sample("sshpass flag", "hun" + "ter2xyz", (s) => `sshpass -p ${s} ssh x`, "secret"),
  sample("curl user pass", "hun" + "ter2xyz", (s) => `curl -u bob:${s} https://x.io`, "secret"),
  sample("xai key", "xai-" + b(35, 110), id, "xai-key"),
  sample("groq key", "gsk_" + b(35, 111), id, "groq-key"),
  sample("digitalocean token", "dop_v1_" + b(40, 112, HEXCH), id, "digitalocean-token"),
  sample("slack webhook", "https://hooks.slack.com/services/T000/B000/" + b(24, 113), id, "slack-webhook"),
  // review 2026-10-30 (round 1 fixes)
  sample("curl partial quotes pass", "hun" + "ter2xyz", (s) => `curl -u bob:'${s}' x`, "secret"),
  sample("curl partial quotes user single", "hun" + "ter2xyz", (s) => `curl -u 'bob':${s} x`, "secret"),
  sample("curl partial quotes user double", "hun" + "ter2xyz", (s) => `curl -u "bob":${s} x`, "secret"),
  sample("curl combined flags su", "hun" + "ter2xyz", (s) => `curl -su bob:${s} x`, "secret"),
  sample("curl combined flags fsSu", "hun" + "ter2xyz", (s) => `curl -fsSu bob:${s} x`, "secret"),
  sample("mysql escaped quotes", "hun" + "ter2xyz", (s) => `mysql -p\\"${s}\\"`, "secret"),
  sample("sshpass escaped quotes", "hun" + "ter2xyz", (s) => `sshpass -p \\"${s}\\" ssh x`, "secret"),
  sample("sshpass flag after verbose", "hun" + "ter2xyz", (s) => `sshpass -v -p ${s} ssh x`, "secret"),
];

describe("redact: token and next-line scans", () => {
  test.each([
    ["SendGrid", "S" + "G." + b(22, 111) + "." + b(32, 112), "sendgrid-key"],
    ["Google OAuth", "ya" + "29." + b(32, 113), "google-oauth"],
  ])("redacts a %s token among escaped and unescaped lines", (_family, token, kind) => {
    const ordinary = String.raw`label \"still quoted\"`;
    const nearMiss = "SGx and ya29x are ordinary text";
    const input = [ordinary, String.raw`{\"password\": \"hunter2 words\"}`, token, nearMiss].join("\n");
    const result = redact(input);
    expect(result).toEqual({
      text: [ordinary, '{"password": "[redacted:secret]"}', `[redacted:${kind}]`, nearMiss].join("\n"),
      count: 2,
    });
    expect(redact(result.text)).toEqual({ text: result.text, count: 0 });
  });

  test.each([":\n", "=\t\n", ": ''\t\r\n", '= "" \t\r\n'])("redacts a next-line value after %j", (suffix) => {
    const head = "password" + suffix;
    const result = redact(head + b(12, 114));
    expect(result).toEqual({ text: head + "[redacted:secret]", count: 1 });
    expect(redact(result.text)).toEqual({ text: result.text, count: 0 });
  });
});

describe("redact: positive samples", () => {
  test("corpus size", () => {
    expect(POSITIVES.length).toBeGreaterThanOrEqual(50);
  });

  test.each(POSITIVES.map((s) => [s.name, s] as const))("%s", (_name, s) => {
    const r = redact(s.text);
    for (const secret of s.secrets) expect(r.text, `leaked: ${r.text}`).not.toContain(secret);
    expect(r.count).toBeGreaterThanOrEqual(1);
    expect(r.text).toContain("[redacted");
    if (s.kind) expect(r.text).toContain(`[redacted:${s.kind}]`);
  });

  test("secrets mixed into prose keep the surrounding text", () => {
    const tok = "gh" + "p_" + b(36, 70);
    const r = redact(`before ${tok} after`);
    expect(r.text).toBe("before [redacted:github-token] after");
    expect(r.count).toBe(1);
  });

  test("a literal ampersand in a secret is redacted completely (redact runs before HTML escaping)", () => {
    const pw = "ab&cd" + b(8, 71) + "&amp;x&lt";
    const r = redact(`PASSWORD=${pw} next`);
    expect(r.text).toBe("PASSWORD=[redacted:secret] next");
    expect(redact(`&lt;script&gt; &amp; text`).text).toBe("&lt;script&gt; &amp; text");
  });

  test("count is the total number of replacements", () => {
    const a = "gh" + "p_" + b(36, 72);
    const c = "sk-" + b(40, 73);
    expect(redact(`${a} and ${c} and /home/zed/x and bob@example.test`).count).toBe(4);
  });

  test("env file mode redacts every value", () => {
    const text = ["# comment", "FOO=bar", "export DB_HOST=localhost", "+NEW=value1", "EMPTY=", "TOKEN=[redacted:secret]"].join("\n");
    const r = redact(text, { envFile: true });
    expect(r.text).toBe(
      ["# comment", "FOO=[redacted:env-value]", "export DB_HOST=[redacted:env-value]", "+NEW=[redacted:env-value]", "EMPTY=", "TOKEN=[redacted:secret]"].join("\n"),
    );
    expect(r.count).toBe(3);
    expect(redact("FOO=bar").text).toBe("FOO=bar");
  });

  test("isEnvFilePath", () => {
    for (const p of [".env", "a/b/.env.local", ".env.production", "C:\\x\\.env", "prod.env"]) expect(isEnvFilePath(p), p).toBe(true);
    for (const p of ["environment.ts", "src/env.ts", "a/.envrc", "README.md"]) expect(isEnvFilePath(p), p).toBe(false);
  });

  test("PWD as working directory behaves as on main", () => {
    expect(redact("PWD=/home/u/app").text).toBe("PWD=~/app");
  });
});

const NEGATIVES: [string, string][] = [
  ["relative path", "packages/core/src/redact.ts"],
  ["long relative path", "packages/web/src/components/ReviewTable/ReviewTableRow.test.tsx"],
  ["absolute path", "/usr/local/lib/node_modules/typescript/lib/typescript.js"],
  ["deep path with digits", "/var/lib/app/releases/20260101123000/current/public"],
  ["node_modules path", "node_modules/.pnpm/vitest@4.1.12/node_modules/vitest/dist/index.js"],
  ["uuid", "session 3f2b8c1e-9d4a-4b7e-8a61-2c5d7e9f0a1b started"],
  ["uuid upper", "id=3F2B8C1E-9D4A-4B7E-8A61-2C5D7E9F0A1B"],
  ["uuid with token word", "token 3f2b8c1e-9d4a-4b7e-8a61-2c5d7e9f0a1b"],
  ["git sha 40", "commit 2a4c48b0f3c1d5e6a7b8c9d0e1f2a3b4c5d6e7f8"],
  ["git sha in diff header", "index 2a4c48b0f3c1d5e6a7b8c9d0e1f2a3b4c5d6e7f8..f8f6d1f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6 100644"],
  ["sha256 hex", "sha256 " + "a".repeat(8) + "0123456789abcdef".repeat(3) + "01234567"],
  ["short sha", "git show 582605b"],
  ["data url png", "data:image/png;base64," + body(200, 80, ALNUM + "+/") + "=="],
  ["data url in css", "url(data:image/svg+xml;base64," + body(120, 81, ALNUM + "+/") + ")"],
  ["sri integrity", "integrity sha512-" + body(86, 82, ALNUM + "+/") + "=="],
  ["plain prose", "The quick brown fox jumps over the lazy dog and then rests by the river."],
  ["prose about tokens", "We count input tokens and output tokens, the token limit is generous."],
  ["max_tokens", "max_tokens: 4096"],
  ["token_count", "token_count = 12345"],
  ["tokenizer", "tokenizer: gpt-bpe-merge-table"],
  ["password type", "password: string;"],
  ["token variable", "const token = parseToken(header);"],
  ["secret from env", "secret: process.env.APP_SECRET,"],
  ["token from object", "token = req.headers.authorization"],
  ["password placeholder", "password: <your-password>"],
  ["template var", "TOKEN=${{ secrets.GITHUB_TOKEN }}"],
  ["shell subst", "API_KEY=$(cat ~/.key)"],
  ["env reference", "api_key: ANTHROPIC_API_KEY"],
  ["long snake identifier", "this_is_a_very_long_snake_case_identifier_name_for_a_helper_function_1"],
  ["long camel identifier", "createSessionAnalyzerWithCustomCheckPatternsAndTimingOptions2"],
  ["long kebab name", "my-very-long-kebab-case-package-name-for-the-monorepo-workspace-2"],
  ["package@version", "react@18.2.0.beta and lodash@4.17.21"],
  ["scoped package", "@babel/plugin-transform-runtime-and-other-things-long"],
  ["url without credentials", "https://example.test/a/b/c?x=1&y=2#frag"],
  ["url port", "http://localhost:3000/api/health"],
  ["ssh git remote", "git@github.com:owner/repo.git"],
  ["version string", "v1.2.3-beta.4+build.5678"],
  ["iso timestamp", "2026-10-23T12:34:56.789Z"],
  ["hex color", "color: #ff00aa; background: #0f0f0f"],
  ["short hex without context", "id 0123456789abcdef"],
  ["tool use id", "toolu_01A2B3c4D5e6F7g8H9i0J1k2"],
  ["markdown table", "| status | checked |\n| ------ | ------- |"],
  ["sk dash in word", "task-runner and risk-assessment-for-the-quarterly-review-process"],
  ["cookie harmless", "Cookie: theme=dark; lang=en"],
  ["authorization prose", "Authorization: required for this endpoint"],
  ["bearer prose", "Bearer token authentication is described below"],
  ["key value short", "token: abc"],
  ["masked value", 'password: "********"'],
  ["empty value", 'password = ""'],
  ["path-like with slashes", "src/components/features/session/analysis/summary-panel"],
  ["rtl and unicode", "Zażółć gęślą jaźń — 日本語のテキスト"],
  ["code with colon", "const x: Record<string, number> = { a: 1 };"],
  ["private key mention", "rotate the private key regularly"],
  ["relative home mention", "~/projects/app/src/index.ts"],
  ["compass assignment", "compass=northwest1"],
  ["bypass assignment", "bypass=enabled123"],
  ["pwd command alone", "pwd"],
  ["subshell pwd", "cd $(pwd)"],
  ["curl -u without colon", "curl -u bob https://x.io"],
  ["mysql -p without password", "mysql -p"],
  ["mysql uppercase port", "mysql -P3306 -h x"],
  ["sshpass ssh port", "sshpass -e ssh x -p 22"],
  ["sshpass -f ssh port", "sshpass -f file ssh -p 2222 host"],
  ["pwd srv directory", "pwd: /srv"],
];

describe("redact: negative samples", () => {
  test("corpus size", () => {
    expect(NEGATIVES.length).toBeGreaterThanOrEqual(30);
  });

  test.each(NEGATIVES)("%s", (_name, text) => {
    expect(redact(text)).toEqual({ text, count: 0 });
  });

  test("hex with context is redacted, without context it is not", () => {
    const h = body(40, 83, HEXCH);
    expect(redact(`commit ${h}`).text).toBe(`commit ${h}`);
    expect(redact(`secret = ${h}`).text).not.toContain(h);
  });

  test("uuid is not redacted next to a secret word, only as the value of a secret key", () => {
    const u = "3f2b8c1e-9d4a-4b7e-8a61-2c5d7e9f0a1b";
    expect(redact(`api key ${u}`).text).toContain(u);
    expect(redact(`request_id=${u}`).text).toContain(u);
    // npm automation tokens and some client secrets are UUIDs (review 2026-10-26, F7)
    expect(redact(`secret: ${u}`).text).not.toContain(u);
  });

  test("escaped code keeps its backslashes when it hides no secret", () => {
    const code = 'const s = "say \\"hi\\"" + "\\u0041";';
    expect(redact(code)).toEqual({ text: code, count: 0 });
  });

  test("short or prose-like auth values stay", () => {
    for (const text of ["Bearer authentication-required-header is described", "pytest --password abc", "Authorization: Bearer"]) {
      expect(redact(text).text).toBe(text);
    }
  });

  test("data url payload is never redacted", () => {
    const d = "data:image/png;base64," + body(300, 84, ALNUM + "+/");
    expect(redact(`<img src="${d}">`).text).toBe(`<img src="${d}">`);
  });
});

describe("redact: PEM blocks", () => {
  const key = (n: number) => ["-----BEGIN " + "RSA PRIVATE KEY-----", ...Array.from({ length: n }, (_, i) => body(64, 90 + i, B64URL)), "-----END " + "RSA PRIVATE KEY-----"].join("\n");

  test("whole block, line count preserved", () => {
    const k = key(5);
    const r = redact(`before\n${k}\nafter`);
    expect(r.text.split("\n").length).toBe(`before\n${k}\nafter`.split("\n").length);
    expect(r.text.startsWith("before\n[redacted:private-key]\n[redacted]")).toBe(true);
    expect(r.text.endsWith("\nafter")).toBe(true);
    expect(r.text).not.toContain("BEGIN");
    expect(r.count).toBe(1);
  });

  test("block at the very start and very end", () => {
    const k = key(2);
    expect(redact(k).text.split("\n")).toEqual(["[redacted:private-key]", "[redacted]", "[redacted]", "[redacted]"]);
    expect(redact(`x ${k}`).text.startsWith("x [redacted:private-key]")).toBe(true);
  });

  test("diff-prefixed lines stay one block", () => {
    const k = key(3)
      .split("\n")
      .map((l) => "+" + l)
      .join("\n");
    const r = redact(k);
    expect(r.text).not.toContain("BEGIN");
    expect(r.text).not.toContain(body(64, 90, B64URL));
    expect(r.text.split("\n").length).toBe(k.split("\n").length);
  });

  test("multiple blocks", () => {
    const r = redact(`${key(1)}\nmiddle\n${key(2)}`);
    expect(r.count).toBe(2);
    expect(r.text).toContain("\nmiddle\n");
    expect(r.text).not.toContain("BEGIN");
  });

  test("unterminated BEGIN redacts to the end of the text", () => {
    const text = "intro\n-----BEGIN " + "OPENSSH PRIVATE KEY-----\n" + body(64, 95, B64URL) + "\nmore text";
    const r = redact(text);
    expect(r.text).toBe("intro\n[redacted:private-key]\n[redacted]\n[redacted]");
    expect(r.count).toBe(1);
  });

  test("header split across the text is not a block; footer without header is untouched", () => {
    expect(redact("-----BEGIN " + "\nRSA PRIVATE KEY-----").count).toBe(0);
    expect(redact("-----END " + "RSA PRIVATE KEY-----").text).toBe("-----END " + "RSA PRIVATE KEY-----");
  });

  test("non private labels use the pem kind", () => {
    const r = redact("-----BEGIN " + "CERTIFICATE-----\nAAAA\n-----END " + "CERTIFICATE-----");
    expect(r.text.startsWith("[redacted:pem]")).toBe(true);
  });

  test("terminator farther than 100 KB: redacted to the end", () => {
    const text = "-----BEGIN " + "PRIVATE KEY-----\n" + "A".repeat(150_000) + "\n-----END " + "PRIVATE KEY-----\ntail";
    expect(redact(text).text).toBe("[redacted:private-key]\n[redacted]\n[redacted]\n[redacted]");
  });
});

describe("redact: quoted cookie values", () => {
  // Secret value assembled at test time, as everywhere in this file.
  const sv = "7" + b(14, 120) + "Q";
  const rows: [string, string][] = [
    [`Cookie: session="${sv}"`, `Cookie: session=[redacted:cookie]`],
    [`Cookie: session=\\"${sv}\\"`, `Cookie: session=[redacted:cookie]`],
    [`Cookie: session='${sv}'; theme=dark`, `Cookie: session=[redacted:cookie]; theme=dark`],
    [`Cookie: theme="dark"; auth="${sv}"; lang=en`, `Cookie: theme="dark"; auth=[redacted:cookie]; lang=en`],
    [`Cookie: session="a;b c"; theme=dark`, `Cookie: session=[redacted:cookie]; theme=dark`],
    [`Cookie: session="${sv}`, `Cookie: session=[redacted:cookie]`],
    [`{"Cookie":"session=${sv}; theme=dark","x":"y"}`, `{"Cookie":"session=[redacted:cookie]; theme=dark","x":"y"}`],
    [`{"Cookie": "session=${sv}"}`, `{"Cookie": "session=[redacted:cookie]"}`],
    [`curl -H "Cookie: session=${sv}" http://x`, `curl -H "Cookie: session=[redacted:cookie]" http://x`],
    [`curl -H 'Cookie: theme=dark; sid=${sv}' http://x`, `curl -H 'Cookie: theme=dark; sid=[redacted:cookie]' http://x`],
    [`Cookie: session=${"z".repeat(5000)}`, `Cookie: session=[redacted:cookie]`],
  ];

  test.each(rows.map(([input, expected], i) => [`row ${i + 1}`, input, expected] as const))(
    "%s hides the secret and is idempotent",
    (_name, input, expected) => {
      const r = redact(input);
      expect(r.text).toBe(expected);
      expect(r.count).toBeGreaterThanOrEqual(1);
      expect(r.text, input).not.toContain(sv);
      expect(redact(r.text), `redact(redact(x)) === redact(x)`).toEqual({ text: r.text, count: 0 });
    },
  );

  test.each(
    [
      [`Cookie: theme="dark"; lang=en`],
      [`cookie: "hello"`],
      [`the cookie: it's fine`],
      [`Cookie: session=[redacted:cookie]`],
    ].map((t, i) => [`keep ${i + 1}`, t[0]!] as const),
  )("%s stays byte for byte with count 0", (_name, input) => {
    expect(redact(input)).toEqual({ text: input, count: 0 });
  });
});

describe("redact: identity", () => {
  test("home directories", () => {
    expect(redact("/home/jack/git/app/src/a.ts").text).toBe("~/git/app/src/a.ts");
    expect(redact("open /Users/alice/Library/x and /Users/alice").text).toBe("open ~/Library/x and ~");
    expect(redact("cd /root/work && ls /root").text).toBe("cd ~/work && ls ~");
    expect(redact("C:\\Users\\Bob\\proj\\a.txt").text).toBe("~\\proj\\a.txt");
    expect(redact("see src/home/page.ts and /rootfs/x").text).toBe("see src/home/page.ts and /rootfs/x");
  });

  test("user names jack, root, admin", () => {
    const opts = { usernames: ["jack", "root", "admin", "ab", "jack"] };
    expect(redact("hello jack, jack-of-all-trades, jackson, Jack", opts).text).toBe("hello <user>, <user>-of-all-trades, jackson, Jack");
    expect(redact("root and admin stay", opts).text).toBe("root and admin stay");
    expect(redact("ab stays", opts).text).toBe("ab stays");
    expect(redact("-home-jack-git-proj", opts).text).toBe("-home-<user>-git-proj");
  });

  test("home path rules still apply to generic names", () => {
    const opts = { usernames: ["root", "admin"] };
    expect(redact("/home/admin/x /root/y", opts).text).toBe("~/x ~/y");
  });

  test("repo dir is rewritten to <repo>", () => {
    const opts = { repoDir: "/home/jack/git/lgtm-review", usernames: ["jack"] };
    expect(redact("edit /home/jack/git/lgtm-review/src/a.ts and /home/jack/git/lgtm-review", opts).text).toBe("edit <repo>/src/a.ts and <repo>");
    expect(redact("/home/jack/git/lgtm-review-other/x", opts).text).toBe("~/git/lgtm-review-other/x");
    expect(redact("file:///home/jack/git/lgtm-review/x", { repoDir: "/home/jack/git/lgtm-review/" }).text).toBe("file://<repo>/x");
  });

  test("repo dir root or dot is ignored", () => {
    expect(redact("read /src/a.ts in /", { repoDir: "/" }).text).toBe("read /src/a.ts in /");
    expect(redact("read ./src/a.ts in .", { repoDir: "." }).text).toBe("read ./src/a.ts in .");
  });

  test("e-mail addresses", () => {
    expect(redact("mail bob.smith+tag@example.co.uk now").text).toBe("mail [redacted:email] now");
    expect(redact("Co-Authored-By: A <a@example.test>").text).toBe("Co-Authored-By: A <[redacted:email]>");
  });
});

describe("redact: properties", () => {
  const all = [...POSITIVES.map((s) => s.text), ...NEGATIVES.map(([, t]) => t)];
  const opts = { usernames: ["jack", "root"], repoDir: "/home/jack/git/app" };

  test("deterministic", () => {
    for (const t of all) expect(redact(t, opts)).toEqual(redact(t, opts));
  });

  test("idempotent per sample", () => {
    for (const t of all) {
      const once = redact(t, opts);
      const twice = redact(once.text, opts);
      expect(twice.text, t).toBe(once.text);
      expect(twice.count, t).toBe(0);
    }
  });

  test("idempotent on a mixed document, env mode and PEM", () => {
    const doc = [
      "FOO=bar",
      "token: " + b(30, 100),
      "-----BEGIN " + "PRIVATE KEY-----",
      b(64, 101, B64URL),
      "-----END " + "PRIVATE KEY-----",
      "mail jack@example.test from /home/jack/git/app/src/x.ts by jack",
      "Cookie: session=" + b(20, 102),
      "postgres://u:" + b(12, 103) + "@h/db",
    ].join("\n");
    for (const o of [opts, { ...opts, envFile: true }]) {
      const once = redact(doc, o);
      expect(redact(once.text, o)).toEqual({ text: once.text, count: 0 });
    }
  });

  test("idempotent on random fragment soup (deterministic fuzz)", () => {
    const frags = [
      "token=", "password: ", "sk-", "ant-", "Bearer ", "Authorization: ", "eyJ", ".", "/home/jack/", "jack", "@", "example.com", " ", "\n",
      "-----BEGIN X-----", "-----END X-----", "abcdefghijklmnop", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0", "://", "u:p@", '"', "'",
      "Cookie: ", "session=", "; ", "[redacted:secret]", "<user>", "~", "=", "==", "api_key", "0123456789abcdef0123456789abcdef", "--token ",
      "x", "&", "data:image/png;base64,", "/", "-", "_",
    ];
    let x = 987654;
    const rnd = (n: number): number => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return (x >>> 8) % n;
    };
    const bad: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      let s = "";
      for (let j = 2 + rnd(14); j > 0; j--) s += frags[rnd(frags.length)];
      const o = { usernames: ["jack"], repoDir: "/home/jack/app", envFile: i % 3 === 0 };
      const once = redact(s, o);
      if (redact(once.text, o).text !== once.text) bad.push(JSON.stringify(s));
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  test("a user name equal to a placeholder word cannot corrupt the output", () => {
    const o = { usernames: ["redacted", "email"] };
    const once = redact("bob@example.test", o);
    expect(once.text).toBe("[redacted:email]");
  });

  test("password with colon and 3-char secret is redacted; token with colon and 3-char stays", () => {
    expect(redact("password: abc").text).toBe("password: [redacted:secret]");
    expect(redact("token: abc").text).toBe("token: abc");
  });
});

describe("trimPartialSecret", () => {
  test("trims trailing run starting with a known token prefix", () => {
    expect(trimPartialSecret("prefix sk_live_1234")).toBe("prefix");
    expect(trimPartialSecret('prefix "sk_live_1234')).toBe("prefix");
    expect(trimPartialSecret("prefix ghp_abc")).toBe("prefix");
  });

  test("trims trailing run that is an assignment with secret key", () => {
    expect(trimPartialSecret("prefix password=hun")).toBe("prefix");
    expect(trimPartialSecret("prefix password:hun")).toBe("prefix");
    expect(trimPartialSecret('prefix "api_key=xyz')).toBe("prefix");
  });

  test("trims trailing run preceded by secret flag or word", () => {
    expect(trimPartialSecret("prefix --password hunt")).toBe("prefix --password");
    expect(trimPartialSecret("prefix Bearer mytok")).toBe("prefix Bearer");
    expect(trimPartialSecret("prefix -p sec")).toBe("prefix -p");
    expect(trimPartialSecret("prefix --user usr")).toBe("prefix --user");
  });

  test("returns cut unchanged for prose or harmless trailing words", () => {
    expect(trimPartialSecret("ordinary prose over limit")).toBe("ordinary prose over limit");
    expect(trimPartialSecret("hello world")).toBe("hello world");
    expect(trimPartialSecret("")).toBe("");
    expect(trimPartialSecret("trailing whitespace ")).toBe("trailing whitespace ");
  });

  test("trims trailing run that is a URL with credentials cut inside password", () => {
    expect(trimPartialSecret("curl https://user:hun")).toBe("curl");
    expect(trimPartialSecret('curl "https://user:hun')).toBe("curl");
    expect(trimPartialSecret("fetch postgres://admin:sec")).toBe("fetch");
  });

  test("keeps URL with port and path unchanged", () => {
    expect(trimPartialSecret("curl https://host:80/pa")).toBe("curl https://host:80/pa");
    expect(trimPartialSecret("curl https://host:80/path")).toBe("curl https://host:80/path");
  });

  test("trims trailing run when preceded by spaced separator and secret key", () => {
    expect(trimPartialSecret("password : hun")).toBe("password :");
    expect(trimPartialSecret("api_key = sec")).toBe("api_key =");
    expect(trimPartialSecret("token := secret")).toBe("token :=");
    expect(trimPartialSecret("title : foo")).toBe("title : foo");
  });

  test("drops a trailing run when a delimiter-prefixed suffix is URL creds, a token prefix, or a secret assignment", () => {
    const cmd = (x: string) => trimPartialSecret(`cmd ${x}`);
    expect(cmd("url=postgres://u:Hunter2")).not.toContain("Hunter2");
    expect(cmd('{"db":"postgres://u:Hunter2')).not.toContain("Hunter2");
    expect(cmd("[postgres://u:Hunter2")).not.toContain("Hunter2");
    expect(cmd(",postgres://u:Hunter2")).not.toContain("Hunter2");
    expect(cmd("x=ghp_abcDEF")).not.toContain("ghp_");
    expect(cmd('{"k":"ghp_abcDEF')).not.toContain("ghp_");
    expect(cmd(",AKIAIOSFODNN")).not.toContain("AKIA");
    expect(cmd("(sk-abc")).not.toContain("sk-");
    expect(cmd('{"password":"hunter')).not.toContain("hunter");
    expect(cmd('"token":"abcd')).not.toContain("abcd");
    expect(cmd("a=1,password=hunt")).not.toContain("hunt");
    expect(cmd("https://h/p?token=abcd")).not.toContain("abcd");
    expect(cmd('{"a":1,"password": "hunter')).not.toContain("hunter");
  });

  test("isPrevSecret uses the previous word's last delimiter-separated segment", () => {
    expect(trimPartialSecret("cmd Authorization:Bearer abc")).not.toContain("abc");
    expect(trimPartialSecret("cmd x=Bearer abc")).not.toContain("abc");
  });

  test("isPrevSecret strips trailing delimiters and quotes before the last segment", () => {
    expect(trimPartialSecret("cmd x=Bearer: abc")).not.toContain("abc");
    expect(trimPartialSecret('cmd x="Bearer" abc')).not.toContain("abc");
    expect(trimPartialSecret('cmd "Authorization:Bearer" abc')).not.toContain("abc");
  });

  test("a secret assignment with an escaped or backtick quote before : or = is trimmed", () => {
    expect(trimPartialSecret('cmd {\\"password\\":\\"hunter')).not.toContain("hunter");
    expect(trimPartialSecret('cmd {\\"password\\": \\"hunter')).not.toContain("hunter");
    expect(trimPartialSecret("cmd `password`=hunter")).not.toContain("hunter");
  });

  test("a token prefix after a slash inside the run is trimmed", () => {
    expect(trimPartialSecret("a/ghp_abc")).toBe("");
    expect(trimPartialSecret("/usr/bin/ghp_abcdefgh")).toBe("");
    expect(trimPartialSecret("/usr/local/bin")).toBe("/usr/local/bin");
    expect(trimPartialSecret("src/sk/app.ts")).toBe("src/sk/app.ts");
  });

  test("a quoted value split across words after a secret key drops the whole value", () => {
    expect(trimPartialSecret('password = "hunter two')).not.toContain("hunter");
    expect(trimPartialSecret('password = "hunter two')).not.toContain("two");
    expect(trimPartialSecret('echo "hello world')).toBe('echo "hello world');
  });

  test("a benign comma-separated assignment is unchanged", () => {
    expect(trimPartialSecret("cmd a=1,b=2")).toBe("cmd a=1,b=2");
  });
});

describe("redact: open-quote values (no closing quote before end of line)", () => {
  // Tests that fail on the old code (the open-quote fix makes them pass):

  test("probe 1: password with open double quote", () => {
    const r = redact('password="hunter hei');
    expect(r.text).toBe('password="[redacted:secret]');
    expect(r.count).toBe(1);
  });

  test("probe 2: export API_KEY with open double quote", () => {
    const r = redact('export API_KEY="my secret val');
    expect(r.text).toBe('export API_KEY="[redacted:secret]');
    expect(r.count).toBe(1);
  });

  test("probe 3: JSON-style password with open double quote", () => {
    const r = redact('{"password": "two words her');
    expect(r.text).toBe('{"password": "[redacted:secret]');
    expect(r.count).toBe(1);
  });

  test("value cut through parse text limit", () => {
    // Simulates a secret value being cut at a character limit before reaching the closing quote
    const r = redact('token="abcdef123456 some more se');
    expect(r.text).toBe('token="[redacted:secret]');
    expect(r.count).toBe(1);
  });

  test("a value cut by parse's prompt limit is redacted", () => {
    const head = 'x '.repeat(PROMPT_TEXT_MAX / 2 - 12) + 'password="hunter ';
    const { events } = parseLines([prompt(`${head}heidi tail" and more`)]);
    const ev = events[0];
    if (ev?.type !== "prompt") throw new Error("no prompt event");
    expect(ev.text.length).toBeLessThanOrEqual(PROMPT_TEXT_MAX);
    expect(ev.text).toContain('password="hunter');
    expect(ev.text.slice(ev.text.indexOf('password="') + 10)).not.toContain('"');
    const r = redact(ev.text);
    expect(r.text).toContain('password="[redacted:secret]');
    expect(r.text).not.toContain("hunter");
  });

  test("single-quoted open value", () => {
    const r = redact("password='hunter hei");
    expect(r.text).toBe("password='[redacted:secret]");
    expect(r.count).toBe(1);
  });

  test("value ending in spaces", () => {
    const r = redact('password="hunter heidi   ');
    expect(r.text).toBe('password="[redacted:secret]');
    expect(r.count).toBe(1);
  });

  test("second line after the open-quote value survives", () => {
    const r = redact('password="hunter hei\nnext line is fine');
    expect(r.text).toBe('password="[redacted:secret]\nnext line is fine');
    expect(r.count).toBe(1);
  });

  // Tests that hold on both old and new code:

  test("non-secret key with open quote is NOT redacted", () => {
    expect(redact('title="hello wor')).toEqual({ text: 'title="hello wor', count: 0 });
  });

  test("reference exemptions stay unredacted (variable, env ref, template)", () => {
    expect(redact('password="$VAR')).toEqual({ text: 'password="$VAR', count: 0 });
    expect(redact('password="${VAR')).toEqual({ text: 'password="${VAR', count: 0 });
    expect(redact('password="<placeholder')).toEqual({ text: 'password="<placeholder', count: 0 });
    expect(redact("password='$VAR")).toEqual({ text: "password='$VAR", count: 0 });
    expect(redact('password="{{TEMPLATE')).toEqual({ text: 'password="{{TEMPLATE', count: 0 });
  });

  test("closed-form values give exactly today's output", () => {
    expect(redact('password="hunter heidi" x=1').text).toBe('password="[redacted:secret]" x=1');
    expect(redact("password='hunter heidi' x=1").text).toBe("password='[redacted:secret]' x=1");
  });

  test("idempotent on open-quote values", () => {
    for (const input of [
      'password="hunter hei',
      "password='hunter hei",
      'API_KEY="my secret val',
      '{"password": "two words her',
      'password="hunter hei\nnext line stays',
    ]) {
      const once = redact(input);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.count, input).toBe(0);
    }
  });
});

describe("redact: long quoted values and escaped quotes", () => {
  /** `n` characters, not hex, so only the assignment rule can hide it. */
  const filler = (n: number) => "z".repeat(n - 1) + "7";

  test.each([
    ["double", '"'],
    ["single", "'"],
  ] as const)("closed %s value of 370 and of 4000 characters", (_name, q) => {
    for (const n of [370, 4000]) {
      const secret = filler(n);
      const r = redact(`password=${q}${secret}${q}`);
      expect(r.text, String(n)).toBe(`password=${q}[redacted:secret]${q}`);
      expect(r.text, String(n)).not.toContain(secret);
      expect(r.count, String(n)).toBe(1);
    }
  });

  test.each([
    ["double", '"'],
    ["single", "'"],
  ] as const)("open %s value of 370 and of 4000 characters", (_name, q) => {
    for (const n of [370, 4000]) {
      const secret = filler(n);
      const r = redact(`password=${q}${secret}`);
      expect(r.text, String(n)).toBe(`password=${q}[redacted:secret]`);
      expect(r.text, String(n)).not.toContain(secret);
      expect(r.count, String(n)).toBe(1);
    }
  });

  test("an escaped quote does not end a closed value", () => {
    const r = redact('password="abc\\"def ghi"');
    expect(r.text).toBe('password="[redacted:secret]"');
    expect(r.text).not.toContain("def ghi");
    expect(r.count).toBe(1);
  });

  test("an escaped quote does not end an open value", () => {
    const r = redact('password="abc\\"def ghi');
    expect(r.text).toBe('password="[redacted:secret]');
    expect(r.text).not.toContain("def ghi");
    expect(r.count).toBe(1);
  });

  test("the JSON-escaped form of an escaped quote hides the tail", () => {
    // JSON.stringify of the raw value: `\"` for each quote and `\\` for the backslash before the inner quote.
    const closed = JSON.stringify('password="abc\\"def ghi"').slice(1, -1);
    const open = JSON.stringify('password="abc\\"def ghi').slice(1, -1);
    for (const input of [closed, open]) {
      const r = redact(input);
      expect(r.text, JSON.stringify(input)).not.toContain("def ghi");
      expect(r.text, JSON.stringify(input)).toContain("[redacted:secret]");
      expect(r.count, JSON.stringify(input)).toBeGreaterThanOrEqual(1);
      const again = redact(r.text);
      expect(again.text, JSON.stringify(input)).toBe(r.text);
      expect(again.count, JSON.stringify(input)).toBe(0);
    }
  });

  test("a quoted secret longer than 4096 characters is redacted", () => {
    const secret = "z".repeat(4097);
    const input = `password="${secret}"`;
    const r = redact(input);
    expect(r.text).toBe('password="[redacted:secret]"');
    expect(r.text).not.toContain(secret);
    expect(r.count).toBe(1);
  });

  test("short closed values, a long non-secret, a reference, a windows path and a trailing escaped backslash", () => {
    expect(redact('password="cat123"').text).toBe('password="[redacted:secret]"');
    const title = `title="${"hello world ".repeat(30)}"`;
    expect(redact(title)).toEqual({ text: title, count: 0 });
    expect(redact('password="$VAR')).toEqual({ text: 'password="$VAR', count: 0 });
    expect(redact('password="C:\\tmp\\x"').text).toBe('password="[redacted:secret]"');
    expect(redact('password="a b\\\\"').text).toBe('password="[redacted:secret]"');
  });

  test("idempotent on long values and escaped quotes", () => {
    const secret = filler(4000);
    for (const input of [`password="${secret}"`, `password='${secret}`, 'password="abc\\"def ghi"', 'password="abc\\"def ghi', 'password="cat123"', 'password="$VAR']) {
      const once = redact(input);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.count, input).toBe(0);
    }
  });
});

describe("redact: secret assignment inside a harmless value", () => {
  // The escaped quote is inside the harmless value, so that value used to swallow the secret's opening quote.

  test("single-quoted secret inside a closed harmless value", () => {
    const input = "cfg='x\\' apikey='hunter2rocks99'";
    const r = redact(input);
    expect(r.text).toBe("cfg='x\\' apikey='[redacted:secret]'");
    expect(r.text).not.toContain("hunter2");
    expect(r.count).toBe(1);
  });

  test("single-quoted secret with spaces, then more quoted text", () => {
    const input = "cfg='x\\' apikey='hunter2 rocks' and 'more'";
    const r = redact(input);
    expect(r.text).toBe("cfg='x\\' apikey='[redacted:secret]' and 'more'");
    expect(r.text).not.toContain("hunter2");
    expect(r.count).toBe(1);
  });

  test("double-quoted secret inside a closed harmless value keeps the escaped quote", () => {
    const input = 'cfg="x\\" apikey="hunter2rocks99"';
    const r = redact(input);
    expect(r.text).toBe('cfg="x\\" apikey="[redacted:secret]"');
    expect(r.text).not.toContain("hunter2");
    expect(r.count).toBe(1);
  });

  test("double-quoted secret with spaces, then more quoted text", () => {
    const input = 'cfg="x\\" apikey="hunter2 rocks" and "more"';
    const r = redact(input);
    expect(r.text).toBe('cfg="x\\" apikey="[redacted:secret]" and "more"');
    expect(r.text).not.toContain("hunter2");
    expect(r.count).toBe(1);
  });

  test("unclosed secret inside a closed harmless value", () => {
    expect(redact("cfg='x\\' apikey='hunter2 rocks' and more").text).toBe("cfg='x\\' apikey='[redacted:secret]' and more");
    expect(redact("cfg='x\\' apikey='hunter2rocks99 more'").text).toBe("cfg='x\\' apikey='[redacted:secret]'");
    expect(redact('cfg="x\\" apikey="hunter2rocks99 more"').text).toBe('cfg="x\\" apikey="[redacted:secret]"');
  });

  test("secret inside an open harmless value, either quote style", () => {
    expect(redact("cfg='x\\' apikey='hunter2rocks99").text).toBe("cfg='x\\' apikey='[redacted:secret]");
    expect(redact("cfg='x\\' apikey='hunter2 rocks").text).toBe("cfg='x\\' apikey='[redacted:secret]");
    expect(redact('cfg="x\\" apikey="hunter2rocks99').text).toBe('cfg="x\\" apikey="[redacted:secret]');
    expect(redact("cfg='x\\' apikey=\"hunter2rocks99").text).toBe("cfg='x\\' apikey=\"[redacted:secret]");
    expect(redact('cfg="x\\" apikey=\'hunter2rocks99').text).toBe('cfg="x\\" apikey=\'[redacted:secret]');
  });

  test("a harmless value with no secret is unchanged", () => {
    const sq = "cfg='x\\' note='plain words'";
    const dq = 'cfg="x\\" note=\\"plain words\\""';
    const open = "cfg='x\\' note='plain words";
    expect(redact(sq)).toEqual({ text: sq, count: 0 });
    expect(redact(dq)).toEqual({ text: dq, count: 0 });
    expect(redact(open)).toEqual({ text: open, count: 0 });
  });

  test("a secret value that itself ends in a key name still closes", () => {
    expect(redact('password="my apikey="').text).toBe('password="[redacted:secret]"');
    expect(redact('password="my apikey=" extra').text).toBe('password="[redacted:secret]" extra');
    expect(redact('password="token="').text).toBe('password="[redacted:secret]"');
  });

  test("idempotent when a secret sits inside a harmless value", () => {
    for (const input of [
      "cfg='x\\' apikey='hunter2rocks99'",
      "cfg='x\\' apikey='hunter2 rocks' and 'more'",
      'cfg="x\\" apikey="hunter2rocks99"',
      'cfg="x\\" apikey="hunter2 rocks" and "more"',
      "cfg='x\\' apikey='hunter2rocks99",
      "cfg='x\\' note='plain words'",
      'password="my apikey="',
    ]) {
      const once = redact(input);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.count, input).toBe(0);
    }
  });
});

describe("redact: escapes only in secret values", () => {
  test("neighbouring assignments stay hidden", () => {
    const inputs = [
      `['password="hunter hei','token="my secret val','x']`,
      `"password='hunter hei" => "password='other val"`,
      `f('password="hunter hei') and api_key="my secret val`,
    ];
    for (const input of inputs) {
      const once = redact(input);
      expect(once.text, input).not.toContain("hunter hei");
      expect(once.text, input).not.toContain("my secret val");
      expect(once.text, input).not.toContain("other val");
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
    }
  });

  test("a harmless escaped quote is unchanged", () => {
    const input = 'title="a \\"quoted\\" word"';
    expect(redact(input)).toEqual({ text: input, count: 0 });
  });

  test("json escapes and already-redacted tails are idempotent", () => {
    const pairs = [
      '{"password":"abc\\"def ghi"}\n{"password":"[redacted:secret]"def ghi"}',
      "cfg='x\\' apikey='[redacted:secret]'\n" + 'cfg="x\\" apikey="[redacted:secret]"',
    ];
    for (const input of pairs) {
      const once = redact(input);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.count, input).toBe(0);
      expect(once.text, input).not.toContain("def ghi");
    }
  });

  test("fragment combinations stay idempotent and hide values after password=", () => {
    const keys = ["password", "token", "api_key", "note", "cfg"] as const;
    const quotes = ['"', "'"] as const;
    const seps = ["=", " = ", ": "] as const;
    const values = ["hunter2rocks99", "abc\\def", "plain words", "zz99"] as const;
    const extras = ["", "\\", "\n"] as const;
    const secretKey = new Set<string>(["password", "token", "api_key"]);
    for (const key of keys) {
      for (const q of quotes) {
        for (const sep of seps) {
          for (const value of values) {
            for (const extra of extras) {
              const input = `${key}${sep}${q}${value}${extra}`;
              const once = redact(input);
              const twice = redact(once.text);
              expect(twice.text, input).toBe(once.text);
              if (secretKey.has(key)) expect(once.text, input).not.toContain(value);
            }
          }
        }
      }
    }

    const bits = [
      'password="hunter2rocks99"',
      "token='hunter2rocks99'",
      "cfg='x\\' apikey='hunter2rocks99'",
      "note='plain words'",
      'title="a \\"quoted\\" word"',
      'api_key="mysecretval99"',
    ];
    for (let i = 0; i < bits.length; i++) {
      for (let j = 0; j < bits.length; j++) {
        for (const join of [" ", "\n", ""]) {
          const input = bits[i] + join + bits[j];
          const once = redact(input);
          const twice = redact(once.text);
          expect(twice.text, JSON.stringify(input)).toBe(once.text);
          expect(once.text, JSON.stringify(input)).not.toContain("hunter2rocks99");
          expect(once.text, JSON.stringify(input)).not.toContain("mysecretval99");
        }
      }
    }

    for (const q of quotes) {
      for (const tail of ["def ghi", "hunter2rocks99", "other val"]) {
        const input = `password=${q}[redacted:secret]${q}${tail}${q}`;
        const once = redact(input);
        const twice = redact(once.text);
        expect(once.text, input).not.toContain(tail);
        expect(twice.text, input).toBe(once.text);
      }
    }
  });
});

describe("redact: nested escaping", () => {
  test("a secret escaped twice next to a redacted line is stable", () => {
    const input = `"{\\\\\\"password\\\\\\":\\\\\\"abc\\\\\\\\\\\\\\"def ghi\\\\\\"}"\n"{\\"password\\":\\"[redacted:secret]\\"def ghi\\"}"`;
    const once = redact(input);
    expect(once.text).not.toContain("def ghi");
    expect(redact(once.text).text).toBe(once.text);
  });

  test("escaped text with no secret keeps its backslashes at every level", () => {
    for (const input of ['"say \\"hi\\""', '"say \\\\\\"hi\\\\\\""', 'path = "C:\\\\tmp"']) {
      expect(redact(input)).toEqual({ text: input, count: 0 });
    }
  });
});

describe("redact: open findings", () => {
  const nested = '{"cfg":"{\\"password\\":\\"abc\\\\\\"def ghi\\\\\\"\\"}"}';
  const nestedAgain = JSON.stringify(nested).slice(1, -1);
  const nestedPlain = '{"cfg":"{\\"a\\":\\"plain words\\"}"}';

  function expectHidden(input: string, hidden: string[]): void {
    const once = redact(input);
    for (const secret of hidden) expect(once.text, input).not.toContain(secret);
    const twice = redact(once.text);
    expect(twice.text, input).toBe(once.text);
    expect(twice.count, input).toBe(0);
  }

  test("a closing quote of a harmless value can open the next key", () => {
    expectHidden(nested, ["abc", "def ghi"]);
    expect(redact(nested).text).toContain("[redacted:secret]");
    expectHidden(nestedAgain, ["abc", "def ghi"]);
    expect(redact(nestedAgain).text).toContain("[redacted:secret]");
  });

  test("plain JSON and a long harmless value stay byte for byte", () => {
    const plain = '{"a":"plain","name":"x"}';
    const title = 'title="a" and "b" stays';
    const longTitle = `title="${"n".repeat(5000)}"`;
    for (const input of [plain, title, nestedPlain, longTitle]) {
      expect(redact(input), input).toEqual({ text: input, count: 0 });
      expect(redact(redact(input).text).text, input).toBe(input);
    }
  });

  test("a drive-path value closes on a backslash-quote before a flag", () => {
    const input = 'token="C:\\temp\\" --flag value';
    const once = redact(input);
    expect(once.text).toBe('token="[redacted:secret]" --flag value');
    expect(once.text).not.toContain("temp");
    expect(redact(once.text).text).toBe(once.text);
    expect(redact(once.text).count).toBe(0);
  });

  test("a backslash-quote that is not a drive path still hides the tail", () => {
    expectHidden('password="abc\\" def ghi', ["abc", "def ghi"]);
    expectHidden('password="a b\\" and then plain', ["and then plain"]);
    expectHidden('password="abc\\" def ghi"', ["def ghi"]);
  });

  test("a harmless escaped quote does not swallow the next secret or the following plain text", () => {
    expectHidden("cfg='x\\' apikey='abc def'", ["abc def"]);
    expect(redact("cfg='x\\' apikey='abc def'").text).toBe("cfg='x\\' apikey='[redacted:secret]'");
    expectHidden('password="abc def token="ghi jkl', ["abc def", "ghi jkl"]);
  });
});

describe("redact: secret values have no length cap", () => {
  test.each([
    ["double", '"'],
    ["single", "'"],
  ] as const)("closed and open %s values of 5000 and 100000 characters", (_name, q) => {
    for (const n of [5000, 100000]) {
      const tail = " tail text";
      const value = "z".repeat(n - tail.length) + tail;
      const shapes = [
        [`password=${q}${value}${q}`, `password=${q}[redacted:secret]${q}`],
        [`password=${q}${value}`, `password=${q}[redacted:secret]`],
        [`{"password":${q}${value}${q}}`, `{"password":${q}[redacted:secret]${q}}`],
        [`{"password":${q}${value}`, `{"password":${q}[redacted:secret]`],
      ] as const;
      for (const [input, expected] of shapes) {
        const once = redact(input);
        expect(once.text, `${q} ${n}`).toBe(expected);
        expect(once.text, `${q} ${n}`).not.toContain(value);
        expect(once.text, `${q} ${n}`).not.toContain("tail text");
        const twice = redact(once.text);
        expect(twice.text, `${q} ${n}`).toBe(once.text);
        expect(twice.count, `${q} ${n}`).toBe(0);
      }
    }
  });
});

describe("redact: structure after a redacted value survives", () => {
  test("a JSON-escaped secret keeps the keys after it", () => {
    const r = redact('\\"password\\": \\"Zq9Xv7Lm2P\\"}, \\"name\\": \\"keepme\\"');
    expect(r.text).toBe('"password": "[redacted:secret]"}, "name": "keepme"');
  });

  test("a closed value keeps a following plain key", () => {
    expect(redact('{"password":"[redacted:secret]","name":"keepme"}').text).toBe('{"password":"[redacted:secret]","name":"keepme"}');
  });
});

describe("redact: decode is scoped to the lines that need it", () => {
  /** Finding 4 of redact-ledger-open: no redaction outside the line that held the secret. */
  test("a line where decoding reveals nothing keeps its backslashes while the secret line is redacted", () => {
    const input = 'const a = "x\\\\y";\n{\\"password\\": \\"hunter2 words\\"}';
    const once = redact(input);
    expect(once.text.split("\n")[0]).toBe('const a = "x\\\\y";');
    expect(once.text.split("\n")[1]).toBe('{"password": "[redacted:secret]"}');
    expect(once.count).toBe(1);
    expect(redact(once.text).text).toBe(once.text);
  });

  /** Finding 5 of redact-ledger-open: `password="` plus 300 repeats of `x\\"` changed on every second call. */
  test("an escaped-quote chain after a redacted value is removed whole and stays removed", () => {
    const input = 'password="' + 'x\\\\"'.repeat(300);
    const once = redact(input);
    expect(once.text).toBe('password="[redacted:secret]"');
    expect(redact(once.text).text).toBe(once.text);
  });

  test("a glued chain after a redacted value is removed at every size and level", () => {
    for (const n of [2, 18, 19, 100]) {
      const raw = 'password="' + 'x\\\\"'.repeat(n);
      expect(redact(raw).text).toBe('password="[redacted:secret]"');
      expect(redact(redact(raw).text).text).toBe(redact(raw).text);
      const decoded = 'password="[redacted:secret]"' + 'x\\"'.repeat(n);
      expect(redact(decoded).text).toBe('password="[redacted:secret]"');
      expect(redact(redact(decoded).text).text).toBe(redact(decoded).text);
      const flattened = 'password="[redacted:secret]"' + 'x"'.repeat(n);
      expect(redact(flattened).text).toBe('password="[redacted:secret]"');
      expect(redact(redact(flattened).text).text).toBe(redact(flattened).text);
    }
  });

  test("a glued chain of word pieces is removed whole", () => {
    const once = redact('password="abc"def"ghi jkl"');
    expect(once.text).toBe('password="[redacted:secret]"');
    expect(redact(once.text).text).toBe(once.text);
    const twice = redact('password="[redacted:secret]"def"ghi"');
    expect(twice.text).toBe('password="[redacted:secret]"');
    expect(redact(twice.text).text).toBe(twice.text);
  });

  test("the chain stops at ordinary structure and keeps it", () => {
    const once = redact('password="[redacted:secret]"abc=now');
    expect(once.text).toBe('password="[redacted:secret]"abc=now');
    expect(redact(once.text).text).toBe(once.text);
    const keys = redact('\\"password\\": \\"Zq9Xv7Lm2P\\"}, \\"name\\": \\"keepme\\"');
    expect(keys.text).toBe('"password": "[redacted:secret]"}, "name": "keepme"');
  });

  test("a single line with an escaped secret and other text hides the secret", () => {
    const once = redact('\\"password\\": \\"Zq9Xv7Lm2P\\"}, \\"name\\": \\"keepme\\"');
    expect(once.text).not.toContain("Zq9Xv7Lm2P");
    expect(once.count).toBeGreaterThanOrEqual(1);
    expect(redact(once.text).text).toBe(once.text);
  });

  test("a PEM block with escaped BEGIN and END lines on separate lines stays redacted", () => {
    const pemBody = body(32, 130, B64URL) + body(32, 131, B64URL);
    const input = [
      '{\\"tag\\": \\"-----BEGIN RSA PRIVATE KEY-----\\"}',
      pemBody,
      '{\\"tail\\": \\"-----END RSA PRIVATE KEY-----\\"}',
      '{\\"password\\": \\"hunter2 words\\"}',
    ].join("\n");
    const once = redact(input);
    expect(once.text).not.toContain("BEGIN");
    expect(once.text).not.toContain("END RSA");
    expect(once.text).not.toContain("hunter2");
    expect(once.text).toContain("[redacted:private-key]");
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: cookie headers in code and with stray quotes", () => {
  const cases: [string, string][] = [
    ['"Cookie: session=" + value', '"Cookie: session=" + value'],
    ["'Cookie: session=' + token", "'Cookie: session=' + token"],
    ['const h = "Cookie: sid=" + id;', 'const h = "Cookie: sid=" + id;'],
    ['{"msg": "Cookie: token=" }', '{"msg": "Cookie: token=" }'],
    ['"Cookie: session=" + a + "x"', '"Cookie: session=" + a + "x"'],
    ['Cookie: session="abc123 secret value', "Cookie: session=[redacted:cookie]"],
    ['Cookie: a=1"; session=Zq8mWv3Lp0Rt7Xk2', 'Cookie: a=1"; session=[redacted:cookie]'],
    ['Cookie: session=Zq8mWv3\\"Lp0Rt7Xk2', "Cookie: session=[redacted:cookie]"],
    ['Cookie: session=abc"def', "Cookie: session=[redacted:cookie]"],
    ['curl -H "Cookie: session=abc123secretvalue" http://x', 'curl -H "Cookie: session=[redacted:cookie]" http://x'],
    ['curl -H \\"Cookie: session=abc123secretvalue\\" http://x', 'curl -H \\"Cookie: session=[redacted:cookie]\\" http://x'],
  ];

  test.each(cases)("%s", (input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: authorization values have no length cap", () => {
  const long = "a1".repeat(2500);
  const cases: [string, string][] = [
    [`Authorization: Bearer ${long}`, "Authorization: Bearer [redacted:auth-header]"],
    [`Authorization: Basic ${long}`, "Authorization: Basic [redacted:auth-header]"],
    [`Authorization: ${long}`, "Authorization: [redacted:auth-header]"],
    [`Authorization: Digest username="${long}"`, "Authorization: Digest [redacted:auth-header]"],
    [`{"Authorization":"Bearer ${long}","x":"y"}`, '{"Authorization":"Bearer [redacted:auth-header]","x":"y"}'],
    [`Authorization: Bearer ${long} authorization: Basic ${long}`, "Authorization: Bearer [redacted:auth-header] authorization: Basic [redacted:auth-header]"],
    ["Authorization: Bearer authorizationtoken123", "Authorization: Bearer [redacted:auth-header]"],
    ["Authorization: required for this endpoint", "Authorization: required for this endpoint"],
  ];

  test.each(cases)("%s", (input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: secret value on the line under its key (Phase 1)", () => {
  const cases: [string, string][] = [
    ["password=\nhunter2secretvalue", "password=\n[redacted:secret]"],
    ["password:\n  Zq9Xv7Lm2P", "password:\n  [redacted:secret]"],
    ["Authorization:\nBasic dXNlcjpodW50ZXIycGFzcw==", "Authorization:\nBasic [redacted:auth-header]"],
    ["API_KEY=\r\nZq9Xv7Lm2P\r\n", "API_KEY=\r\n[redacted:secret]\r\n"],
  ];

  test.each(cases)("%s", (input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });

  const unchanged: string[] = [
    "password:\n  file: /run/secret",
    "password:\n  - item",
    "token:\n\nZq9Xv7Lm2P",
    "password=\nnext line of prose",
    "password:\nrequired",
    "title=\nZq9Xv7Lm2P",
    "password=\n[redacted:secret]",
  ];

  test.each(unchanged)("unchanged: %s", (input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: authorization further tokens and glued prefix (Phase 2)", () => {
  const cases: [string, string][] = [
    ["Authorization: Basic dXNlcjpwYXNz ZmFrZVNlY3JldFZhbHVlMTIz", "Authorization: Basic [redacted:auth-header]"],
    ["Authorization: Bearer abc123def456 ZmFrZVNlY3JldFZhbHVlMTIz for the API", "Authorization: Bearer [redacted:auth-header] for the API"],
    ["Authorization: Bearer abc123def456 for the API", "Authorization: Bearer [redacted:auth-header] for the API"],
    ["myauthorization: Basic Qm9vZ3VzU2VjcmV0MTIzNDU2", "myauthorization: Basic [redacted:auth-header]"],
  ];

  test.each(cases)("%s", (input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });

  const unchanged: string[] = [
    "Authorization: Bearer xyz for the API",
    "Authorization: required for this endpoint",
    "reauthorization: required",
    "no authorization needed",
  ];

  test.each(unchanged)("unchanged: %s", (input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: four known redaction leaks", () => {
  const cases: [string, string][] = [
    ["password:\n- Changeme123Now", "password:\n- [redacted:secret]"],
    ["password:\n  - Changeme123Now", "password:\n  - [redacted:secret]"],
    ["| password | abcd1234efgh5678ijkl |", "| password | [redacted:secret] |"],
    ['password: ""\nChangeme123Now', 'password: ""\n[redacted:secret]'],
    ["token = ''\nChangeme123Now", "token = ''\n[redacted:secret]"],
    ["| password | Changeme123Now |", "| password | [redacted:secret] |"],
    ["| password |\n| Changeme123Now |", "| password |\n| [redacted:secret] |"],
    [
      "| user | password |\n|---|---|\n| alice | Changeme123Now |\n| bob | Other456Value |",
      "| user | password |\n|---|---|\n| alice | [redacted:secret] |\n| bob | [redacted:secret] |",
    ],
    [
      "Authorization: Bearer abc123def456 ZmFrZVNlY3JldFZhbHVlMTIz, see docs",
      "Authorization: Bearer [redacted:auth-header], see docs",
    ],
    [
      "Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ1 ZmFrZVNlY3JldFZhbHVlMTIz.",
      "Authorization: Basic [redacted:auth-header].",
    ],
    [
      "Authorization: Bearer abc123def456ghi789, authentication, and docs",
      "Authorization: Bearer [redacted:auth-header], authentication, and docs",
    ],
  ];

  test.each(cases)("%s", (input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });

  const unchanged: string[] = [
    "password:\n- Important",
    "password:\n- item",
    "password:\n- gpt-4o-mini",
    "password:\n- config/db1.yml",
    "token = ''\nv1.2.3-beta",
    "| name | token |\n|---|---|\n| x | v1.2.3-beta |",
    "| field | secret |\n|---|---|\n| size | string64 |",
    "| secret | note |\n|---|---|\n| claude-3-5-sonnet | ok |",
    "| name | token |\n|---|---|\n| x | TOKEN_LIMIT_100 |",
    "password:\n- see the docs here1",
    'password: ""\nImportant',
    'password = ""\ngetPassword1()',
    'password: ""\nusername: alice1234',
    'title: ""\nChangeme123Now',
    "| password | required |",
    "| password | see the vault |",
    "| title | Changeme123Now |",
    "| name | password |\n|---|---|\n| x | required |",
    "| password | notes |\n|---|---|\n| required | Changeme123Now |",
    "| password |\n\nChangeme123Now",
    "Authorization: Bearer xyz for the API",
    "Authorization: Bearer abc def,",
  ];

  test.each(unchanged)("unchanged: %s", (input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
    expect(redact(once.text).text).toBe(once.text);
  });
});

describe("redact: value after any key name and the A7 gaps", () => {
  // Rows of context/changes/redact-key-names/plan.md. The list under an empty value was an unchanged row of
  // redact-known-leaks; the owner approved hiding it on 2026-11-03 (A7), so that row moved here.
  const rows: [string, string, string][] = [
    ["the wireguard key <token> in config", "the wireguard key S3cr3tVpnToken0123456789 in config", "the wireguard key [redacted:secret] in config"],
    ["wireguard key: <token>", "wireguard key: S3cr3tVpnToken0123456789", "wireguard key: [redacted:secret]"],
    ["the ssh key <token>", "the ssh key S3cr3tVpnToken0123456789", "the ssh key [redacted:secret]"],
    ["signing_key = <token> (assignment rule guard)", "signing_key = S3cr3tVpnToken0123456789", "signing_key = [redacted:secret]"],
    ["password cell beside its key", "| password | hunter2secret |", "| password | [redacted:secret] |"],
    ["password column named pwd", "| user | pwd |\n|---|---|\n| alice | hunter2secret |", "| user | pwd |\n|---|---|\n| alice | [redacted:secret] |"],
    ["second short Bearer token, comma after it", "Authorization: Bearer abc123def456 Changeme123Now, see docs", "Authorization: Bearer [redacted:auth-header], see docs"],
    ["quoted list item under the key", 'password:\n- "Changeme123Now"', 'password:\n- "[redacted:secret]"'],
    ["list under an empty value", 'password: ""\n- Changeme123Now', 'password: ""\n- [redacted:secret]'],
    ["quoted list under an empty value", "password: ''\n- 'Changeme123Now'", "password: ''\n- '[redacted:secret]'"],
    ["a version word after the token stays", "Authorization: Bearer abc123def456 Version2", "Authorization: Bearer [redacted:auth-header] Version2"],
    ["a doc word after the token stays", "Authorization: Bearer abc123def456 README1st, see docs", "Authorization: Bearer [redacted:auth-header] README1st, see docs"],
    ["a word ending in digits after the token stays", "Authorization: Bearer abc123def456 Changelog2024", "Authorization: Bearer [redacted:auth-header] Changelog2024"],
    ["second short Bearer token, prose after it", "Authorization: Bearer abc123def456 Changeme123Now for the API", "Authorization: Bearer [redacted:auth-header] for the API"],
  ];

  test.each(rows)("%s", (_name, input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });

  const unchanged: string[] = [
    "the key point is S3cr3tVpnToken0123456789",
    "primary key UserAccount2024IdValue",
    "press the key Ctrl1Shift2P",
    "the wireguard key is described in the docs",
    "the ssh key file is ~/.ssh/id_ed25519",
    "the monkey Abcdefghijklmnop1234",
    "| password | varchar255 |",
    "| password | string64 |",
    "| password | required |",
    "| token | hunter2secret |",
    "| name | token |\n|---|---|\n| x | gpt-4o-mini |",
    "| password | v1.2.3-beta |",
    "Authorization: Bearer xyz for the API",
    'password:\n- "item"',
    'password:\n- "Important"',
    'password: ""\n- Important',
    'password: ""\n- gpt-4o-mini',
    'title: ""\n- Changeme123Now',
    "index key createdAt2024Index",
    "| password | bcrypt12 |",
    "| password | sha256sum |",
  ];

  test.each(unchanged.map((t, i) => [`keep ${i + 1}`, t] as const))("unchanged: %s", (_name, input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
    expect(redact(once.text).text).toBe(once.text);
  });

  // The plan lists `Authorization: Bearer abc123def456 for the API` and `... abc123def456 Important, see docs`
  // as byte-for-byte with count 0, but main already hides the first Bearer token there (the existing tests in the
  // descriptions above expect it). These rows assert main's output: the new further-token rule hides no more than
  // `for` and `Important` did before.
  test("the sentence tail after a redacted first token stays visible", () => {
    expect(redact("Authorization: Bearer abc123def456 for the API").text).toBe(
      "Authorization: Bearer [redacted:auth-header] for the API",
    );
    expect(redact("Authorization: Bearer abc123def456 Important, see docs").text).toBe(
      "Authorization: Bearer [redacted:auth-header] Important, see docs",
    );
  });

  test("blocked names keep the context closed, any other name opens it", () => {
    const t = "S3cr3tVpnToken0123456789";
    // blocked name words (plan list) close the context on the entropy path
    for (const name of ["the", "this", "that", "my", "your", "our", "their", "his", "her", "primary", "foreign", "unique", "composite", "sort", "partition", "hash", "cache", "lookup", "map", "dict", "object", "registry", "hot", "shortcut", "keyboard", "press"]) {
      expect(redact(`${name} key ${t}`).count, name).toBe(0);
    }
    // separators the context already accepts, any case, and a name of digits / `_` / `-`
    for (const head of ["db key ", "db_Key ", "1 key ", "wireguard key is ", "WireGuard key = ", "(server key "]) {
      expect(redact(`${head}${t}`).count, head).toBeGreaterThanOrEqual(1);
    }
    // a blocked word as part of a longer name is not a blocked name
    expect(redact(`the-x key ${t}`).count).toBeGreaterThanOrEqual(1);
  });

  test("password table columns keep non-literal values", () => {
    for (const key of ["password", "PASSWD", "Pass_Word", "pass-phrase", "pwd", "pass"]) {
      expect(redact(`| ${key} | varchar255 |`).count, key).toBe(0);
      expect(redact(`| ${key} | required |`).count, key).toBe(0);
      expect(redact(`| ${key} | hunter2secret |`).count, key).toBeGreaterThanOrEqual(1);
    }
    // a non-password secret column keeps `isStrictValue` only
    expect(redact("| token | hunter2secret |").count).toBe(0);
  });
});

describe("cutForDisplay", () => {
  test("text that fits is returned unchanged", () => {
    expect(cutForDisplay("short", 5)).toBe("short");
    expect(cutForDisplay("", 3)).toBe("");
  });

  test("cuts to max including the ellipsis", () => {
    const out = cutForDisplay("a".repeat(100), 10);
    expect(out).toBe("a".repeat(9) + "…");
    expect(out.length).toBe(10);
    expect(cutForDisplay("a".repeat(100), 10, "...")).toBe("a".repeat(7) + "...");
    expect(cutForDisplay("a".repeat(100), 10, "")).toBe("a".repeat(10));
  });

  test("ends on the last whitespace of the final 20 characters", () => {
    expect(cutForDisplay("one two three four five", 15, "")).toBe("one two three");
    expect(cutForDisplay("one two three four five", 14, "…")).toBe("one two three…");
  });

  test("a cut exactly before whitespace keeps the whole word", () => {
    expect(cutForDisplay("one two three", 7, "")).toBe("one two");
  });

  test("does not back off past the 20-character window", () => {
    const s = "ab " + "c".repeat(60);
    expect(cutForDisplay(s, 40, "")).toBe(s.slice(0, 40));
    expect(cutForDisplay(s, 40, "", Infinity)).toBe("ab");
  });

  test("a secret cut mid-body does not survive as a prefix", () => {
    const url = "psql postgres://app:Hunter2SecretPw9@db/x";
    for (let max = 1; max < url.length; max++) {
      const out = cutForDisplay(url, max);
      expect(out, `max ${max}`).not.toMatch(/Hunt|Hunter2/);
    }
    const key = "run AKIAIOSFODNN7EXAMPLE now";
    for (let max = 1; max < key.length; max++) {
      expect(cutForDisplay(key, max), `max ${max}`).not.toContain("AKIA");
    }
  });

  test("a partial secret after a secret flag is trimmed together with the flag value", () => {
    expect(cutForDisplay("login --password hunter2xyz and more", 22, "")).toBe("login --password");
  });

  test("everything trimmed gives an empty string, not a lone ellipsis", () => {
    expect(cutForDisplay("AKIAIOSFODNN7EXAMPLE tail", 10)).toBe("");
  });

  test("a cut inside a high-entropy token drops the run instead of keeping a prefix", () => {
    const key = "AKIAIOSFODNN7EXAMPLE";
    // A stem so the run does not start with AKIA: trimPartialSecret would already drop that.
    const glued = `id${key}tail`;
    const atKey = 2 + key.slice(0, 8).length;
    const aws = cutForDisplay(glued, atKey + 1);
    expect(aws).not.toContain(key.slice(0, 8));
    expect(aws).not.toContain(`${key.slice(0, 8)}…`);
    expect(aws).toBe("");

    const token = "k7Qm2Lp9Vx4Rn8Tw1Zc6Yb3Hj5Df0Ga8Hs1JuPqZ";
    expect(token).toHaveLength(40);
    const head = `see ${token} end`;
    const into = 4 + 30;
    const ent = cutForDisplay(head, into + 1);
    expect(ent).not.toContain(token.slice(0, 8));
    expect(ent).not.toContain(`${token.slice(0, 8)}…`);
    expect(ent).toBe("see…");

    expect(cutForDisplay("shortENER", 6)).toBe("short…");
    expect(cutForDisplay("a".repeat(30), 12)).toBe(`${"a".repeat(11)}…`);
    expect(cutForDisplay(`${"a".repeat(8)}b`, 8, "")).toBe("a".repeat(8));
  });

  test("low-entropy token tails are kept (dropTokenTail exception)", () => {
    const line = "+" + "x".repeat(2100);
    expect(cutForDisplay(line, 2001, "")).toBe(line.slice(0, 2001));
    expect(cutForDisplay(line, 2001, "")).toHaveLength(2001);
  });
});

describe("cutPath", () => {
  test("a long repeating path cut to 1000 is non-empty, ends at a slash, and keeps no prefix of the cut segment", () => {
    const path = "/" + "src/abcDEF12/".repeat(90);
    const out = cutPath(path, 1000);
    expect(out.length).toBeGreaterThan(0);
    expect(out.endsWith("/")).toBe(true);
    expect(path.startsWith(out)).toBe(true);
    const cutSeg = path.slice(out.length).split("/")[0]!;
    expect(cutSeg.length).toBeGreaterThan(0);
    expect(out.endsWith(cutSeg.slice(0, Math.min(3, cutSeg.length)))).toBe(false);
  });

  test("a cut landing at …/dir/ghp_ab keeps no ghp_ prefix", () => {
    const path = "x/".repeat(495) + "dir/ghp_ab" + "Z9y".repeat(40);
    const out = cutPath(path, 1000);
    expect(out).toContain("/dir/");
    expect(out).not.toContain("ghp_");
  });

  test("a path with no slash over the limit is [long-path]", () => {
    expect(cutPath("a".repeat(1001), 1000)).toBe("[long-path]");
  });

  test("cutPath of an empty string is empty", () => {
    expect(cutPath("", 10)).toBe("");
  });

  test("a path under the limit is unchanged", () => {
    expect(cutPath("/short/path.ts", 1000)).toBe("/short/path.ts");
  });
});

describe("cutCommand padding after trimPartialSecret", () => {
  test("a trimmed command is still length 4000 with only trailing spaces added", () => {
    const secret = "url=postgres://u:Hunter2extra";
    const prefix = `echo ${"x".repeat(3970)} `;
    const cmd = prefix + secret;
    expect(prefix).toHaveLength(3976);
    expect(cmd.length).toBeGreaterThan(4000);
    const { events } = parseLines([toolUse("t1", "Bash", { command: cmd })]);
    const stored = events[0]?.type === "tool_use" ? events[0].input.command : undefined;
    expect(stored).toBeDefined();
    expect(stored).toHaveLength(4000);
    expect(stored!.trimEnd()).toBe(prefix.trimEnd());
    expect(stored!.slice(stored!.trimEnd().length)).toMatch(/^ *$/);
    expect(stored).not.toContain("Hunter");
  });
});

describe("redact-shapes-2 phase 1: URL credentials and reference exemptions", () => {
  const PW = "%" + "21Xk9pQ2vLm8nR4tZ";
  const VAULT = "hvs" + ".CAESIJ7xk2mQpLr9tWv4NbYz";
  const DISCORD = "MTA4NjQ5ODc2NTQzMjEwOTg3Ng" + "." + "GxYz12" + "." + "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  const DOLLAR = "$" + "uper$" + "ecret99";
  const ANGLE = "<k3y-" + "9fA2xQ>";

  test.each([
    ["percent-encoded password", `postgres://admin:${PW}@localhost:5432/app`, PW],
    ["percent-encoded password, lone %", `redis://u:%${"Zq8Lm2Nx7Rt4"}@h:6379`, "Zq8Lm2Nx7Rt4"],
    ["vault token", `token: ${VAULT}`, VAULT],
    ["discord bot token", `token: ${DISCORD}`, DISCORD],
    ["dollar-containing password", `password: ${DOLLAR}`, DOLLAR],
    ["dollar-containing password (=)", `password=${DOLLAR}`, DOLLAR],
    ["angle-wrapped random secret", `secret: ${ANGLE}`, "k3y-9fA2xQ"],
  ])("redacts: %s", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(r.count).toBeGreaterThan(0);
  });

  test.each([
    "postgres://admin:%DB_PASSWORD%@localhost:5432/app",
    "postgres://admin:${DB_PASSWORD}@localhost:5432/app",
    "postgres://admin:$DB_PASSWORD@localhost:5432/app",
    "postgres://admin:$(cat /run/secret)@localhost:5432/app",
    "password: ${DB_PASSWORD}",
    "token: $GITHUB_TOKEN",
    "api_key: <your-api-key>",
    "password: process.env.DB_PASS",
    'secret: os.environ["X"]',
    "password: <password>",
    "secret: <secret>",
    "password: $PASSWORD",
    "password: $(vault read -field=pw secret/db)",
    "postgres://admin:{DB_PASSWORD}@localhost:5432/app",
    "postgres://admin:{{ db_password }}@localhost/app".replace(/ /g, ""),
    "token: config.api.token1",
    "secret: settings.DB_SECRET_2",
    "password: %(password)s",
    "token: <your-token-here>",
    "password: <PASSWORD_1>",
  ])("unchanged: %s", (text) => {
    expect(redact(text)).toEqual({ text, count: 0 });
  });
});

describe("redactThenFlat", () => {
  const v = "Hunter2" + "Xyz9Qk";
  const pemLine = "7" + "Q".repeat(62);
  const pem = ["-----BEGIN " + "RSA PRIVATE KEY-----", pemLine, pemLine, "-----END " + "RSA PRIVATE KEY-----"].join("\n");

  const rows: [string, string, string][] = [
    ["password next line (flat-first)", "password:\nhunter2", "hunter2"],
    ["pretty JSON (flat-first)", `"password":\n"${v}"`, v],
    ["flag on next line (flat-first)", `--password\n${v}`, v],
    ["secret table (redact-first)", "| user | password |\n|---|---|\n| alice | hunter2secret |", "hunter2secret"],
    ["YAML list (redact-first)", `password:\n- "${v}"`, v],
    ["PEM (redact-first)", pem, pemLine],
  ];

  test.each(rows)("%s hides the secret", (_name, input, secret) => {
    const r = redactThenFlat(input);
    expect(r.text).not.toContain(secret);
    expect(r.text).toContain("[redacted");
    expect(r.text).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(r.count).toBeGreaterThan(0);
  });

  test("pass 2 count is 0 on an already-redacted placeholder", () => {
    const hidden = redactThenFlat("a [redacted:secret] b");
    expect(hidden.text).toBe("a [redacted:secret] b");
    expect(hidden.count).toBe(0);
  });

  test("a second pass over a two-pass result adds count 0", () => {
    const once = redactThenFlat("password:\nhunter2");
    expect(once.text).toBe("password: [redacted:secret]");
    expect(once.count).toBeGreaterThan(0);
    const twice = redactThenFlat(once.text);
    expect(twice.text).toBe(once.text);
    expect(twice.count).toBe(0);
  });
});

describe("every list item under a secret key (S-46 phase 4)", () => {
  const A = body(12, 41);
  const B = body(12, 42);
  const C = body(12, 43);
  const H = "[redacted:secret]";

  const rows: [string, string, string][] = [
    ["two bare items", `api_keys:\n  - ${A}\n  - ${B}`, `api_keys:\n  - ${H}\n  - ${H}`],
    ["three bare items", `password:\n  - ${A}\n  - ${B}\n  - ${C}`, `password:\n  - ${H}\n  - ${H}\n  - ${H}`],
    ["quoted items", `api_keys:\n  - "${A}"\n  - '${B}'`, `api_keys:\n  - "${H}"\n  - '${H}'`],
    ["nested deeper items", `secrets:\n  - ${A}\n    - ${B}\n  - ${C}`, `secrets:\n  - ${H}\n    - ${H}\n  - ${H}`],
    ["CRLF lines", `password:\r\n- ${A}\r\n- ${B}`, `password:\r\n- ${H}\r\n- ${H}`],
    ["tokens list of token-like values", `tokens:\n  - ${A}\n  - ${B}`, `tokens:\n  - ${H}\n  - ${H}`],
    ["tokens list, quoted", `tokens:\n  - "${A}"`, `tokens:\n  - "${H}"`],
    ["items stop at a blank line", `password:\n- ${A}\n\n- ${B}`, `password:\n- ${H}\n\n- ${B}`],
    ["items stop at a de-indent", `  password:\n    - ${A}\n  - ${B}`, `  password:\n    - ${H}\n  - ${B}`],
    ["items stop at a non-list line", `password:\n- ${A}\nnote ${B}\n- ${C}`, `password:\n- ${H}\nnote ${B}\n- ${C}`],
    ["prose item between secrets", `api_keys:\n- ${A}\n- see the docs\n- ${B}`, `api_keys:\n- ${H}\n- see the docs\n- ${H}`],
  ];
  for (const [name, input, want] of rows) {
    test(name, () => {
      expect(redact(input).text).toBe(want);
    });
  }

  const roundOne: [string, string, string][] = [
    ["R1 trailing spaces", `api_keys:\n  - ${A}  \n  - ${B}\t`, `api_keys:\n  - ${H}  \n  - ${H}\t`],
    ["R1 trailing YAML comment", `api_keys:\n  - ${A} # prod\n  - ${B}`, `api_keys:\n  - ${H} # prod\n  - ${H}`],
    ["R2 mapping item with the value below", `secrets:\n  - client_secret:\n      ${A}`, `secrets:\n  - client_secret:\n      ${H}`],
    ["R3 tab-indented item after spaces", `password:\n  - ${A}\n\t- ${B}`, `password:\n  - ${H}\n\t- ${H}`],
    ["R4 star bullet", `password:\n* ${A}`, `password:\n* ${H}`],
    ["R4 dash without space, strict value", `api_keys:\n- ${A}\n-${B}`, `api_keys:\n- ${H}\n-${H}`],
  ];
  for (const [name, input, want] of roundOne) {
    test(name, () => {
      expect(redact(input).text).toBe(want);
    });
  }

  const benign: [string, string][] = [
    ["prose-preceded bullets", "Reset password:\n- click save\n- open settings"],
    ["tokens of lexer words", "tokens:\n  - identifier\n  - keyword\n  - Number1"],
    ["tokens of CSS words", "tokens:\n  - color-primary\n  - spacing-large"],
    ["prose before tokens key", "The tokens:\n- " + body(12, 44)],
    ["a blank line before the list", "password:\n\n- " + body(12, 45)],
  ];
  for (const [name, input] of benign) {
    test(`benign: ${name}`, () => {
      expect(redact(input).text).toBe(input);
    });
  }
});

describe("vertical tab, form feed and NEL count as line breaks (S-46 review)", () => {
  for (const br of ["\v", "\f", "\u0085", "\u2028", "\u2029"]) {
    test(`password:${JSON.stringify(br)}value`, () => {
      const v = body(12, 61);
      for (const fn of [redactThenFlat, redactKeepBreaks]) {
        expect(fn(`password:${br}${v}`).text).not.toContain(v);
      }
    });
  }
});

describe("S-47 phase 1: dckr_pat tokens, SSHPASS, .env-* / .env_* paths", () => {
  const pat = "dckr" + "_pat_" + body(27, 71, B64URL);
  test("docker personal access token is redacted in free text and env", () => {
    for (const t of [`export X=${pat}`, `use ${pat} for login`, `{"a": "${pat}"}`]) {
      const r = redact(t);
      expect(r.text, t).not.toContain(pat);
      expect(r.count, t).toBeGreaterThan(0);
    }
    expect(redact(`X=${pat}`).text).toContain("[redacted:docker-token]");
    expect(redact("dckr_pat_short").text).toBe("dckr_pat_short");
  });

  test("SSHPASS is a secret word", () => {
    const v = body(12, 72);
    for (const t of [`SSHPASS=${v} sshpass -e ssh host`, `export SSHPASS=${v}`, `SSHPASS: ${v}`]) {
      expect(redact(t).text, t).not.toContain(v);
    }
    expect(redact("sshpass=1").text).toBe("sshpass=1");
  });

  test("isEnvFilePath: .env-* and .env_*", () => {
    for (const p of [".env-local", "a/.env_prod", "x\\.ENV-staging"]) expect(isEnvFilePath(p), p).toBe(true);
    for (const p of ["a/.envrc", "a/.envelope", "a/.environment"]) expect(isEnvFilePath(p), p).toBe(false);
  });
});

describe("S-47 phase 2: ldap, htpasswd, .pgpass, docker auth, ?key=", () => {
  const pw = body(14, 91);
  const hit = (t: string, secret = pw): void => {
    const r = redact(t);
    expect(r.text, t).not.toContain(secret);
    expect(r.count, t).toBeGreaterThan(0);
    expect(redact(r.text).text, `idempotent: ${t}`).toBe(r.text);
  };

  test("ldap tools: -w", () => {
    hit(`ldapsearch -x -H ldap://h -D cn=admin,dc=x -w ${pw} -b dc=x`);
    hit(`ldapsearch -x -w${pw} -b dc=x`);
    hit(`ldapmodify -D cn=a -w "${pw}" -f x.ldif`);
    hit(`ldapwhoami -w '${pw}'`);
    hit(`ldappasswd -D cn=a -w ${pw}x -s ${pw} uid=b`);
    hit(`ldappasswd -a ${pw} -s Other1Pass9 uid=b`);
    hit(`ldappasswd -a Other1Pass9 -s ${pw} uid=b`);
    expect(redact(`ldappasswd -a ${pw} -s ${pw}`).count).toBe(2);
  });

  test("ldap negatives", () => {
    for (const t of [
      "ldapsearch -x -W -D cn=admin -b dc=x",
      "ldapsearch -x -w $LDAP_PASSWORD -b dc=x",
      "ldapsearch -x -s sub -b dc=x",
      "grep -w needle file.txt",
      "ldapsearch -x -b dc=x; grep -w needle file.txt",
      "rg -w something src",
    ]) {
      expect(redact(t).text, t).toBe(t);
    }
  });

  test("htpasswd -b", () => {
    hit(`htpasswd -b .htpasswd alice ${pw}`);
    hit(`htpasswd -bc .htpasswd alice ${pw}`);
    hit(`htpasswd -nb alice ${pw}`);
    hit(`htpasswd -bn alice ${pw}`);
    hit(`htpasswd -B -C 12 -b .htpasswd alice ${pw}`);
    hit(`htpasswd -b .htpasswd alice "${pw}"`);
    hit(`htpasswd -b .htpasswd alice '${pw}' && echo done`);
    expect(redact(`htpasswd -b .htpasswd alice ${pw}`).text).toBe("htpasswd -b .htpasswd alice [redacted:secret]");
  });

  test("htpasswd negatives", () => {
    for (const t of [
      "htpasswd -c .htpasswd alice",
      "htpasswd -i .htpasswd alice",
      "htpasswd -v .htpasswd alice",
      "htpasswd -b .htpasswd alice $PASSWORD",
      "htpasswd -D .htpasswd alice",
    ]) {
      expect(redact(t).text, t).toBe(t);
    }
  });

  test(".pgpass lines", () => {
    hit(`db.internal:5432:appdb:appuser:${pw}`);
    hit(`*:*:*:appuser:${pw}`);
    hit(`10.0.0.5:5432:*:postgres:${pw}`);
    hit(`localhost:5432:app:user:${pw}\nother.host:5432:app:user:Zq8Lm2Nx7Rt4Wv`, "Zq8Lm2Nx7Rt4Wv");
    hit(`cat ~/.pgpass\ndb.internal:5432:appdb:appuser:pass word ${pw}`, pw);
    hit(`db\\:x.internal:5432:appdb:app\\:user:${pw}`);
    hit(`db.internal:5432:appdb:appuser:ab:${pw}`);
    hit(`# commented: db.internal:5432:appdb:appuser:${pw}`);
    hit(`note 7: db.internal:5432:appdb:appuser:${pw}`);
    expect(redact(`db.internal:5432:appdb:appuser:${pw}`).text).toBe("db.internal:5432:appdb:appuser:[redacted:secret]");
    expect(redact(`a.b:5432:d:u:${pw}\r\nnext`).text).toBe("a.b:5432:d:u:[redacted:secret]\r\nnext");
  });

  test(".pgpass negatives", () => {
    for (const t of [
      "host.internal:5432:db:user:*",
      "index.ts:42:5:err:msg",
      "src/a.ts:42:5:error:Something broke here",
      "aa:12:bb:cc:dd:ee",
      "fe80:0:0:0:1",
      "2026-12-02T09:04:42:a:b",
      "host:05432:db:user:secret1",
      "host:70000:db:user:secret1",
      "host:port:db:user:secret1",
      "host:5432:db:user:[redacted:secret]",
    ]) {
      expect(redact(t).text, t).toBe(t);
    }
  });

  test("docker config auth", () => {
    const auth = btoa("deploy:" + pw);
    hit(`{"auths": {"registry.example.test": {"auth": "${auth}"}}}`, auth);
    hit(`"auth":"${auth}"`, auth);
    hit(`{\\"auth\\":\\"${auth}\\"}`, auth);
    hit(`"auth": "${btoa("admin:pass")}"`, btoa("admin:pass"));
    expect(redact(`"auth": "${auth}"`).text).toBe('"auth": "[redacted:docker-auth]"');
  });

  test("docker auth negatives", () => {
    for (const t of ['"auth": "basicAuthentication"', '"auth": "true"', '"authors": ["Zq8Lm2Nx7Rt4Wv"]', '"auth": "' + btoa("nocolonhere1") + '"', '"auth": ""']) {
      expect(redact(t).text, t).toBe(t);
    }
  });

  test("URL ?key= and &key=", () => {
    hit(`https://maps.example.test/api?key=${pw}`);
    hit(`https://x.test/a?z=1&key=${pw}&q=2`);
    hit(`https://x.test/a?KEY=${pw}`);
    hit(`https://x.test/a?key=${pw}=`);
    hit(`https://x.test/a?z=1&amp;key=${pw}`);
    hit(`https://x.test/a?z=1\\u0026key=${pw}`);
    expect(redact(`https://x.test/a?z=1&key=${pw}&q=2`).text).toBe("https://x.test/a?z=1&key=[redacted:secret]&q=2");
    // the google key token rule still wins
    const g = "AI" + "za" + body(35, 92, B64URL);
    expect(redact(`https://x.test/a?key=${g}`).text).toBe("https://x.test/a?key=[redacted:google-key]");
  });

  test("URL key negatives", () => {
    for (const t of ["https://x.test/a?keyword=abcdefghij1", "https://x.test/a?apikeyx=1", "https://x.test/?key=short", "https://x.test/?key=${KEY_VALUE_X}", "https://x.test/?key=$API_KEY_VALUE", "https://x.test/?key=[redacted:secret]"]) {
      const out = redact(t).text;
      expect(out, t).toBe(t);
    }
  });
});

describe("S-47 phase 3: YAML block scalars under a secret key", () => {
  const A = body(12, 101);
  const B = body(13, 102);
  const P = "[redacted:secret]";
  const run = (t: string): string => redact(t).text;

  test("| > |- >- |+ >2- with content lines", () => {
    for (const ind of ["|", ">", "|-", ">-", "|+", ">+", "|2", ">2-", "|-2", "| # comment", ">-  # c"]) {
      const t = `password: ${ind}\n  ${A}\n  ${B}\nnext: 1`;
      const r = redact(t);
      // a pure block indicator (`>2-`) is never rewritten as a short secret value and adds no count
      expect(r.text, ind).toBe(`password: ${ind}\n  ${P}\n  ${P}\nnext: 1`);
      expect(r.count, ind).toBe(2);
    }
  });

  test("secret key variants and quoted keys", () => {
    expect(run(`secret_key: >-\n  ${A}`)).toBe(`secret_key: >-\n  ${P}`);
    expect(run(`"client_secret": |\n    ${A}`)).toBe(`"client_secret": |\n    ${P}`);
    expect(run(`api_key: |\n\t${A}`)).toBe(`api_key: |\n\t${P}`);
  });

  test("blank lines inside and leading blank lines", () => {
    expect(run(`password: |\n\n  ${A}\n\n  ${B}\nx: 1`)).toBe(`password: |\n\n  ${P}\n\n  ${P}\nx: 1`);
    expect(run(`password: |\n  \n  ${A}`)).toBe(`password: |\n  \n  ${P}`);
    expect(redact(`password: |\n\n  ${A}\n\n  ${B}`).count).toBe(2);
  });

  test("CRLF is preserved", () => {
    expect(run(`password: |\r\n  ${A}\r\n  ${B}\r\nnext: 1\r\n`)).toBe(`password: |\r\n  ${P}\r\n  ${P}\r\nnext: 1\r\n`);
  });

  test("stops before a de-indented sibling; nested indentation is content", () => {
    expect(run(`cfg:\n  password: |\n    ${A}\n      ${B}\n  other: ${A}x\nz: 1`)).toBe(
      `cfg:\n  password: |\n    ${P}\n      ${P}\n  other: ${A}x\nz: 1`,
    );
  });

  test("list item key: siblings are not touched", () => {
    const t = `users:\n  - password: |\n      ${A}\n    name: alice\n  - name: bob`;
    expect(run(t)).toBe(`users:\n  - password: |\n      ${P}\n    name: alice\n  - name: bob`);
  });

  test("idempotent and placeholder lines are skipped", () => {
    const once = redact(`password: |\n  ${A}\n  ${B}`);
    expect(redact(once.text).text).toBe(once.text);
    expect(redact(once.text).count).toBe(0);
  });

  test("a block at the end of the text without a newline", () => {
    expect(run(`password: |\n  ${A}`)).toBe(`password: |\n  ${P}`);
  });

  test("long blocks are redacted to the end (no cap)", () => {
    const lines = Array.from({ length: 500 }, (_, i) => `  line${i}${A}`);
    const out = run(`password: |\n${lines.join("\n")}\nafter: 1`);
    expect(out).not.toContain(A);
    expect(out.endsWith("\nafter: 1")).toBe(true);
    expect(redact(`password: |\n${lines.join("\n")}`).count).toBe(500);
  });

  test("keep-breaks and flat layers", () => {
    const t = `password: |\n  ${A}\n  ${B}\nnext: 1`;
    expect(redactKeepBreaks(t).text).not.toContain(A);
    expect(redactKeepBreaks(t).text).not.toContain(B);
    expect(redactThenFlat(t).text).not.toContain(A);
    expect(redactThenFlat(t).text).not.toContain(B);
  });

  test("stripped indent (display excerpts): lenient until a key line", () => {
    expect(run(`password: |\n${A}\n${B}\nnext: 1`)).toBe(`password: |\n${P}\n${P}\nnext: 1`);
    expect(run(`cfg:\n  password: |\n${A}\nother: 1`)).toBe(`cfg:\n  password: |\n${P}\nother: 1`);
    for (const fn of [redactKeepBreaks, redactThenFlat]) expect(fn(`password: |\n${A}`).text).not.toContain(A);
  });

  test("negatives: harmless keys and file-name keys", () => {
    for (const t of [
      `description: |\n  ${A}\n  ${B}`,
      `secret_key_file: |\n  ${A}`,
      `password: |\nnext: ${A}`,
      `password: |\n# ${A}`,
      `password: |\n- ${A}x`,
      `| password: |\n  ${A}`,
      `text mentions password: | here\n  ${A}`,
    ]) {
      expect(run(t), t).toBe(t);
    }
  });
});

describe("S-47 phase 4: repoDirs (physical and logical repository paths)", () => {
  test("every repoDirs entry becomes <repo>, longest first, duplicates ignored", () => {
    const opts = { repoDir: "/link/proj", repoDirs: ["/real/phys/proj", "/link/proj", "/real/phys/proj/sub"] };
    expect(redact("open /real/phys/proj/src/a.ts and /link/proj/b.ts", opts).text).toBe("open <repo>/src/a.ts and <repo>/b.ts");
    expect(redact("cd /real/phys/proj/sub/x", opts).text).toBe("cd <repo>/x");
    expect(redact("/real/phys/proj/sub", opts).count).toBe(1);
  });

  test("repoDirs alone works and word boundaries still apply", () => {
    expect(redact("/real/phys/proj2/a /real/phys/proj/a", { repoDirs: ["/real/phys/proj"] }).text).toBe("/real/phys/proj2/a <repo>/a");
  });
});

describe("long unquoted secret assignments", () => {
  test.each([299, 300, 301, 600])("redacts all %i characters before each delimiter", (length) => {
    const value = "0123456789abcdef".repeat(Math.ceil(length / 16)).slice(0, length);
    for (const delimiter of ["", " ", ", label=ordinary", "; label=ordinary", "); label=ordinary", "]\nlabel=ordinary", "}"]) {
      expect(redact("password=" + value + delimiter)).toEqual({ text: "password=[redacted:secret]" + delimiter, count: 1 });
    }
  });

  test("consumes a 16 MiB value without exhausting the regex stack", () => {
    const value = "0123456789abcdef".repeat(1 << 20);
    const result = redact("password=" + value + "; label=ordinary");
    const expected = "password=[redacted:secret]; label=ordinary";
    expect(result.text.length).toBe(expected.length);
    expect(result).toEqual({ text: expected, count: 1 });
  });

  test.each([
    "pQ7k".repeat(150) + "[suffix",
    "pQ7k".repeat(150) + "(suffix",
    "pQ7k".repeat(150) + "${suffix",
    "aa!".repeat(200) + "[suffix",
    "${" + "abcd".repeat(150) + "_value}",
    "a.b.".repeat(150) + "value",
    "[redacted:" + "abcd".repeat(150) + "]",
  ])("redacts a long value that resembles code or a placeholder", (value) => {
    const delimiter = /[}\]]$/.exec(value)?.[0] ?? "";
    const expected = "password=[redacted:secret]" + delimiter + "; label=ordinary";
    const result = redact("password=" + value + "; label=ordinary");
    expect(result).toEqual({ text: expected, count: 1 });
    expect(redact(result.text)).toEqual({ text: expected, count: 0 });
  });

  test("finds a long password nested in an unquoted ordinary assignment", () => {
    const value = "0123456789abcdef".repeat(40);
    expect(redact("cmd=password=" + value + " label=ordinary")).toEqual({
      text: "cmd=password=[redacted:secret] label=ordinary",
      count: 1,
    });
  });
});

describe("redact: bare key and named key with the value on the next line (redact-bare-key)", () => {
  // Rows of context/changes/redact-bare-key/plan.md: a bare `key` opener (`:`, `=`, `is`, `was`) for the entropy
  // context and a named key / bare `key:` line whose next line is one strict word of 16+ characters.
  const rows: [string, string, string][] = [
    ["key is <token>", "key is S3cr3tVpnToken0123456789", "key is [redacted:secret]"],
    ["the key is <token>", "the key is S3cr3tVpnToken0123456789", "the key is [redacted:secret]"],
    ["CR separator", "wireguard key\rS3cr3tVpnToken0123456789", "wireguard key\r[redacted:secret]"],
    ["<name> key\\n<token>", "wireguard key\nS3cr3tVpnToken0123456789", "wireguard key\n[redacted:secret]"],
    ["<name> key:\\n indented <token>", "wireguard key:\n  S3cr3tVpnToken0123456789", "wireguard key:\n  [redacted:secret]"],
  ];

  test.each(rows)("%s", (_name, input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text).text).toBe(once.text);
  });

  const unchanged: string[] = [
    "the key point is S3cr3tVpnToken0123456789",
    "press the key Ctrl1Shift2P",
    "the key is short",
    "the key is in the drawer",
    "key: value",
    "key: S3cr3tVpnToken0123456789",
    "key=S3cr3tVpnToken0123456789",
    "key:\nS3cr3tVpnToken0123456789",
    "const o = { key: someVariableName1, other: 2 };",
    "key: myConfigValue2024",
    "key = userSession2024Cache",
    "key:\nidentifierValueAlpha2024",
    "key is Important",
    "monkey: S3cr3tVpnToken0123456789",
    "hotkey=S3cr3tVpnToken0123456789",
    "wireguard key\nThe next paragraph explains it",
    "wireguard key\nImportant",
    "wireguard key\nShort1Ab",
    "primary key\nUserAccountId20241103",
    "the key\nS3cr3tVpnToken0123456789",
    "sort key:\nS3cr3tVpnToken0123456789",
    "primary key: createdAt2024Index",
    "sort key: userAccountId123",
    "foreign key is userProfile2024Value",
    "Object key: someLongVariableName1",
    "index key\nS3cr3tVpnToken0123456789",
  ];

  test.each(unchanged.map((t, i) => [`keep ${i + 1}`, t] as const))("unchanged: %s", (_name, input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
    expect(redact(once.text).text).toBe(once.text);
  });
});

/** `redact`, checked against the other two entry points: the same text, flattened by `redactThenFlat`. */
function everyEntryPoint(input: string): ReturnType<typeof redact> {
  const result = redact(input);
  expect(redactThenFlat(input).text, `redactThenFlat ${input}`).toBe(result.text.replace(/\s+/g, " ").trim());
  expect(redactKeepBreaks(input).text, `redactKeepBreaks ${input}`).toBe(result.text);
  return result;
}

describe("short values in lists under a secret key (redact-short-list)", () => {
  const H = "[redacted:secret]";
  const redact = everyEntryPoint;
  const values = ["hunter2", "s3cr3t", "abc123", "Tr0ub4d", "password123X"] as const;
  const keys = ["password", "passwords", "secrets", "api_keys"] as const;

  const shapes: { name: string; input: (k: string, v: string) => string; want: (k: string) => string }[] = [
    { name: "block plain", input: (k, v) => `${k}:\n- ${v}`, want: (k) => `${k}:\n- ${H}` },
    { name: "block quoted", input: (k, v) => `${k}:\n- "${v}"`, want: (k) => `${k}:\n- "${H}"` },
    { name: "block comment", input: (k, v) => `${k}:\n- ${v} # note`, want: (k) => `${k}:\n- ${H} # note` },
    { name: "block CRLF", input: (k, v) => `${k}:\r\n- ${v}`, want: (k) => `${k}:\r\n- ${H}` },
    { name: "flow list", input: (k, v) => `${k}: [${v}]`, want: (k) => `${k}: [${H}]` },
    { name: "flow quoted", input: (k, v) => `${k}: ["${v}"]`, want: (k) => `${k}: ["${H}"]` },
    { name: "JSON one-line", input: (k, v) => `"${k}": ["${v}"]`, want: (k) => `"${k}": ["${H}"]` },
    { name: "JSON multi-line", input: (k, v) => `"${k}": [\n  "${v}"\n]`, want: (k) => `"${k}": [\n  "${H}"\n]` },
    { name: "escaped JSON", input: (k, v) => `{\\"${k}\\": [\\"${v}\\"]}`, want: (k) => `{\\"${k}\\": [\\"${H}\\"]}` },
    { name: "truncated list", input: (k, v) => `${k}: [${v}, s3cr3t`, want: (k) => `${k}: [${H}, ${H}` },
    { name: "cut quoted item", input: (k, v) => `${k}: ["${v}", "s3cr3t`, want: (k) => `${k}: ["${H}", "${H}` },
  ];

  const rows: [string, string, string][] = [];
  for (const key of keys) {
    for (const value of values) {
      for (const shape of shapes) {
        rows.push([`${key} ${value} ${shape.name}`, shape.input(key, value), shape.want(key)]);
      }
    }
  }

  test.each(rows)("%s", (_name, input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(once.text).not.toContain("hunter2");
    expect(once.text).not.toContain("s3cr3t");
    expect(once.text).not.toContain("abc123");
    expect(once.text).not.toContain("Tr0ub4d");
    expect(once.text).not.toContain("password123X");
    expect(once.count).toBeGreaterThan(0);
    expect(redact(once.text).text).toBe(once.text);
    expect(redact(once.text).count).toBe(0);
    expect(once.text.split("\n").length).toBe(input.split("\n").length);
  });

  test('"passwords": ["swordfish"] hides the quoted letters-only item', () => {
    const input = `"passwords": ["swordfish"]`;
    const once = redact(input);
    expect(once.text).toBe(`"passwords": ["${H}"]`);
    expect(redact(once.text).count).toBe(0);
  });

  test("a secret list inside an object item is found", () => {
    const input = `{"secrets": [{"passwords": ["hunter2"]}]}`;
    const once = redact(input);
    expect(once.text).toBe(`{"secrets": [{"passwords": ["${H}"]}]}`);
    expect(once.text).not.toContain("hunter2");
  });

  test("an unclosed list ends before a later ordinary line", () => {
    const input = "passwords: [hunter2\nmode: safe";
    const once = redact(input);
    expect(once.text).toBe(`passwords: [${H}\nmode: safe`);
    expect(once.text).toContain("mode: safe");
  });

  test("an unclosed tokens list does not hide a later passwords list", () => {
    const input = `tokens: [12\npasswords: ["hunter2"]`;
    const once = redact(input);
    expect(once.text).toBe(`tokens: [12\npasswords: ["${H}"]`);
  });

  test("text after the list is still scanned", () => {
    const input = "passwords: [hunter2], token: abc123def";
    const once = redact(input);
    expect(once.text).toBe(`passwords: [${H}], token: ${H}`);
    expect(once.text).not.toContain("hunter2");
    expect(once.text).not.toContain("abc123def");
  });

  const readable: [string, string][] = [
    ["tokens flow numbers", "tokens: [12, 40]"],
    ["keys flow", "keys: [name, id]"],
    ["keys JSON", `"keys": ["name", "id"]`],
    ["secrets inherit", "secrets: [inherit]"],
    ["secrets env names", `secrets: ["DB_PASSWORD", "API_KEY"]`],
    ["empty passwords", "passwords: []"],
    ["password SQL types", "password: [string, string]"],
    ["secrets github action", "secrets: [${{ secrets.X }}" + "]"],
    ["max_tokens numbers", "max_tokens: [1024, 2048]"],
    ["tokens block numbers", "tokens:\n  - 12"],
    ["keys block", "keys:\n  - name"],
    ["password marker", "password: [redacted:secret]"],
    ["nested token marker", "passwords: [[redacted:github-token]]"],
    ["comprehension", "password = [x for x in items]"],
    ["unquoted letters-only JSON", 'password:\r\n      [one, two]'],
    ["block letters-only", "password:\n- Important"],
    ["block gpt model", "password:\n- gpt-4o-mini"],
    ["block path", "password:\n- config/db1.yml"],
  ];

  test.each(readable)("readable: %s", (_name, input) => {
    const once = redact(input);
    expect(once.text).toBe(input);
    expect(once.count).toBe(0);
  });

  const pwdBlockInputs = [
    "pwd:\n- .Xk29fLqP8aZ",
    "pwd:\n- /Xk29fLqP8aZ",
    "pwd:\n- ~Xk29fLqP8aZ",
    'pwd:\n- ".Xk29fLqP8aZ"',
    "pwd:\n- '/Xk29fLqP8aZ'",
    'pwd:\n- "~Xk29fLqP8aZ"',
    "PWD:\n- .Xk29fLqP8aZ",
    "PWD:\n- /Xk29fLqP8aZ",
    "PWD:\n- ~Xk29fLqP8aZ",
    'PWD:\n- ".Xk29fLqP8aZ"',
    "PWD:\n- '/Xk29fLqP8aZ'",
    'PWD:\n- "~Xk29fLqP8aZ"',
  ];

  test.each(pwdBlockInputs)("pwd block item stays hidden: %s", (input) => {
    const once = redact(input);
    expect(once.text).not.toContain("Xk29fLqP8aZ");
    expect(once.text).toContain(H);
    expect(once.count).toBeGreaterThan(0);
    expect(redact(once.text).count).toBe(0);
  });

  test("a non-plain item does not hide later secrets", () => {
    const rows: [string, string][] = [
      ["passwords: [foo bar, \"hunter2\"]", `passwords: [foo bar, "${H}"]`],
      ["passwords: [\"swordfish\", my value, \"hunter2\"]", `passwords: ["${H}", my value, "${H}"]`],
      ["passwords: [\"hunter2\" + x, \"s3cr3t\"]", `passwords: ["${H}" + x, "${H}"]`],
      ["passwords: [!!str hunter2, s3cr3t]", `passwords: [!!str ${H}, ${H}]`],
      ["passwords: [&a hunter2, *a, s3cr3t]", `passwords: [&a ${H}, *a, ${H}]`],
      ["secrets: [${{ secrets.X }}, hunter2]", `secrets: [\${{ secrets.X }}, ${H}]`],
    ];
    for (const [input, want] of rows) {
      const once = redact(input);
      expect(once.text, input).toBe(want);
      expect(once.text).not.toContain("hunter2");
      expect(once.text).not.toContain("s3cr3t");
      expect(once.text).not.toContain("swordfish");
    }
  });

  test("line comments in a multi-line array do not hide later secrets", () => {
    const first = "passwords: [\n  // staging\n  \"hunter2\"\n]";
    const after = "passwords: [\n  \"hunter2\",\n  // staging\n  \"s3cr3t\"\n]";
    const block = "passwords: [\n  /* staging */\n  \"hunter2\",\n  /* later */ \"s3cr3t\"\n]";
    const js = "const passwords = [\n  // staging\n  \"h7pQ2s\",\n  // staging\n  \"u6wN4t\"\n]";
    expect(redact(first).text).toBe(`passwords: [\n  // staging\n  "${H}"\n]`);
    expect(redact(after).text).toBe(`passwords: [\n  "${H}",\n  // staging\n  "${H}"\n]`);
    expect(redact(block).text).toBe(`passwords: [\n  /* staging */\n  "${H}",\n  /* later */ "${H}"\n]`);
    expect(redact(js).text).toBe(`const passwords = [\n  // staging\n  "${H}",\n  // staging\n  "${H}"\n]`);
  });

  test("a secret list inside a skipped string or expression is found", () => {
    const rows: [string, string][] = [
      [
        `{"secrets":[{"body": "{\\"passwords\\": [\\"hunter2\\"]}"}]}`,
        `{"secrets":[{"body": "{\\"passwords\\": [\\"${H}\\"]}"}]}`,
      ],
      ["secrets: ['passwords: [hunter2]']", `secrets: ['passwords: [${H}]']`],
      ["tokens = [f(passwords=[\"hunter2\"])]", `tokens = [f(passwords=["${H}"])]`],
      ["secrets: [{x: fn({passwords: [\"hunter2\"]})}]", `secrets: [{x: fn({passwords: ["${H}"]})}]`],
    ];
    for (const [input, want] of rows) {
      const once = redact(input);
      expect(once.text, input).toBe(want);
      expect(once.text).not.toContain("hunter2");
    }
  });

  test("round 2 inputs", () => {
    const rows: [string, string][] = [
      ['secrets: [/*.pem]\npasswords: ["hunter2"]', `secrets: [/*.pem]\npasswords: ["${H}"]`],
      ['passwords: [!!str "hunter2", &a "s3cr3t"]', `passwords: [!!str "${H}", &a "${H}"]`],
      [
        'secrets: [\n  {\n    "name": "x"\n  },\n  "hunter2"\n]',
        `secrets: [\n  {\n    "name": "x"\n  },\n  "${H}"\n]`,
      ],
      [
        'passwords: [\n  foo(\n    1\n  ),\n  "hunter2"\n]',
        `passwords: [\n  foo(\n    1\n  ),\n  "${H}"\n]`,
      ],
      ['secrets: ["use tokens: [12", "hunter2"]', `secrets: ["use tokens: [12", "${H}"]`],
      [
        'passwords: [\n  // passwords: ["swordfish"]\n  "hunter2"\n]',
        `passwords: [\n  // passwords: ["${H}"]\n  "${H}"\n]`,
      ],
      ["passwords: [don't use, hunter2]", `passwords: [don't use, ${H}]`],
      ['"db_password": ["swordfish"]', `"db_password": ["${H}"]`],
      ['"userPassword": ["swordfish"]', `"userPassword": ["${H}"]`],
      ['DB_PASSWORDS: ["swordfish"]', `DB_PASSWORDS: ["${H}"]`],
    ];
    for (const [input, want] of rows) {
      const once = redact(input);
      expect(once.text, input).toBe(want);
      expect(once.text.split("\n").length).toBe(input.split("\n").length);
      expect(redact(once.text).count).toBe(0);
    }
  });

  test("fat-arrow list items that main hides stay hidden", () => {
    const rows: { input: string; hidden: string[]; keep: string[] }[] = [
      { input: "passwords = ['db_password' => 'swordfish']", hidden: ["swordfish"], keep: ["db_password"] },
      { input: 'passwords = ["db_password" => "swordfish"]', hidden: ["swordfish"], keep: ["db_password"] },
      {
        input: "passwords = [\n  'db_password' => 'swordfish'\n]",
        hidden: ["swordfish"],
        keep: ["db_password"],
      },
      { input: "secrets = ['password1' => 'swordfish']", hidden: ["swordfish"], keep: ["password1"] },
      { input: 'secrets = ["password1" => "swordfish"]', hidden: ["swordfish"], keep: ["password1"] },
      {
        input: "secrets = [\n  'password1' => 'swordfish'\n]",
        hidden: ["swordfish"],
        keep: ["password1"],
      },
    ];
    const lists = ["passwords", "secrets"] as const;
    const keys = ["db_password", "password1", "user_password", "api_secret"] as const;
    const vals = ["swordfish", "s3cr3tx", "abc"] as const;
    const quotes = ["'", '"'] as const;
    const seps = [" => ", "=>", "  =>  "] as const;
    for (const list of lists) {
      for (const key of keys) {
        for (const val of vals) {
          for (const q of quotes) {
            for (const sep of seps) {
              const inner = `${q}${key}${q}${sep}${q}${val}${q}`;
              rows.push({ input: `${list} = [${inner}]`, hidden: [val], keep: [key] });
              rows.push({ input: `${list} = [\n  ${inner}\n]`, hidden: [val], keep: [key] });
            }
          }
        }
      }
    }
    expect(rows.length).toBeGreaterThanOrEqual(200);
    for (const row of rows) {
      const once = redact(row.input);
      for (const v of row.hidden) expect(once.text, row.input).not.toContain(v);
      for (const k of row.keep) expect(once.text, row.input).toContain(k);
    }
  });

  test("deeply nested lists and objects do not throw", () => {
    expect(() => redact("secrets: [" + '{"a":'.repeat(10_000))).not.toThrow();
    expect(() => redact("secrets: [" + "[".repeat(10_000))).not.toThrow();
  });
});

describe("short lists: the scan reads finished text (redact-short-list review)", () => {
  const H = "[redacted:secret]";
  const redact = everyEntryPoint;
  const nl = "\\n";
  const q = '\\"';

  // [name, input, values that must not stay]
  const hidden: [string, string, string[]][] = [
    ["regression: token word before a piped value", "secrets: [token1 aB3dE5fG7hI9jK1l|x]", ["aB3dE5fG7hI9jK1l"]],
    ["regression: quoted token word and piped value", 'secrets: ["token1 aB3dE5fG7hI9jK1l|x"]', ["aB3dE5fG7hI9jK1l"]],
    ["regression: api2token before a quoted value", 'secrets: [api2token "aB3dE5fG7hI9jK1l|x"]', ["aB3dE5fG7hI9jK1l"]],
    ["regression: escaped pass quote in a tokens list", `tokens:[ pass:${q}zq7x jKabc123`, ["zq7x"]],
    ["regression: long pass value with token=", "pass:[3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9&token=swordfish=ter2", ["swordfish"]],
  ];

  test.each(hidden)("%s", (_name, input, values) => {
    const once = redact(input);
    for (const v of values) expect(once.text).not.toContain(v);
    expect(redact(once.text)).toEqual({ text: once.text, count: 0 });
  });

  // [name, input, exact output]
  const exact: [string, string, string][] = [
    ["block comment on its own lines", 'passwords: [\n  /*\n   * staging\n   */\n  "hunter2",\n]', `passwords: [\n  /*\n   * staging\n   */\n  "${H}",\n]`],
    ["comment line with a comma between items", 'passwords: [\n  "hunter2"\n  // , x\n  , "s3cr3t"\n]', `passwords: [\n  "${H}"\n  // , x\n  , "${H}"\n]`],
    ["trailing comment after a comma", 'passwords: ["swordfish", // a\n  "mackerel"]', `passwords: ["${H}", // a\n  "${H}"]`],
    ["// comment before a letters-only item", 'passwords: [\n  // staging\n  "swordfish"\n]', `passwords: [\n  // staging\n  "${H}"\n]`],
    ["# comment before a letters-only item", 'passwords: [\n  # staging\n  "swordfish"\n]', `passwords: [\n  # staging\n  "${H}"\n]`],
    ["block comment before a letters-only item", 'passwords: [\n  /* staging */\n  "swordfish"\n]', `passwords: [\n  /* staging */\n  "${H}"\n]`],
    ["literal newlines in a string", `"passwords: [${nl}  hunter2${nl}]"`, `"passwords: [${nl}  ${H}${nl}]"`],
    ["literal newlines in escaped JSON", `{${q}passwords${q}: [${nl}  hunter2,${nl}  abc123${nl}]}`, `{${q}passwords${q}: [${nl}  ${H},${nl}  ${H}${nl}]}`],
    ["literal newlines in a content field", `{"content":"passwords = [${nl}    'hunter2',${nl}    'swordfish'${nl}]"}`, `{"content":"passwords = [${nl}    '${H}',${nl}    '${H}'${nl}]"}`],
    ["backtick item", "passwords: [`hunter2`]", `passwords: [\`${H}\`]`],
    ["brackets inside a quoted value", '"passwords": ["aB3(dE5)fG7"]', `"passwords": ["${H}"]`],
    ["open bracket inside a quoted value", '"passwords": ["p@ss(w0rd"]', `"passwords": ["${H}"]`],
    ["final backslash", `{${q}secrets${q}: [${q}hunter2\\`, `{${q}secrets${q}: [${q}${H}\\`],
    ["ternary", 'passwords: [prod ? "s3cr3t" : "abc123"]', `passwords: [prod ? "${H}" : "${H}"]`],
  ];

  test.each(exact)("%s", (_name, input, expected) => {
    const once = redact(input);
    expect(once.text).toBe(expected);
    expect(redact(once.text)).toEqual({ text: once.text, count: 0 });
  });
});
describe("short lists: nothing the rules hide comes back (redact-short-list)", () => {
  const heads = ["secrets: [", "passwords = [", "tokens:[ ", '{\\"passwords\\": [', "api_keys: [\n  ", "pass:["];
  const words = ["token1 ", "api2token ", "pass:", "password=", "token=", "Bearer ", "key is ", "# ", "// ", "/* "];
  const values = ["aB3dE5fG7hI9jK1l|x", '"zq7xjKabc123Lm"', '\\"swordfish9Q', "3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9&token=swordfish=ter2", "hunter2"];
  const lists = ["passwords:\n- hunter2\n- swordfish", "pass:\n- y755", "secrets:\n  - s3cr3t # note", 'api_keys:\r\n- "abc123"'];
  const after = ["\nkeys: aB3dE5fG7hI9jK1lM3nO5", "\nkey\nk95GHCmNLaKX2UJT", "\nkey is\nk95GHCmNLaKX2UJT", "\ntoken\n3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9"];
  const tags = ["password", "secret", "apiKey"];
  const inputs = [
    ...heads.flatMap((h) => words.flatMap((w) => values.map((v) => `${h}${w}${v}`))),
    ...lists.flatMap((l) => after.flatMap((a) => [`${l}${a}`, ...tags.map((t) => `<${t}>\n${l}${a}\n</${t}>`)])),
  ];

  // The old rules: `redactRules` and the two flattening entry points built from it as on main.
  const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
  const oldThenFlat = (s: string) => {
    const first = /[\r\n]/.test(s) ? redactRules(s) : { text: s, count: 0 };
    const second = redactRules(flat(first.text));
    return { text: second.text, count: first.count + second.count };
  };
  const oldKeepBreaks = (s: string) => {
    const kept = redactRules(s);
    const flattened = oldThenFlat(s);
    return /[\r\n]/.test(s) && flattened.count > kept.count ? flattened : kept;
  };

  test.each([
    ["redact", redact, redactRules],
    ["redactThenFlat", redactThenFlat, oldThenFlat],
    ["redactKeepBreaks", redactKeepBreaks, oldKeepBreaks],
  ] as const)(`%s: ${inputs.length} generated inputs`, (_name, entry, oldEntry) => {
    expect(inputs.length).toBeGreaterThanOrEqual(360);
    for (const input of inputs) {
      const old = oldEntry(input).text;
      const now = entry(input).text;
      // Every word the rules removed is still absent.
      for (const word of input.match(/[A-Za-z0-9]{4,}/g) ?? []) {
        if (!old.includes(word)) expect(now, input).not.toContain(word);
      }
      // Every short value of a block list is hidden.
      for (const value of ["hunter2", "y755", "s3cr3t", "abc123"]) if (input.includes(`- ${value}`) || input.includes(`- "${value}"`)) expect(now, input).not.toContain(value);
      expect(entry(now), input).toEqual({ text: now, count: 0 });
    }
  });
});

describe("short lists: block items on finished text (redact-short-list review)", () => {
  const H = "[redacted:secret]";
  const fns = { redact, redactThenFlat, redactKeepBreaks };
  const next = "passwords:\n- hunter2\nkeys: aB3dE5fG7hI9jK1lM3nO5";
  const xml = "<password>\npasswords:\n- hunter2\n- swordfish\n</password>";
  const key = "pass:\n- y755\nkey\nk95GHCmNLaKX2UJT";
  const references = [
    "apiKeys: [process.env.API_KEY_1, process.env.API_KEY_2]",
    'apiKeys = [os.environ["KEY1"], os.environ["KEY2"]]',
    "api_keys: [$KEY1, ${KEY2}]",
  ];

  // [function, input, exact output]; where main hides something, its output is what is pinned.
  const rows: [keyof typeof fns, string, string][] = [
    ["redact", next, `passwords:\n- ${H}\nkeys: aB3dE5fG7hI9jK1lM3nO5`],
    ["redactThenFlat", next, `passwords: - ${H} keys: ${H}`],
    ["redactKeepBreaks", next, `passwords: - ${H} keys: ${H}`],
    ["redact", xml, `<password>\n${H}\n</password>`],
    ["redactThenFlat", xml, `<password> ${H} </password>`],
    ["redactKeepBreaks", xml, `<password>\n${H}\n</password>`],
    ["redactThenFlat", key, `pass: - ${H} key ${H}`],
    ["redactKeepBreaks", key, `pass: - ${H} key ${H}`],
    ...references.flatMap((r) => (Object.keys(fns) as (keyof typeof fns)[]).map((f): [keyof typeof fns, string, string] => [f, r, r])),
  ];

  test.each(rows)("%s %j", (fn, input, expected) => {
    const once = fns[fn](input);
    expect(once.text).toBe(expected);
    expect(fns[fn](once.text)).toEqual({ text: once.text, count: 0 });
  });
});

describe("redactThenFlat hides list items, not the same words elsewhere", () => {
  test.each([
    [
      'const passwords = ["test", "admin", "root"];\nRun the test suite as admin, then test the root path.',
      'const passwords = ["[redacted:secret]", "[redacted:secret]", "[redacted:secret]"]; Run the test suite as admin, then test the root path.',
    ],
    ["secrets:\n  - db1pass\nservices:\n  db1pass:\n    image: x", "secrets: - [redacted:secret] services: db1pass: image: x"],
    ["passwords:\n- hunter2\n(hunter2) aaaaaaaa: b", "passwords: - [redacted:secret] (hunter2) aaaaaaaa: b"],
    ["passwords:\n- hunter2\n(hunter2) aaaaaaaaa: b", "passwords: - [redacted:secret] (hunter2) aaaaaaaaa: b"],
  ])("%j", (input, expected) => {
    expect(redactThenFlat(input).text).toBe(expected);
  });

  test.each([
    [
      'const passwords = [\n  // staging\n  "hunter2",\n];\nconst roles = ["editor", "viewer"];',
      'const passwords = [ // staging "[redacted:secret]", ]; const roles = ["editor", "viewer"];',
    ],
    ['PASSWORDS = [\n    "hunter2",  # prod\n]\nUse python311, then run step2.', 'PASSWORDS = [ "[redacted:secret]", # prod ] Use python311, then run step2.'],
    ['passwords: [\n  "a1b2", // x] y\n  "swordfish"\n]\nmode: node18', 'passwords: [ "[redacted:secret]", // x] y "[redacted:secret]" ] mode: node18'],
  ])("a line comment does not keep a closed list open: %j", (input, expected) => {
    const once = redactThenFlat(input).text;
    expect(once).toBe(expected);
    expect(redactThenFlat(once)).toEqual({ text: once, count: 0 });
  });

  test("redactKeepBreaks reads a line separator inside a list as a line break", () => {
    const out = redactKeepBreaks("passwords:\u2028- hunter2\u2028- s3cr3t").text;
    expect(out).not.toMatch(/hunter2|s3cr3t/);
  });
});

describe("short lists: spans are carried into flattened text by position (redact-short-list review)", () => {
  const H = "[redacted:secret]";
  const forList = 'passwords: [\n  "for",\n  "get",\n  "new"\n]\nfor (const x of list) { const y = new Foo(); get(y); }';
  const listOf = (...items: string[]): string => `passwords: [\n  ${items.map((v) => `"${v}"`).join(",\n  ")}\n]\n`;
  const flatList = (n: number): string => `passwords: [ ${Array.from({ length: n }, () => `"${H}"`).join(", ")} ] `;

  const rows: [string, typeof redactThenFlat, string, string][] = [
    ["key check offset", redactThenFlat, 'passwords:\n- hunter2\npasswords: [\n  "swordfish\n] xxxxxxx:', `passwords: - ${H} passwords: [ "${H} ] xxxxxxx:`],
    ["key check offset", redactKeepBreaks, 'password:\n"otherpw"\npasswords:\n- hunter2\npasswords: [\n  "swordfish\n] xxxxxxx:', `password: "${H}" passwords: - ${H} passwords: [ "${H} ] xxxxxxx:`],
    ["a key that equals an item", redactThenFlat, "passwords:\n- hunter2\n- a1b2\na1b2: safe", `passwords: - ${H} - ${H} a1b2: safe`],
    ["a later head keeps its key", redactThenFlat, 'passwords:\n- hunter2\npasswords: [\n  "pass"\n]\npass:\n\n[a1b2]', `passwords: - ${H} passwords: [ "${H}" ] pass: [${H}]`],
    ["ordinary code words", redactThenFlat, forList, `${flatList(3)}for (const x of list) { const y = new Foo(); get(y); }`],
    ["contractions", redactThenFlat, `${listOf("don", "can")}I don't think we can't do this.`, `${flatList(2)}I don't think we can't do this.`],
    ["a quoted contraction", redactThenFlat, `${listOf("don")}"don't touch this"`, `${flatList(1)}"don't touch this"`],
    ["a Windows path", redactThenFlat, `${listOf("temp")}C:\\temp`, `${flatList(1)}C:\\temp`],
    ["a literal escape", redactThenFlat, `${listOf("n1a2")}foo\\n1a2`, `${flatList(1)}foo\\n1a2`],
    ["a URL port", redactThenFlat, `${listOf("8080")}http://localhost:8080`, `${flatList(1)}http://localhost:8080`],
    ["a glued item", redactThenFlat, "passwords:\n- hunter2\n-s3cr3t", `passwords: - ${H} -${H}`],
    ["a glued item", redactKeepBreaks, 'password:\n"otherpw"\npasswords:\n- hunter2\n-s3cr3t', `password: "${H}" passwords: - ${H} -${H}`],
    ["a quoted item cut at the line end", redactThenFlat, 'passwords: [\n  "aB3(dE5)fG7\n]', `passwords: [ "${H} ]`],
    ["# inside a list is a value", redact, 'passwords: [#hunter2]\nusers: ["alice", "bob"]', `passwords: [${H}]\nusers: ["alice", "bob"]`],
    ["# colour changes nothing", redact, 'passwords: [#fff]\nusers: ["alice", "bob"]', 'passwords: [#fff]\nusers: ["alice", "bob"]'],
    ["subscripts", redact, 'passwords = [row["password"], row["salt"]]', 'passwords = [row["password"], row["salt"]]'],
  ];

  test.each(rows)("%s %#", (_name, entry, input, expected) => {
    const once = entry(input);
    expect(once.text).toBe(expected);
    expect(entry(once.text)).toEqual({ text: once.text, count: 0 });
  });
});

describe("a bracket in a line comment closes a list only in flattened text (redact-flat-comment)", () => {
  const fns = { redact, redactThenFlat, redactKeepBreaks };
  const everywhere: [string, string][] = [
    [String.raw`passwords: [\n  "a1b2", // x] y\n  "swordfish"\n]\nmode: node18`, String.raw`passwords: [\n  "[redacted:secret]", // x] y\n  "[redacted:secret]"\n]\nmode: node18`],
    [String.raw`{"content": "passwords: [\n  // note ]\n  \"hunter2\"\n]"}`, String.raw`{"content": "passwords: [\n  // note ]\n  \"[redacted:secret]\"\n]"}`],
    ['passwords: [ [ "a1b2" // note ], /* ] */ "hunter2" ]', 'passwords: [ [ "[redacted:secret]" // note ], /* ] */ "[redacted:secret]" ]'],
  ];
  for (const fn of ["redact", "redactThenFlat", "redactKeepBreaks"] as const) {
    test.each(everywhere)(`${fn}: %s`, (input, expected) => {
      const text = fn === "redactThenFlat" ? expected.replace(/ +/g, " ") : expected;
      expect(fns[fn](input).text).toBe(text);
      expect(fns[fn](text)).toEqual({ text, count: 0 });
    });
  }

  test("redact does not flatten, so the comment runs to the end of the line", () => {
    expect(redact("passwords: [ # prod] hunter2").text).toBe("passwords: [ # prod] [redacted:secret]");
  });
});
