import { describe, expect, test } from "vitest";
import { redact } from "./redact.js";
import { dropControlsKeepEscapes, stripAnsi, stripDroppedControls } from "./redact.js";

// Table of contexts x secret shapes. Every secret is assembled at test time from fragments and a deterministic
// body, so that no file of the repository contains a complete realistic secret (fixture secret scan).

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const B64URL = ALNUM + "-_";
const UPPER_DIGIT = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function body(n: number, seed: number, alphabet = ALNUM): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    s += alphabet[(x >>> 8) % alphabet.length];
  }
  return "7" + s.slice(1, n - 1) + "Q";
}

const SHAPES: Array<[string, string]> = [
  ["aws access key id", "AK" + "IA" + body(16, 1, UPPER_DIGIT)],
  ["github pat", "gh" + "p_" + body(36, 2)],
  ["vault token", "hvs" + "." + body(24, 3)],
  ["discord bot token", "MTA4NjQ5ODc2NTQzMjEwOTg3Ng" + "." + "GxYz12" + "." + "AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
  ["jwt", "ey" + "J" + body(30, 4, B64URL) + "." + "ey" + "J" + body(50, 5, B64URL) + "." + body(43, 6, B64URL)],
  ["random 20-char mixed", body(20, 7)],
  ["password with dollar signs", "$" + "uper$" + "ecret99"],
];

// URL passwords cannot hold a bare `/`, `@` or space; none of the shapes does. A `$`-leading value is a literal there too.
const CONTEXTS: Array<[string, (s: string) => string, string[]?]> = [
  ["key=value", (s) => `export API_TOKEN=${s}`],
  ["yaml", (s) => `password: ${s}`],
  ["json", (s) => `{"client_secret": "${s}"}`],
  ["cli flag", (s) => `deploy --password ${s} --env prod`],
  ["url", (s) => `postgres://admin:${s}@db.internal:5432/app`],
  // A bearer token never starts with `$`; the dollar shape is covered by the API-key header.
  ["header bearer", (s) => `Authorization: Bearer ${s}`, ["password with dollar signs"]],
  ["header x-api-key", (s) => `X-Api-Key: ${s}`],
  ["xml", (s) => `<password>${s}</password>`],
  ["netrc", (s) => `machine example.test login deploy password ${s}`],
  ["fat arrow", (s) => `'password' => '${s}',`],
  ["fat arrow symbol", (s) => `config[:token] = { :token => "${s}" }`],
  ["default after ||", (s) => `const t = process.env.API_TOKEN || "${s}";`],
  ["default after ??", (s) => `const t = process.env.API_TOKEN ?? "${s}";`],
  ["default getenv", (s) => `token = getenv("API_TOKEN", "${s}")`],
  ["default os.environ.get", (s) => `password = os.environ.get("DB_PASSWORD", "${s}")`],
  ["docker login", (s) => `docker login -u deploy -p ${s} registry.example.test`],
  ["redis-cli", (s) => `redis-cli -h cache.internal -a ${s} ping`],
  ["sshpass", (s) => `sshpass -p ${s} ssh host.internal`],
];

export const CORPUS: Array<{ name: string; text: string; secret: string }> = CONTEXTS.flatMap(([cn, wrap, skip]) =>
  SHAPES.filter(([sn]) => !skip?.includes(sn)).map(([sn, secret]) => ({ name: `${cn} / ${sn}`, text: wrap(secret), secret })),
);

describe("redact corpus (context x shape)", () => {
  test.each(CORPUS)("$name", ({ text, secret }) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(r.count).toBeGreaterThan(0);
    // idempotent: a second pass over redacted text changes nothing
    expect(redact(r.text).text).toBe(r.text);
  });
});

