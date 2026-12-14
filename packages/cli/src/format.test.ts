import { describe, expect, test } from "vitest";
import { Analysis } from "@lgtm/core";
import type { RedactOptions, SessionAnalysis } from "@lgtm/core";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatText, redactAnalysis } from "./format.js";
import { repoDirOpts } from "./paths.js";

function session(id: string, startedAt: string | null, extra: Partial<SessionAnalysis> = {}): SessionAnalysis {
  return {
    sessionId: id,
    title: "A title",
    branch: "main",
    startedAt,
    prompts: [
      {
        index: 0,
        uuid: "u",
        text: "fix the bug",
        status: "failing",
        reason: "pnpm test failed: boom",
        files: [{ path: "src/a.ts", kind: "M", added: 3, removed: 1, maybeIncomplete: false }],
        partial: false,
        timeSplit: { readMs: 0, writeMs: 0, checkMs: 0, fixMs: 0 },
        activeMs: 0,
        headline: "No timing data",
        hints: [],
        recommendation: "read-flagged",
      },
    ],
    warnings: [],
    ...extra,
  };
}

describe("formatText", () => {
  test("shows status, reason, files, counts", () => {
    const t = formatText([session("abcdef123456", "2026-01-01T00:00:00Z")], { color: false, dir: "/x" });
    expect(t).toContain("abcdef12");
    expect(t).toContain("1 prompt(s): 1 failing");
    expect(t).toContain("failing    fix the bug");
    expect(t).toContain("pnpm test failed: boom");
    expect(t).toContain("M src/a.ts +3 -1");
    expect(t).not.toContain("\u001b[");
  });

  test("colors only when asked", () => {
    expect(formatText([session("a", null)], { color: true, dir: "/x" })).toContain("\u001b[31m");
  });

  test("newest session first", () => {
    const t = formatText([session("old11111", "2026-01-01T00:00:00Z"), session("new22222", "2026-02-01T00:00:00Z")], {
      color: false,
      dir: "/x",
    });
    expect(t.indexOf("new22222")).toBeLessThan(t.indexOf("old11111"));
  });

  test("inherited prompts are marked and left out of the counts", () => {
    const base = session("abcdef123456", "2026-01-01T00:00:00Z").prompts[0]!;
    const s = session("abcdef123456", "2026-01-01T00:00:00Z", { prompts: [{ ...base, inheritedFrom: "01234567-aaaa" }, { ...base, index: 1, uuid: "v", status: "checked" }] });
    const t = formatText([s], { color: false, dir: "/x" });
    expect(t).toContain("1 prompt(s): 1 checked (+1 inherited from 01234567)");
    expect(t).toContain("fix the bug (inherited from 01234567)");
    expect(t.match(/inherited from/g)).toHaveLength(2);
  });

  test("shows [worktree <label>] in the header except for . or unset", () => {
    const f = (extra: Partial<SessionAnalysis>) => formatText([session("wt111111", "2026-01-01T00:00:00Z", extra)], { color: false, dir: "/x" });
    expect(f({ worktree: "../wt" })).toContain("2026-01-01T00:00:00Z [worktree ../wt]");
    expect(f({ worktree: "." })).not.toContain("[worktree");
    expect(f({})).not.toContain("[worktree");
  });

  test("appends (archived) to the session header when archived: true", () => {
    const t = formatText([session("arch11111", "2026-01-01T00:00:00Z", { archived: true })], { color: false, dir: "/x" });
    expect(t).toContain("arch1111  A title  [main]  2026-01-01T00:00:00Z (archived)");
  });

  test("warnings capped at 20", () => {
    const warnings = Array.from({ length: 25 }, (_, i) => ({ file: "f.jsonl", line: i + 1, reason: "bad" }));
    const t = formatText([session("a", null, { warnings })], { color: false, dir: "/x" });
    expect(t).toContain("Warnings (25)");
    expect(t).toContain("… and 5 more");
    expect(t.match(/f\.jsonl:/g)).toHaveLength(20);
  });

  test("redacts prompt text, title, reason, files, warnings by default", () => {
    const s = session("abcdef123456", "2026-01-01T00:00:00Z", {
      title: "Fix password=hunter2secret",
      prompts: [
        {
          index: 0,
          uuid: "u",
          text: "fix with password=hunter2secret",
          status: "failing",
          reason: "check failed with token=ghp_123456789012345678901234567890",
          files: [{ path: "src/secret-pass.ts", kind: "M", added: 1, removed: 0, maybeIncomplete: false }],
          partial: false,
          timeSplit: { readMs: 0, writeMs: 0, checkMs: 0, fixMs: 0 },
          activeMs: 0,
          headline: "No timing data",
          hints: [],
          recommendation: "read-flagged",
        },
      ],
      warnings: [{ file: "f.jsonl", line: 1, reason: "warning with password=hunter2secret" }],
    });
    const def = formatText([s], { color: false, dir: "/x" });
    expect(def).not.toContain("hunter2secret");
    expect(def).not.toContain("ghp_");
    expect(def).toContain("[redacted:secret]");

    const raw = formatText([s], { color: false, dir: "/x", raw: true });
    expect(raw).toContain("hunter2secret");
    expect(raw).toContain("ghp_123456789012345678901234567890");
  });

  test("a multi-line reason with a flat-first secret does not leak", () => {
    const v = "Hunter2" + "Xyz9Qk";
    const base = session("abcdef123456", "2026-01-01T00:00:00Z");
    const s = session("abcdef123456", "2026-01-01T00:00:00Z", {
      prompts: [{ ...base.prompts[0]!, reason: `check failed\n"password":\n"${v}"` }],
    });
    const out = formatText([s], { color: false, dir: "/x" });
    expect(out).not.toContain(v);
    expect(out).toContain("[redacted:secret]");
  });

  test("redactAnalysis redacts string fields and preserves exempt fields", () => {
    const a = {
      dir: "/home/user/project",
      sessions: [
        session("abcdef123456", "2026-01-01T00:00:00Z", {
          title: "Fix password=hunter2secret",
          prompts: [
            {
              index: 0,
              uuid: "u-1234",
              text: "fix with password=hunter2secret",
              status: "failing",
              reason: "pnpm test failed with password=hunter2secret",
              files: [{ path: "src/a.ts", kind: "M", added: 1, removed: 0, maybeIncomplete: false }],
              partial: false,
              timeSplit: { readMs: 0, writeMs: 0, checkMs: 0, fixMs: 0 },
              activeMs: 0,
              headline: "headline",
              hints: [{ rule: "check-scope", severity: "warn", path: "src/a.ts", reason: "password=hunter2secret" }],
              recommendation: "read-flagged",
            },
          ],
        }),
      ],
    };
    const redacted = redactAnalysis(a, { usernames: ["user"], repoDir: "/home/user/project" });
    expect(redacted.dir).toBe("/home/user/project");
    expect(redacted.sessions[0]?.sessionId).toBe("abcdef123456");
    expect(redacted.sessions[0]?.startedAt).toBe("2026-01-01T00:00:00Z");
    expect(redacted.sessions[0]?.prompts[0]?.status).toBe("failing");
    expect(redacted.sessions[0]?.prompts[0]?.uuid).toBe("u-1234");
    expect(redacted.sessions[0]?.prompts[0]?.hints[0]?.rule).toBe("check-scope");
    expect(redacted.sessions[0]?.prompts[0]?.hints[0]?.severity).toBe("warn");
    expect(redacted.sessions[0]?.prompts[0]?.recommendation).toBe("read-flagged");
    expect(JSON.stringify(redacted)).not.toContain("hunter2secret");
    expect(JSON.stringify(redacted)).toContain("[redacted:secret]");
    expect(() => Analysis.parse(redacted)).not.toThrow();
  });
});

