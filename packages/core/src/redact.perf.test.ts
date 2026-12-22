import { describe, expect, test } from "vitest";
import { redact, trimPartialSecret } from "./redact.js";
import { redactKeepBreaks, redactThenFlat } from "./redact.js";

// Every secret-like input below is assembled at test time from a deterministic pseudo-random body, so that no file
// of the repository contains a complete realistic secret (fixture secret scan, push protection).

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const B64URL = ALNUM + "-_";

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

describe("redact: performance (1 MB adversarial inputs)", () => {
  const MB = 1_000_000;
  const SMALL = MB / 4;
  const RUNS = 3;
  /**
   * Absolute ceiling. Catastrophic backtracking makes a 1 MB input take seconds even on a fast machine; a healthy
   * linear scan stays in the tens or low hundreds of milliseconds, so this leaves room for a heavily loaded CPU.
   */
  const HARD_CEILING_MS = 5_000;
  /**
   * Some cases legitimately do more work than the benign baseline (cookies, env lines). Catastrophic backtracking
   * costs orders of magnitude more than that, so a generous ratio still catches it while tolerating CPU load.
   */
  const BASELINE_RATIO = 80;
  /** 4x the input must not cost more than 8x the time; quadratic growth would be at least 16x. */
  const SCALING_RATIO = 8;
  /** Timings below this are too small to compare reliably. */
  const NOISE_FLOOR_MS = 100;

  const OPTIONS: { usernames?: string[]; repoDir?: string; envFile?: boolean }[] = [
    {},
    { usernames: ["jack"], repoDir: "/home/jack/app", envFile: true },
  ];

  // Ordinary prose that triggers no rule: its runtime is the cost of the linear passes under the current CPU load.
  const BENIGN_UNIT = "The quick brown fox jumps over the lazy dog and then rests by the river. ";
  const benign = (size: number): string => BENIGN_UNIT.repeat(Math.ceil(size / BENIGN_UNIT.length)).slice(0, size);
  const BENIGN_MB = benign(MB);

  /** The adversarial corpus at `size` bytes; running the same shapes at 1 MB and 256 KB exposes super-linear growth. */
  function buildCases(size: number): [string, string][] {
    const rep = (unit: string): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    return [
      ["alphabet run", rep(ALNUM)],
      ["single char run", "a".repeat(size)],
      ["random run with digits", body(size, 110, B64URL)],
      ["sk- repeated", rep("sk-")],
      ["sk-ant- repeated", rep("sk-" + "ant-")],
      ["sk- then near-matches", rep("sk-" + "a".repeat(19) + " ")],
      ["eyJ repeated", rep("eyJ")],
      ["eyJ. repeated", rep("eyJ.")],
      ["eyJ segments never closed", rep("eyJ" + "a".repeat(10) + ".")],
      ["AKIA repeated", rep("AKIA")],
      ["ghp_ near-matches", rep("gh" + "p_" + "a".repeat(10) + " ")],
      ["Bearer spaces", rep("Bearer" + " ".repeat(1000))],
      ["Bearer short tokens", rep("Bearer abc ")],
      ["authorization repeated", rep("authorization:")],
      ["token= repeated", rep("token=")],
      ["token: spaces", rep("token:" + " ".repeat(500))],
      ["password near-matches", rep('password: "' + "a".repeat(400))],
      ["key ident chains", rep("a.b-c_d.e-f_g.")],
      ["scheme separators", rep("://")],
      ["scheme user chain", rep("a://" + "u".repeat(150) + ":" + "p".repeat(150))],
      ["at signs", rep("a@")],
      ["email near-matches", rep("a.b@c.d.e.f.g.h.i.j.k.")],
      ["cookie repeated", rep("cookie:")],
      ["cookie long", rep("cookie:" + "a=b;".repeat(500))],
      ["PEM begin repeated", rep("-----BEGIN A-----")],
      ["PEM begin without label", rep("-----BEGIN -----")],
      ["PEM end repeated", rep("-----END A-----")],
      ["PEM begin with body", ("-----BEGIN " + "PRIVATE KEY-----\n" + "A".repeat(size)).slice(0, size)],
      ["PEM many blocks", rep("-----BEGIN A-----\nx\n-----END A-----\n")],
      ["home prefixes", rep("/home/")],
      ["home near-matches", rep("/home/" + "a".repeat(70) + "/")],
      ["root prefixes", rep("/root")],
      ["cli flags", rep("--token ")],
      ["cli flags near-matches", rep("--token aaaa ")],
      ["env lines", rep("SOME_ENV_VARIABLE_NAME=some value\n")],
      ["env-like comments", rep("# A=b\n")],
      ["env lines with long indentation", rep(" ".repeat(300) + "A=b\n")],
      ["equals padding", rep("a====")],
      ["slashes", rep("/a/")],
      ["many newlines", "\n".repeat(size)],
      ["many spaces", " ".repeat(size)],
      ["unicode", rep("日本語 ")],
      ["ldapsearch repeated", rep("ldapsearch -x ")],
      ["ldapsearch long flag scan", rep("ldapsearch " + "-x ".repeat(200))],
      ["htpasswd repeated", rep("htpasswd -b ")],
      ["htpasswd long operands", rep("htpasswd -b " + "a ".repeat(300))],
      ["pgpass colons", rep("a:1:b:c:")],
      ["pgpass escaped colons", rep("a\\:\\:\\:b:1:c:d:" + "e".repeat(50) + "\n")],
      ["pgpass many lines", rep("host.example.test:5432:db:user:pw1\n")],
      ["auth repeated", rep('"auth": "')],
      ["auth long base64", rep('"auth": "' + "A".repeat(400) + '"')],
      ["key= repeated", rep("?key=")],
      ["key= long value", rep("&key=" + "a".repeat(500))],
      ["block scalar keys repeated", rep("password: |\n")],
      ["block scalar one huge block", ("password: |\n" + rep("  " + "ab1 ".repeat(40) + "\n")).slice(0, size)],
      ["block scalar nested keys", rep("  - password: >-\n      ")],
      ["block scalar blank lines", ("password: |\n" + "\n".repeat(size)).slice(0, size)],
    ];
  }

  const cases = buildCases(MB);
  const smallCases = buildCases(SMALL);

  /**
   * Runs every function `RUNS` times, interleaved so all measurements see the same load, and returns each one's
   * minimum. The minimum discards scheduler delays and GC pauses caused by other suites on the same machine, while a
   * genuine slowdown shows up in every run.
   */
  function bestTimes(fns: (() => void)[]): number[] {
    const best = fns.map(() => Number.POSITIVE_INFINITY);
    for (let r = 0; r < RUNS; r++) {
      for (let i = 0; i < fns.length; i++) {
        const t0 = performance.now();
        fns[i]!();
        best[i] = Math.min(best[i]!, performance.now() - t0);
      }
    }
    return best;
  }

  /** Fails if `ms` is too slow in absolute terms, grows super-linearly with input size, or dwarfs the benign baseline. */
  function expectFast(label: string, ms: number, smallMs: number, baselineMs: number): void {
    const detail = `${label}: ${ms.toFixed(0)} ms at 1 MB, ${smallMs.toFixed(0)} ms at 256 KB, benign baseline ${baselineMs.toFixed(0)} ms`;
    expect(ms, `hard ceiling - ${detail}`).toBeLessThan(HARD_CEILING_MS);
    expect(ms, `scaling (super-linear growth) - ${detail}`).toBeLessThan(Math.max(SCALING_RATIO * smallMs, NOISE_FLOOR_MS));
    expect(ms, `ratio to benign baseline - ${detail}`).toBeLessThan(Math.max(BASELINE_RATIO * baselineMs, NOISE_FLOOR_MS));
  }

  test.each(cases.map(([name, text], i) => [name, text, smallCases[i]![1]] as const))(
    "%s",
    { timeout: 60_000 },
    (_name, text, smallText) => {
      expect(text.length).toBe(MB);
      expect(smallText.length).toBe(SMALL);
      for (const o of OPTIONS) {
        const [baselineMs, ms, smallMs] = bestTimes([
          () => void redact(BENIGN_MB, o),
          () => void redact(text, o),
          () => void redact(smallText, o),
        ]) as [number, number, number];
        expectFast(_name, ms, smallMs, baselineMs);
      }
    },
  );

  test("user name and repo dir occurrences", { timeout: 60_000 }, () => {
    const o = { usernames: ["jack"], repoDir: "/home/jack/app" };
    const text = "jack /home/jack/app ".repeat(Math.ceil(MB / 20)).slice(0, MB);
    const small = text.slice(0, SMALL);
    let r!: ReturnType<typeof redact>;
    const [baselineMs, ms, smallMs] = bestTimes([
      () => void redact(BENIGN_MB, o),
      () => void (r = redact(text, o)),
      () => void redact(small, o),
    ]) as [number, number, number];
    expectFast("user name and repo dir occurrences", ms, smallMs, baselineMs);
    expect(r.count).toBeGreaterThan(1000);
  });

  test("a mixed realistic 1 MB log", { timeout: 60_000 }, () => {
    const o = { usernames: ["jack"], repoDir: "/home/jack/git/app" };
    const line = `{"type":"tool_result","text":"ran pnpm test in /home/jack/git/app ok, token_count=12 id 3f2b8c1e-9d4a-4b7e-8a61-2c5d7e9f0a1b"}\n`;
    const text = line.repeat(Math.ceil(MB / line.length)).slice(0, MB);
    const small = text.slice(0, SMALL);
    const [baselineMs, ms, smallMs] = bestTimes([
      () => void redact(BENIGN_MB, o),
      () => void redact(text, o),
      () => void redact(small, o),
    ]) as [number, number, number];
    expectFast("mixed realistic log", ms, smallMs, baselineMs);
  });

  test("1 MB line of password quote repeats", { timeout: 60_000 }, () => {
    const text = 'password="'.repeat(Math.ceil(MB / 10)).slice(0, MB);
    expect(text.length).toBe(MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("1 MB open secret value", { timeout: 60_000 }, () => {
    const text = `password="${"z".repeat(MB - 10)}`;
    expect(text.length).toBe(MB);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([() => void (r = redact(text))]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).toBe('password="[redacted:secret]');
    expect(r.text).not.toContain("zzz");
  });

  test("1 MB of 20000 lines, each with an escaped secret", { timeout: 60_000 }, () => {
    const unit = '{\\"password\\": \\"hunter2 words\\"} x\\"y\\" tail\n';
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    const small = text.slice(0, SMALL);
    expect(text.length).toBe(MB);
    expect(text.split("\n").length).toBeGreaterThan(20000);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([
      () => void (r = redact(text)),
      () => void redact(small),
    ]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).not.toContain("hunter2");
    expect(redact(r.text).text).toBe(r.text);
  });

  test("1 MB open cookie value", { timeout: 60_000 }, () => {
    const text = `Cookie: session="${"z".repeat(MB - 17)}`;
    expect(text.length).toBe(MB);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([() => void (r = redact(text))]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).toBe("Cookie: session=[redacted:cookie]");
    expect(r.text).not.toContain("zzz");
    expect(redact(r.text).text).toBe(r.text);
  });

  test("1 MB line of quoted cookie segments", { timeout: 60_000 }, () => {
    const text = `Cookie: ${'session="v"; '.repeat(Math.ceil(MB / 13)).slice(0, MB - 8)}`;
    expect(text.length).toBe(MB);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([() => void (r = redact(text))]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).not.toContain('"v"');
    expect(r.text).toContain("session=[redacted:cookie]");
    expect(redact(r.text).text).toBe(r.text);
  });

  test.each([
    ["repeated cookie heads with a quote", 'cookie:"'],
    ["repeated cookie lines with an open quote", 'Cookie: session="x\n'],
  ])("1 MB of %s", { timeout: 60_000 }, (_name, unit) => {
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test.each([
    ["one authorization token", `Authorization: Bearer ${"a1".repeat(MB / 2)}`],
    ["repeated authorization headers", "authorization: x ".repeat(MB / 17)],
  ])("1 MB of %s", { timeout: 60_000 }, (_name, text) => {
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("1 MB glued-tail chain after a redacted value", { timeout: 60_000 }, () => {
    const head = 'password="[redacted:secret]"';
    const text = (head + 'x"'.repeat(500_000)).slice(0, MB);
    const small = head + 'x"'.repeat(1000);
    expect(text.length).toBe(MB);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([
      () => void (r = redact(text)),
      () => void redact(small),
    ]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).toBe(head);
  });

  test.each([
    ["password=\\n repeats", "password=\n"],
    ["password=\\nZq9Xv7Lm2P\\n repeats", "password=\nZq9Xv7Lm2P\n"],
  ])("1 MB of %s", { timeout: 60_000 }, (_name, unit) => {
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test.each([
    ["repeated short words in authorization header", ("Authorization: Bearer abc123def456 " + "xyz ".repeat(Math.ceil(MB / 4))).slice(0, MB)],
    ["repeated long tokens in authorization header", ("Authorization: Bearer " + "ZmFrZVNlY3JldFZhbHVlMTIz ".repeat(Math.ceil(MB / 25))).slice(0, MB)],
  ])("1 MB header value of %s", { timeout: 60_000 }, (_name, text) => {
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("1 MB of | password |\\n repeats", { timeout: 60_000 }, () => {
    const unit = "| password |\n";
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("1 MB of | a | password |\\n|---|---|\\n followed by 1 MB of | x | y |\\n", { timeout: 60_000 }, () => {
    const headUnit = "| a | password |\n|---|---|\n";
    const dataUnit = "| x | y |\n";
    const text =
      headUnit.repeat(Math.ceil(MB / headUnit.length)).slice(0, MB) +
      dataUnit.repeat(Math.ceil(MB / dataUnit.length)).slice(0, MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test.each([
    ["`the ssh key ` repeats", "the ssh key "],
    ["`wireguard key: ` repeats", "wireguard key: "],
  ])("1 MB of %s", { timeout: 60_000 }, (_name, unit) => {
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    expect(text.length).toBe(MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("200 KB multi-line text through redactKeepBreaks and redactThenFlat", { timeout: 60_000 }, () => {
    const unit = "password:\n  - " + body(12, 77) + "\nnote line of prose here\n";
    const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
    const [keep, flat] = bestTimes([() => void redactKeepBreaks(text), () => void redactThenFlat(text)]);
    expect(keep, `${keep!.toFixed(0)} ms`).toBeLessThan(1_500);
    expect(flat, `${flat!.toFixed(0)} ms`).toBeLessThan(1_500);
  });

  test("trimPartialSecret on a delimiter-heavy run", { timeout: 60_000 }, () => {
    const run = "=,".repeat(MB / 2) + "ghp_abcDEF";
    const text = `cmd ${run}`;
    expect(run.length).toBeGreaterThanOrEqual(MB);
    const [ms] = bestTimes([() => void trimPartialSecret(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(trimPartialSecret(text)).toBe("cmd");
  });
  test.each([
    ["unterminated CSI", "[" + "1;".repeat(MB / 2)],
    ["unterminated OSC", "]8;;" + "x".repeat(MB)],
    ["unterminated DCS", "P" + "x".repeat(MB)],
    ["many ESC openers", "]\x1b".repeat(MB / 2)],
  ])("1 MB of ESC + %s", { timeout: 60_000 }, (_name, tail) => {
    const text = "\x1b" + tail;
    expect(text.length).toBeGreaterThanOrEqual(MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(2_000);
  });

  test("1 MB unterminated CSI followed by a token", { timeout: 60_000 }, () => {
    const tok = "gh" + "p_" + body(36, 32);
    const text = "\x1b[" + "1;".repeat(MB / 2) + ` ${tok}`;
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(2_000);
    expect(redact(text).text).not.toContain(tok.slice(4, 16));
  });

  test("a long unterminated CSI or OSC before a token does not hide it", () => {
    const tok = "gh" + "p_" + body(36, 31);
    const E = String.fromCharCode(27);
    const r = redact(`${E}[${"1;".repeat(5_000)}\n${tok}`);
    expect(r.text).not.toContain(tok.slice(4, 16));
    const r2 = redact(`${E}[${"1;".repeat(5_000)} ${tok}`);
    expect(r2.text).not.toContain(tok.slice(4, 16));
    const o = redact(`${E}]8;;${"x".repeat(5_000)};${tok}`);
    expect(o.text).not.toContain(tok.slice(4, 16));
  });

  test.each([
    ["`key is ` repeats", "key is "],
    ["`wireguard key\\n` repeats", "wireguard key\n"],
  ])("1 MB of %s", { timeout: 60_000 }, (_name, unit) => {
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    expect(text.length).toBe(MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("1 MB flow list under a password key", { timeout: 60_000 }, () => {
    const item = '"a1b2",';
    const text = ("password: [" + item.repeat(Math.ceil(MB / item.length)) + "]").slice(0, MB);
    expect(text.length).toBe(MB);
    let r!: ReturnType<typeof redact>;
    const [ms] = bestTimes([() => void (r = redact(text))]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
    expect(r.text).not.toContain("a1b2");
    expect(redact(r.text).text).toBe(r.text);
  });

  test("1 MB unclosed password: [ heads", { timeout: 60_000 }, () => {
    const unit = "password: [";
    const text = unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    expect(text.length).toBe(MB);
    const [ms] = bestTimes([() => void redact(text)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(500);
  });

  test("100,000 nested list and object levels do not throw", { timeout: 60_000 }, () => {
    const nestedList = "password: [" + "[".repeat(100_000);
    const nestedObj = "secrets: [" + '{"a":'.repeat(100_000);
    expect(() => redact(nestedList)).not.toThrow();
    expect(() => redact(nestedObj)).not.toThrow();
    const [ms] = bestTimes([() => void redact(nestedList), () => void redact(nestedObj)]);
    expect(ms, `${ms!.toFixed(0)} ms`).toBeLessThan(2_000);
  });
});

describe("redact: comment markers on one line before U+2028 (redact-short-list)", () => {
  test.each([" #", " //"])("1 MB of %j stays linear", { timeout: 60_000 }, (unit) => {
    const text = "passwords: [" + unit.repeat(Math.ceil((1 << 20) / unit.length)) + "\u2028x\ny";
    const start = performance.now();
    redact(text);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("redact: list readers stay linear (redact-short-list)", () => {
  const rows: [string, typeof redact, string][] = [
    ["literal \\n after a block list", redactThenFlat, "passwords:\n- hunter2\n" + "\\n".repeat(1 << 18)],
    ["# heads on comment lines", redact, "passwords: [x\n" + "# passwords: [x\n".repeat(1 << 14)],
    ["// heads on comment lines", redact, "passwords: [x\n" + "// passwords: [x\n".repeat(1 << 14)],
    ["/* */ heads on comment lines", redact, "passwords: [x\n" + "/* passwords: [x */\n".repeat(1 << 14)],
    ["unclosed /* heads", redact, "/* passwords: [x\n".repeat(1 << 14)],
    ["/* heads with one close at the end", redact, "/* passwords: [x\n".repeat(1 << 14) + "*/"],
  ];

  test.each(rows)("%s", { timeout: 120_000 }, (_name, entry, text) => {
    const start = performance.now();
    entry(text);
    expect(performance.now() - start).toBeLessThan(1_500);
  });
});