describe("redact corpus: single tools and contexts", () => {
  test.each([
    ["mysql -p glued", "mysql -u root -pHunter2Secret9 mydb", "Hunter2Secret9"],
    ["netrc multi-line", "machine h\nlogin u\npassword Zq8Lm2Nx7Rt4\n", "Zq8Lm2Nx7Rt4"],
    ["xml apiKey", "<apiKey>Zq8Lm2Nx7Rt4Wv</apiKey>", "Zq8Lm2Nx7Rt4Wv"],
    ["xml secret with attribute", '<secret type="text">Zq8Lm2Nx7Rt4Wv</secret>', "Zq8Lm2Nx7Rt4Wv"],
    ["xml token", "<token>Zq8Lm2Nx7Rt4Wv</token>", "Zq8Lm2Nx7Rt4Wv"],
    ["fat arrow double quotes", '"api_key" => "Zq8Lm2Nx7Rt4Wv"', "Zq8Lm2Nx7Rt4Wv"],
    ["default, single quotes", "const k = process.env.SECRET_KEY || 'Zq8Lm2Nx7Rt4Wv';", "Zq8Lm2Nx7Rt4Wv"],
    ["default, python environ.get", 'os.environ.get("API_KEY", "Zq8Lm2Nx7Rt4Wv")', "Zq8Lm2Nx7Rt4Wv"],
    ["default, ruby fetch", 'ENV.fetch("API_TOKEN", "Zq8Lm2Nx7Rt4Wv")', "Zq8Lm2Nx7Rt4Wv"],
  ])("redacts: %s", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(r.count).toBeGreaterThan(0);
  });
});

describe("redact corpus: ordinary text stays unchanged", () => {
  test.each([
    "Reset your password from the account settings page.",
    "The password must be at least 12 characters long.",
    "We rotate the token every 90 days and store it in the vault.",
    "<password>YOUR_PASSWORD</password>",
    "<secret>CHANGE_ME</secret>",
    "<token>${API_TOKEN}</token>",
    "<apiKey>your-api-key</apiKey>",
    "<password></password>",
    "<password>[redacted:secret]</password>",
    "'password' => env('DB_PASSWORD'),",
    "'password' => $password,",
    ":token => ENV['API_TOKEN']",
    "const t = process.env.API_TOKEN || undefined;",
    "const t = process.env.API_TOKEN ?? null;",
    "const t = process.env.API_TOKEN || process.env.FALLBACK_TOKEN;",
    'token = getenv("API_TOKEN", "")',
    'password = os.environ.get("DB_PASSWORD", None)',
    'const port = process.env.PORT || "3000";',
    'const name = process.env.APP_NAME ?? "lgtm-review";',
    'host = os.environ.get("DB_HOST", "localhost")',
    'level = getenv("LOG_LEVEL", "info")',
    "docker login -u deploy --password-stdin registry.example.test",
    "docker run -p 8080:80 nginx",
    "redis-cli -h cache.internal -p 6379 ping",
    "sshpass -p $SSH_PASSWORD ssh host.internal",
    "docker login -u deploy -p ${REGISTRY_PASSWORD} registry.example.test",
    "machine example.test login deploy password ${NETRC_PASSWORD}",
    "machine example.test login deploy",
    "the login password prompt appears after the machine boots",
    "<name>demo</name>",
    "<div class=\"password\">Enter your password</div>",
    "'password.required' => 'The password field is required.',",
    "'password' => 'password',",
    "const user = users.find((u) => token => token.value);",
    "const f = (password) => password.length > 8;",
    "$name = $_ENV['APP_NAME'] ?? 'lgtm-review';",
    'const key = process.env.API_KEY_FILE || "/etc/app/key.pem";',
    "machine learning models, login password reset flow",
    "docker login registry.example.test",
    "docker build -p . -t app",
    "redis-cli -a",
    "<title>Reset your password</title>",
    "<password>CHANGE_ME</password>",
    "<secret>changeme</secret>",
    "<password>********</password>",
  ])("unchanged: %s", (text) => {
    expect(redact(text)).toEqual({ text, count: 0 });
  });
});