describe("redacted branch name", () => {
  test("a secret in the branch name does not reach --list output", () => {
    const secret = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const session = { sessionId: "s1", title: "t", branch: secret, startedAt: null, prompts: [], warnings: [] } as unknown as SessionAnalysis;
    expect(formatText([session], { color: false, dir: "/r" })).not.toContain(secret);
  });
});

describe("log-supplied metadata", () => {
  const secret = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const session = { sessionId: "s1", title: "t", branch: "main", startedAt: secret, prompts: [{ index: 0, uuid: secret, text: "x", reason: "r", status: "no-changes", files: [] }], warnings: [] } as unknown as SessionAnalysis;

  test("a secret in the timestamp does not reach --list output", () => {
    expect(formatText([session], { color: false, dir: "/r" })).not.toContain(secret);
  });

  test("a secret in startedAt or uuid does not reach --json output", () => {
    expect(JSON.stringify(redactAnalysis({ dir: "/r", sessions: [session] }))).not.toContain(secret);
  });

  test("a normal timestamp and uuid stay readable", () => {
    const ts = "2026-10-01T10:00:00.000Z";
    const uuid = "00000000-0000-4000-8000-000000000001";
    const ok = { ...session, startedAt: ts, prompts: [{ ...session.prompts[0], uuid }] } as unknown as SessionAnalysis;
    const out = JSON.stringify(redactAnalysis({ dir: "/r", sessions: [ok] }));
    expect(out).toContain(ts);
    expect(out).toContain(uuid);
  });
});