describe("review round 1", () => {
  const HUNTER = "Hunter2SecretPw9";
  const LONG = "A1b2C3d4".repeat(75);

  test.each([
    "<passwordPolicy>strict</passwordPolicy>",
    "<passwordHint>Use your birthday</passwordHint>",
    "<tokenType>Bearer</tokenType>",
    "<secretName>db-main</secretName>",
    "<tokenExpiresIn>3600</tokenExpiresIn>",
    "<passwordMinLength>128</passwordMinLength>",
    "<token_type>bearer-x</token_type>",
    "'password' => 'The password field is required.',",
    "'password' => 'Your password is incorrect.',",
    "'token' => 'Token has expired',",
    "'password' => 'The password must be at least :min characters.',",
    "password: Config.PasswordMaxLength256",
    "<password>replace-with-a-strong-password</password>",
    "<apiKey>your_api_key_here</apiKey>",
    "postgres://admin:${DB_PASSWORD}@localhost/app",
    "postgres://admin:%DB_PASSWORD%@localhost/app",
    "postgres://admin:$(cat /run/pw)@localhost/app".replace(" ", ""),
    "postgres://admin:{{db_password}}@localhost/app",
  ])("unchanged: %s", (text) => {
    expect(redact(text)).toEqual({ text, count: 0 });
  });

  test.each([
    ["xml: secret word ends the tag (camelCase)", `<dbPassword>${HUNTER}</dbPassword>`],
    ["xml: client_secret", `<client_secret>${HUNTER}</client_secret>`],
    ["xml: apiToken", `<apiToken>${HUNTER}</apiToken>`],
    ["doc placeholder prefix with a literal after it", "<password>example.Hunter2xyzABC</password>"],
    ["doc placeholder prefix, underscore", "<secret>sample_9fA2xQ7mLpWv4NbYz</secret>"],
    ["xml value on the following lines", `<password>\n${HUNTER}\n</password>`],
    ["xml value above the old cap", `<token>${LONG}</token>`],
    ["xml cdata over lines", `<secret><![CDATA[\n${HUNTER}\n]]></secret>`],
    ["netrc default", "default login bob password hunter2xyz"],
    ["netrc default, new lines", "default\nlogin bob\npassword hunter2xyz"],
    ["url, unclosed ${", `postgres://admin:\${${HUNTER}@localhost/app`],
    ["url, unclosed {{", `postgres://admin:{{${HUNTER}@localhost/app`],
    ["url, unclosed $(", `postgres://admin:$(${HUNTER}@localhost/app`],
    ["url, percent word", `postgres://admin:%${HUNTER}%@localhost/app`],
    ["fat arrow passphrase of lowercase words", "'password' => 'correct horse battery staple',"],
    ["fat arrow sentence-like value with digits", "'password' => 'Pa55 word 9 here',"],
    ["dotted value, token-like segment", "password: hvs." + "CAESIJ7xk2mQpLr9tWv4NbYz"],
  ])("redacts: %s", (_n, text) => {
    const r = redact(text);
    expect(r.count).toBeGreaterThan(0);
    expect(r.text).not.toContain(HUNTER);
    expect(r.text).not.toContain(LONG);
    expect(r.text).not.toContain("hunter2xyz");
    expect(r.text).not.toMatch(/example\.Hunter|sample_9fA|correct horse|Pa55 word|CAESIJ7/);
    expect(redact(r.text).text).toBe(r.text);
  });

  test("xml: line count is kept when a multi-line value is redacted", () => {
    const r = redact(`<password>\n${HUNTER}\n</password>`);
    expect(r.text.split("\n").length).toBe(3);
  });
});

describe("redact corpus: S-47 phase 1 shapes", () => {
  const pat = "dckr" + "_pat_" + body(27, 81, B64URL);
  test.each([
    ["docker pat in env", `export REGISTRY_X=${pat}`, pat],
    ["docker pat in prose", `login with ${pat} now`, pat],
    ["SSHPASS env", "export SSHPASS=" + body(12, 82), body(12, 82)],
  ])("%s", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(redact(r.text).text).toBe(r.text);
  });
});

describe("redact corpus: S-47 phase 2 shapes", () => {
  test.each(
    SHAPES.flatMap(([sn, s]) => [
      [`ldapsearch / ${sn}`, `ldapsearch -x -D cn=admin -w ${s} -b dc=x`, s],
      [`htpasswd / ${sn}`, `htpasswd -b .htpasswd alice ${s}`, s],
      [`pgpass / ${sn}`, `db.internal:5432:app:appuser:${s}`, s],
      [`url key / ${sn}`, `https://api.example.test/v1?z=1&key=${s}`, s],
    ]),
  )("%s", (_n, text, secret) => {
    const r = redact(text as string);
    expect(r.text).not.toContain(secret as string);
    expect(redact(r.text).text).toBe(r.text);
  });
});

describe("redact corpus: S-47 review round 1", () => {
  const pw = body(14, 91);
  const gone = (text: string, secret = pw): void => {
    const r = redact(text);
    expect(r.text, text).not.toContain(secret);
    expect(redact(r.text).text).toBe(r.text);
  };
  const kept = (text: string): void => {
    expect(redact(text).text, text).toBe(text);
  };

  test.each([
    ["!vault tag", `password: !vault |\n  ${pw}\nnext: 1`],
    ["anchor", `db_password: &pw |\n  ${pw}\nnext: 1`],
    ["!!binary", `password: !!binary |\n  ${pw}\nnext: 1`],
    ["tag and anchor", `password: !x &a >-\n  ${pw}\nnext: 1`],
  ])("block scalar with node properties: %s", (_n, text) => gone(text));

  test("lenient block: prose and a fence after an unindented block are kept", () => {
    const text = `password: |\n${pw}\n\nThis is ordinary prose after a blank line.\n\`\`\`\ncode here\n\`\`\``;
    const r = redact(text);
    expect(r.text).not.toContain(pw);
    expect(r.text).toContain("This is ordinary prose after a blank line.");
    expect(r.text).toContain("code here");
  });

  test("lenient block stops at a fence, ---, ... and a closing brace", () => {
    for (const stop of ["```", "~~~", "---", "...", "}", "]"]) {
      const r = redact(`password: |\n${pw}\n${stop}\nordinary prose line here`);
      expect(r.text, stop).not.toContain(pw);
      expect(r.text, stop).toContain("ordinary prose line here");
    }
  });

  test.each([
    "localhost:3000:api:users:loaded fine",
    "redis:6379:0:keys:list",
    "test:1:describe:it:passed in 3ms",
    "Makefile:12:3:warning:unused",
    "Dockerfile:3:1:error:bad thing",
    "2026-12-02T12:34:56:a:bcdef",
    "a\\:b:70000:db:u:pw12",
    "see db.internal:5432:app:appuser:pw12345 above",
  ])("pgpass negative or anchored: %s", (text) => {
    if (text.startsWith("see ")) {
      expect(redact(text).text).toBe(text);
      return;
    }
    kept(text);
  });

  test("pgpass: an echo prefix and a password with spaces", () => {
    gone(`echo db.internal:5432:app:appuser:${pw} >> ~/.pgpass`, pw);
    gone(`  "db.internal:5432:app:appuser:${pw} with spaces"`, pw);
  });

  test("ldap and htpasswd command names in any case", () => {
    gone(`LDAPSEARCH -x -w ${pw} -b dc=x`);
    gone(`HTPASSWD -b f alice ${pw}`);
  });

  test.each([
    `htpasswd.exe -b f alice ${pw}`,
    `htpasswd -bC12 f alice ${pw}`,
    `htpasswd -b -- f alice ${pw}`,
    `htpasswd -b f alice -${pw}`,
    `htpasswd -nb alice -${pw}`,
  ])("htpasswd variant: %s", (text) => gone(text));

  test.each([
    `ldapsearch -xw ${pw} -b dc=x`,
    `ldapsearch -x -w-${pw} -b dc=x`,
    `ldapsearch -Zxw ${pw} -b dc=x`,
  ])("ldap variant: %s", (text) => gone(text));

  test("block indicators like >2- are not rewritten as values", () => {
    const text = `password: >2-\n  ${pw}\nnext: 1`;
    const r = redact(text);
    expect(r.text).not.toContain(pw);
    expect(r.count).toBe(1);
    const t2 = redact(`pass: |-2\n  ${pw}\n`);
    expect(t2.count).toBe(1);
  });
});

// ---------------------------------------------------------------- ANSI wrappers (S-56, R8)

const E = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const MIN_BODY = 8;

/** True when a run of `MIN_BODY` characters of the secret's body survives in `text`. */
function leaksBody(text: string, secret: string): boolean {
  const core = secret.slice(-Math.min(secret.length, 24));
  for (let i = 0; i + MIN_BODY <= core.length; i++) if (text.includes(core.slice(i, i + MIN_BODY))) return true;
  return false;
}