describe("OS user name with undefined usernames option", () => {
  test("redactAnalysis and formatText still redact the OS user", () => {
    const prev = { USER: process.env.USER, LOGNAME: process.env.LOGNAME, USERNAME: process.env.USERNAME };
    process.env.USER = process.env.LOGNAME = process.env.USERNAME = "zqxuser";
    try {
      const a = { schema: 1, dir: "/r", sessions: [session("s1", null, { title: "ask zqxuser" })] } as unknown as Analysis;
      // Typed callers can no longer pass `usernames: undefined`; a JavaScript caller still can.
      const noUsernames = { usernames: undefined } as unknown as RedactOptions;
      expect(JSON.stringify(redactAnalysis(a, { ...noUsernames, repoDir: "/r" }))).not.toContain("zqxuser");
      const out = formatText(a.sessions, { color: false, dir: "/r", redact: noUsernames });
      expect(out).not.toContain("zqxuser");
    } finally {
      for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
});

describe("multi-line secret in the first prompt (S-46)", () => {
  const v = "Hunter2" + "Xyz9Qk";
  const pemLine = "7" + "Q".repeat(62);
  const pem = ["-----BEGIN " + "RSA PRIVATE KEY-----", pemLine, pemLine, "-----END " + "RSA PRIVATE KEY-----"].join("\n");
  const text = `rotate keys\npassword:\nhunter2\napi_keys:\n  - ${v}\n${pem}`;
  const secrets = ["hunter2", v, pemLine];
  const s = session("abcdef123456", "2026-01-01T00:00:00Z", {
    title: text,
    prompts: [
      {
        index: 0,
        uuid: "u",
        text,
        status: "unchecked",
        reason: "no checks ran",
        files: [],
        partial: false,
        timeSplit: { readMs: 0, writeMs: 0, checkMs: 0, fixMs: 0 },
        activeMs: 0,
        headline: "No timing data",
        hints: [],
        recommendation: "skim",
      },
    ],
  });

  test("formatText does not leak", () => {
    const out = formatText([s], { color: false, dir: "/r" });
    for (const secret of secrets) expect(out, secret).not.toContain(secret);
    expect(out).toContain("[redacted");
  });

  test("--json (redactAnalysis) does not leak", () => {
    const json = JSON.stringify(redactAnalysis({ dir: "/r", sessions: [s] }, { usernames: [], repoDir: "/r" }));
    for (const secret of secrets) expect(json, secret).not.toContain(secret);
    expect(json).toContain("[redacted");
    expect(() => Analysis.parse(JSON.parse(json))).not.toThrow();
  });

  test("a heredoc command in --json keeps its newlines", () => {
    const command = `cat <<EOF\napi_keys:\n  - ${v}\nEOF`;
    const out = redactAnalysis(
      { dir: "/r", sessions: [session("abcdef123456", "2026-01-01T00:00:00Z", { title: "t", prompts: [{ ...s.prompts[0]!, text: command }] })] },
      { usernames: [], repoDir: "/r" },
    );
    const text = out.sessions[0]?.prompts[0]?.text ?? "";
    expect(text).toContain("<<EOF");
    expect(text).toMatch(/[\r\n\u2028\u2029]/);
    expect(JSON.stringify(out)).not.toContain(v);
  });

  test("a bare CR before a key in a --json field does not hide it", () => {
    const key = "AK" + "IAIOSFODNN7EXAMPLE";
    const out = redactAnalysis(
      { dir: "/r", sessions: [session("abcdef123456", "2026-01-01T00:00:00Z", { title: "t", prompts: [{ ...s.prompts[0]!, text: `ok\r${key}` }] })] },
      { usernames: [], repoDir: "/r" },
    );
    expect(JSON.stringify(out)).not.toContain(key);
    expect(JSON.stringify(out)).toContain("[redacted");
  });

  test(`pretty JSON "password":\\n"V" in a --json field is still redacted`, () => {
    const v = "Hunter2" + "Xyz9Qk";
    const text = `"password":\n"${v}"`;
    const out = redactAnalysis(
      { dir: "/r", sessions: [session("abcdef123456", "2026-01-01T00:00:00Z", { title: "t", prompts: [{ ...s.prompts[0]!, text }] })] },
      { usernames: [], repoDir: "/r" },
    );
    const blob = JSON.stringify(out);
    expect(blob).not.toContain(v);
    expect(blob).toContain("[redacted");
  });
});

describe("formatText control characters (S-47)", () => {
  const CTRL = "\u001b]0;pwned\u0007\u001b[2J\u009b31m‮\u2066\u0000\u007f";
  // eslint-disable-next-line no-control-regex -- the characters that must not reach the output are the ones looked for
  const hasCtrl = (t: string): boolean => /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/.test(t);
  const evil = (): SessionAnalysis => {
    const s = session("abcdef12" + CTRL, "2026-01-01T00:00:00Z" + CTRL, {
      title: "title" + CTRL,
      branch: "br" + CTRL,
      worktree: "wt" + CTRL,
      warnings: [{ file: "f" + CTRL + ".jsonl", line: 3, reason: "bad" + CTRL }],
    });
    const p = s.prompts[0]!;
    p.text = "text" + CTRL + "end";
    p.reason = "reason" + CTRL;
    p.files = [{ path: "src/" + CTRL + "a.ts", kind: "M", added: 1, removed: 0, maybeIncomplete: false }];
    p.inheritedFrom = "inh12345" + CTRL;
    return s;
  };

  test("no control, C1 or bidi character reaches the output in redacted mode (colour on or off)", () => {
    for (const color of [false, true]) {
      const t = formatText([evil()], { color, dir: "/x" });
      // colour adds only its own `ESC [ n m` sequences
      // eslint-disable-next-line no-control-regex -- the runner's own colour sequences are the ones removed here
      const rest = color ? t.replace(/\u001b\[[0-9;]*m/g, "") : t;
      expect(hasCtrl(rest), `color=${color}`).toBe(false);
      expect(rest).toContain("text");
      expect(rest).toContain("end");
    }
  });

  test("a token split by control characters is still redacted", () => {
    const tok = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    for (const split of ["\u0000", "\u001b", "\u0007", "\u202e", "\u009b"]) {
      const s = session("abcdef12", null);
      s.prompts[0]!.text = `use ${tok.slice(0, 10)}${split}${tok.slice(10)} now`;
      const t = formatText([s], { color: false, dir: "/x" });
      expect(t).not.toContain(tok.slice(0, 10));
      expect(t).not.toContain(tok.slice(10));
    }
  });

  test("--raw stays raw", () => {
    const t = formatText([evil()], { color: false, dir: "/x", raw: true });
    expect(t).toContain("\u001b]0;pwned\u0007");
  });
});

describe("repoDirOpts merging (S-47 review round 1)", () => {
  test("a symlinked --dir with a physical session root: the logical path is absent from json and text", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lgtm-fmt-link-")));
    try {
      const real = join(tmp, "realrepo");
      mkdirSync(real);
      const logical = join(tmp, "linkrepo");
      symlinkSync(real, logical);
      const s = session("abcdef123456", "2026-01-01T00:00:00Z", { title: `t ${logical}/a.ts and ${real}/b.ts` });
      const roots = new Map([["abcdef123456", real]]);
      // `dir` itself is exempt (the CLI swaps it for a placeholder); everything else must be clean
      const json = JSON.stringify(redactAnalysis({ dir: logical, sessions: [s] }, { usernames: [], repoDirs: [] }, roots).sessions);
      expect(json).not.toContain("linkrepo");
      expect(json).not.toContain("realrepo");
      const text = formatText([s], { color: false, dir: logical, redact: { usernames: [], repoDir: real } });
      expect(text).not.toContain("linkrepo");
      expect(text).not.toContain("realrepo");
      expect(repoDirOpts(real, logical).repoDirs).toContain(logical);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