const ANSI_WRAPPERS: Array<[string, (s: string) => string]> = [
  ["csi colour", (s) => `${E}[31m${s}${E}[0m`],
  ["nested csi", (s) => `${E}[1m${E}[31m${s}${E}[0m${E}[0m`],
  ["csi split mid-token", (s) => `${s.slice(0, 10)}${E}[0m${s.slice(10)}`],
  ["osc 8 link, BEL", (s) => `${E}]8;;http://example.test${BEL}${s}${E}]8;;${BEL}`],
  ["osc 8 link, ST", (s) => `${E}]8;;http://example.test${E}\\${s}${E}]8;;${E}\\`],
  ["charset designation", (s) => `${E}(B${s}${E}(B`],
  ["dcs string", (s) => `${E}Pq1;2${E}\\${s}`],
];

const ANSI_SHAPES = SHAPES.filter(([n]) => n !== "password with dollar signs");

describe("redact through ANSI wrappers", () => {
  const rows = ANSI_WRAPPERS.flatMap(([wn, wrap]) => ANSI_SHAPES.map(([sn, secret]) => ({ name: `${wn} / ${sn}`, wrap, secret })));
  test.each(rows)("$name", ({ wrap, secret }) => {
    const text = `export API_TOKEN=${wrap(secret)} done`;
    const r = redact(text);
    expect(leaksBody(r.text, secret), r.text).toBe(false);
    expect(redact(r.text).text).toBe(r.text);
  });

  test.each(ANSI_WRAPPERS)("password value, %s", (_n, wrap) => {
    const pw = "hunter" + "2xyz9";
    const r = redact(`password=${wrap(pw)}`);
    expect(r.text).not.toContain(pw);
    expect(r.text).toContain("[redacted:");
  });

  test("a secret inside an OSC 8 URL is not left behind", () => {
    const tok = "gh" + "p_" + body(36, 21);
    const r = redact(`${E}]8;;http://x/?t=${tok}${BEL}click${E}]8;;${BEL}`);
    expect(r.text).not.toContain(tok.slice(4, 16));
    expect(r.text).toBe("click");
    const pw = "hunter" + "2xyz9";
    expect(redact(`${E}]8;;http://x/?t=${pw}${BEL}click${E}]8;;${BEL}`).text).toBe("click");
  });

  const T = {
    ghp: "gh" + "p_" + body(36, 41),
    akia: "AK" + "IA" + body(16, 42, UPPER_DIGIT),
    sk: "sk" + "-proj-" + body(40, 43, B64URL),
  };
  const NESTED: Array<[string, string, string]> = [
    ["CSI with two semicolons and a space", `${E}[1;1; ${T.ghp}`, T.ghp],
    ["CSI and a space", `${E}[ ${T.ghp}`, T.ghp],
    ["CSI with params glued to a token", `${E}[1;1;${T.ghp}`, T.ghp],
    ["charset designation glued to a token", `${E}(${T.ghp}`, T.ghp],
    ["CSI final byte eats a key char", `${E}[${T.akia}`, T.akia],
    ["charset designation eats a key char", `${E}(${T.akia}`, T.akia],
    ["CSI glued to sk-proj", `${E}[${T.sk}`, T.sk],
    ["CSI and a quoted value", `${E}[31 "${T.akia}"`, T.akia],
    ["CSI and a flag", `deploy ${E}[31 --password hunter2xyz9`, "hunter2xyz9"],
    ["nested CSI", `${E}[${E}[0m31m${T.akia}`, T.akia],
    ["OSC with a CSI inside", `${E}]8;;http://x${E}[0m${BEL}${T.akia}`, T.akia],
  ];
  test.each(NESTED)("%s", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text, JSON.stringify(r.text)).not.toContain(secret.slice(2, 14));
    expect(r.text).toContain("[redacted");
    expect(redact(r.text).text).toBe(r.text);
  });
  test("stripAnsi removes nested sequences", () => {
    expect(stripAnsi(`${E}[${E}[0m31mx`)).toBe("x");
  });

  test("deeply nested formatting is removed in one normalization", () => {
    const nested = "left" + (E + "[").repeat(256) + "0m".repeat(256) + "right";
    expect(stripAnsi(nested)).toBe("leftright");
    const result = redact(nested).text;
    expect(result).toBe("leftright");
    expect(redact(result).text).toBe(result);
  });

  test.each([
    ["cursor style with a space intermediate", E + "[2 q"],
    ["CSI with several intermediate bytes", E + "[1 !$p"],
    ["CSI with a long parameter list", E + "[" + "1;".repeat(40) + "0m"],
    ["ST-terminated OSC", E + "]8;;https://example.test" + E + "\\"],
    ["ST-terminated DCS", E + "Pdisplay metadata" + E + "\\"],
    ["OSC with nested formatting", E + "]8;;link" + E + "[0m" + BEL],
  ])("removes %s on display paths", (_name, sequence) => {
    const input = sequence + "hello";
    expect(stripAnsi(input)).toBe("hello");
    expect(redact(dropControlsKeepEscapes(input)).text).toBe("hello");
  });

  test("a bare ESC plus a letter is not a sequence", () => {
    expect(stripAnsi(`a${E}b${E}[31mc`)).toBe(`a${E}bc`);
  });

  test("text without ESC is returned as is", () => {
    const s = "plain text (B [31m";
    expect(stripAnsi(s)).toBe(s);
  });

  test("stripDroppedControls strips ANSI, then controls", () => {
    expect(stripDroppedControls(`a${E}[31mb${E}c\u0000d\te\n`)).toBe("abcd\te\n");
  });
});

// ---------------------------------------------------------------- quoted values with brackets (S-56, R9)

describe("quoted secret values that contain ( [ {", () => {
  const SECRET_ROWS: Array<[string, string, string]> = [
    ["yaml, paren", `password: "abc(def1"`, "abc(def1"],
    ["env, bracket", `PASSWORD='p[ss]w0rd'`, "p[ss]w0rd"],
    ["json, mixed", `{"client_secret": "a[b(c9"}`, "a[b(c9"],
    ["yaml, space", `password: "p(ss) w0rd"`, "p(ss) w0rd"],
    ["yaml, brace", `password: "abc{def1"`, "abc{def1"],
    ["leading paren", `password: "(abc12"`, "(abc12"],
    ["whole bracket", `password: "[abc12]"`, "[abc12]"],
    ["marker with trailing text", `password: "[redacted]draft"`, "draft"],
    ["incomplete marker", `password: '[redacted:sample'`, "sample"],
    ["unclosed template", `password: "{{abc123"`, "{{abc123"],
    ["reference prefix", `password: "\${VAR}secret9"`, "secret9"],
    ["placeholder prefix", `password: "<x>secret9"`, "secret9"],
    ["command substitution", `password: "$(echo sample)"`, "sample"],
    ["named percent format", `password: "%(sample)s"`, "sample"],
    ["two templates", `password: "{{ a }} {{ b }}"`, "{{ a }}"],
    ["nested braces", `password: "{{ {sample} }}"`, "sample"],
    ["call-looking value", `password: "getPassword()"`, "getPassword()"],
  ];
  test.each(SECRET_ROWS)("%s is redacted", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(r.text).toContain("[redacted:");
    expect(redact(r.text).text).toBe(r.text);
  });

  test.each([
    ["placeholder", `password: "[redacted:secret]"`],
    ["untyped marker", `password: "[redacted]"`],
    ["typed marker", `password: '[redacted:sample-kind_2]'`],
    ["angle placeholder", `password: "<your-password>"`],
    ["env reference", `password: "\${VAR}"`],
    ["template", `password: "{{ secrets.db }}"`],
    ["dotted env", `password: "process.env.DB_PASSWORD"`],
  ])("%s stays", (_n, text) => {
    expect(redact(text).text).toBe(text);
  });

  test.each([
    ["template sequence", `password: "{{a}}hunter2xyz9{{b}}"`, "hunter2xyz9"],
    ["templates around a literal", `password: "{{ x }}hunter2{{ y }}"`, "hunter2"],
    ["reference with a default", `password: "\${DB_PASS:-p(ss)w0rd9}"`, "p(ss)w0rd9"],
  ])("%s is redacted", (_n, text, secret) => {
    const r = redact(text);
    expect(r.text).not.toContain(secret);
    expect(r.text).toContain("[redacted:");
  });
  test.each([
    ["{{ secrets.db }}", `password: "{{ secrets.db }}"`],
    ["${DB_PASSWORD}", `password: "\${DB_PASSWORD}"`],
  ])("%s stays", (_n, text) => {
    expect(redact(text).text).toBe(text);
  });

  test("unquoted values with brackets are unchanged (known gap)", () => {
    expect(redact("password=abc(def1").text).toBe("password=abc(def1");
  });
});
