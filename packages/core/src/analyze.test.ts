import { beforeEach, describe, expect, test } from "vitest";
import { analyzeSession, createAnalyzer } from "./analyze.js";
import { parseSubagent } from "./subagents.js";
import { F, at, bash, bgBash, edit, patchResult, prompt, resetIds, taskNotification, toolResult, toolUse } from "./testing/records.js";

beforeEach(resetIds);

const one = (lines: string[], opts = {}) => {
  const a = analyzeSession(lines, opts);
  return a.prompts[0]!;
};

describe("status rule", () => {
  test("no edits => no-changes, even with a failing check", () => {
    expect(one([prompt("q"), ...bash("b1", "pnpm test", { exit: 1 })]).status).toBe("no-changes");
  });

  test("edit without any check => unchecked, no checks ran", () => {
    expect(one([prompt("q"), ...edit("e1")])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("edit, passing check => checked", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test")])).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last edit",
    });
  });

  test("edit, 'turbo run test' => checked", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "turbo run test")])).toMatchObject({
      status: "checked",
      reason: "turbo run test passed after last edit",
    });
  });

  test("edit, 'pnpm eslint --fix .' => unchecked", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm eslint --fix .")])).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("edit, then 'pnpm lint --fix' with exit 0 does not give checked", () => {
    const res = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm lint --fix", { exit: 0 })]);
    expect(res.status).not.toBe("checked");
    expect(res).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("edit, then 'pnpm test -u' with exit 0 does not give checked", () => {
    const res = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test -u", { exit: 0 })]);
    expect(res.status).not.toBe("checked");
    expect(res).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("edit, failing check => failing with single-line output", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pytest -q", { exit: 1, output: "line one\n\nline   two" })]);
    expect(p).toMatchObject({ status: "failing", reason: "pytest -q failed: line one line two" });
  });

  test("failure output is cut to 200 chars", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pytest", { exit: 1, output: "z".repeat(400) })]);
    expect(p.reason).toBe(`pytest failed: ${"z".repeat(200)}`);
  });

  test("failed then passed => checked; passed then failed => failing", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...bash("b2", "pnpm test")]).status).toBe("checked");
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", "pnpm lint", { exit: 2 })]).status).toBe("failing");
  });

  test("edit after the last check => unchecked with count (also after a failed check)", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2"), ...edit("e3")])).toMatchObject({
      status: "unchecked",
      reason: "2 edits after last check",
    });
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...edit("e2")])).toMatchObject({
      status: "unchecked",
      reason: "1 edit after last check",
    });
  });

  test("check before the edit does not count", () => {
    expect(one([prompt("q"), ...bash("b1", "pnpm test"), ...edit("e1")]).status).toBe("unchecked");
  });

  test("a check without a result did not complete", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { none: true })])).toMatchObject({
      status: "unchecked",
      reason: "check did not complete",
    });
  });

  test("a background check is not completed", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("b1", "Bash", { command: "pnpm test", run_in_background: true }),
      toolResult("b1", "started", { toolUseResult: { backgroundTaskId: "bg" } }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("a tool error without exit code means the command did not run", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      toolResult("b1", "<tool_use_error>Blocked</tool_use_error>", { isError: true }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("failed edits are not edits", () => {
    const lines = [
      prompt("q"),
      toolUse("e1", "Edit", { file_path: F }),
      toolResult("e1", "String to replace not found", { isError: true }),
    ];
    expect(one(lines)).toMatchObject({ status: "no-changes", files: [] });
  });

  test("unreliable passing check is flagged in the reason", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pytest | tail -5")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("(exit code not verified)");
  });

  test("results are paired by id, not by position", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("b1", "Bash", { command: "ls" }),
      toolUse("b2", "Bash", { command: "pnpm test" }),
      toolResult("b2", "Exit code 1\nfail", { isError: true }),
      toolResult("b1", "files"),
    ];
    expect(one(lines).status).toBe("failing");
  });

  test("each prompt gets its own turn", () => {
    const a = analyzeSession([prompt("one"), ...edit("e1"), ...bash("b1", "pnpm test"), prompt("two"), ...edit("e2")]);
    expect(a.prompts.map((p) => p.status)).toEqual(["checked", "unchecked"]);
  });

  test("Agent tool marks the prompt partial", () => {
    const p = one([prompt("q"), toolUse("a1", "Agent", { prompt: "x" }), ...edit("e1")]);
    expect(p.partial).toBe(true);
    expect(p.reason).toBe("no checks ran; subagent activity not analysed");
  });

  test("repo scripts are honoured", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bash("b1", "make ci")];
    expect(one(lines).status).toBe("unchecked");
    expect(one(lines, { repo: { packageScripts: [], makeTargets: ["ci"], scriptFiles: [] } }).status).toBe("checked");
  });
});

describe("files", () => {
  test("deltas are summed per file; sorted by path", () => {
    const p = one([prompt("q"), ...edit("e1", "/home/user/project/b.ts"), ...edit("e2", "/home/user/project/a.ts"), ...edit("e3", "/home/user/project/b.ts")]);
    expect(p.files.map((f) => [f.path, f.kind, f.added, f.removed])).toEqual([
      ["/home/user/project/a.ts", "M", 1, 1],
      ["/home/user/project/b.ts", "M", 2, 2],
    ]);
  });

  test("Write create => A with content line count", () => {
    const lines = [
      prompt("q"),
      toolUse("w1", "Write", { file_path: "/home/user/project/n.ts", content: "a\nb\nc" }),
      toolResult("w1", "created", { toolUseResult: { type: "create", content: "a\nb\nc", structuredPatch: [] } }),
    ];
    expect(one(lines).files).toEqual([{ path: "/home/user/project/n.ts", kind: "A", added: 3, removed: 0, maybeIncomplete: false }]);
  });

  test("Write without create type and without patch => maybeIncomplete (A7)", () => {
    const lines = [
      prompt("q"),
      toolUse("w1", "Write", { file_path: "/home/user/project/n.ts", content: "a\nb\n" }),
      toolResult("w1", "ok"),
    ];
    expect(one(lines).files).toEqual([{ path: "/home/user/project/n.ts", kind: "M", added: 2, removed: 0, maybeIncomplete: true }]);
  });

  test("Bash edits come from bashEditDiff; a command without one is counted heuristically (maybeIncomplete)", () => {
    const lines = [
      prompt("q"),
      toolUse("b1", "Bash", { command: "sed -i s/a/b/ x.txt" }),
      toolResult("b1", "", {
        toolUseResult: { bashEditDiff: { files: [{ filePath: "/home/user/project/x.txt", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] }] } },
      }),
      ...bash("b2", "sed -i s/a/b/ y.txt"),
    ];
    const p = one(lines);
    expect(p.files).toEqual([
      { path: "/home/user/project/x.txt", kind: "M", added: 1, removed: 1, maybeIncomplete: false },
      { path: "/home/user/project/y.txt", kind: "M", added: 0, removed: 0, maybeIncomplete: true },
    ]);
    expect(p.status).toBe("unchecked");
  });

  test("NotebookEdit uses notebook_path and is flagged incomplete without a patch", () => {
    const lines = [prompt("q"), toolUse("n1", "NotebookEdit", { notebook_path: "/home/user/project/n.ipynb" }), toolResult("n1", "ok")];
    expect(one(lines).files).toEqual([{ path: "/home/user/project/n.ipynb", kind: "M", added: 0, removed: 0, maybeIncomplete: true }]);
  });
});

describe("session fields", () => {
  test("title, branch, startedAt, sessionId", () => {
    const a = analyzeSession([prompt("A\n  long   prompt " + "x".repeat(100))]);
    expect(a.title).toBe("A long prompt");
    expect(a.branch).toBe("main");
    expect(a.startedAt).toBe("2026-01-01T00:00:01.000Z");
    expect(a.sessionId).toBe("00000000-0000-4000-8000-000000000001");
    expect(analyzeSession([prompt("x")], { title: "T", sessionId: "S" })).toMatchObject({ title: "T", sessionId: "S" });
  });

  test("opts.title with a multi-line secret is redacted and flattened", () => {
    const a = analyzeSession([prompt("x")], { title: "password:\nhunter2" });
    expect(a.title).toBe("password: [redacted:secret]");
  });

  test("meta.title with a multi-line secret is redacted and flattened", () => {
    const a = analyzeSession([
      JSON.stringify({
        type: "ai-title",
        aiTitle: "password:\nhunter2",
        uuid: "00000000-0000-4000-8000-000000000099",
        sessionId: "00000000-0000-4000-8000-000000000001",
        timestamp: "2026-01-01T00:00:01.000Z",
        cwd: "/home/user/project",
        gitBranch: "main",
      }),
      prompt("hello"),
    ]);
    expect(a.title).toBe("password: [redacted:secret]");
  });

  test("a PEM longer than 200 chars in PromptAnalysis.text does not leak in the title", () => {
    const chunk = "7" + "Q".repeat(62);
    const pem = ["-----BEGIN " + "RSA PRIVATE KEY-----", chunk, chunk, chunk, "-----END " + "RSA PRIVATE KEY-----"].join("\n");
    expect(pem.length).toBeGreaterThan(200);
    const a = analyzeSession([prompt(pem)]);
    expect(a.prompts[0]!.text.length).toBeLessThanOrEqual(200);
    expect(a.title).not.toContain("BEGIN");
    expect(a.title).not.toContain(chunk);
    expect(a.title).toContain("[redacted");
    expect(a.title).not.toMatch(/[\r\n]/);
  });

  test("unknown branch and empty session", () => {
    const a = analyzeSession([]);
    expect(a).toEqual({ sessionId: "unknown", title: "", branch: "unknown", startedAt: null, prompts: [], warnings: [] });
  });

  test("unmatched subagent warning omits file when opts.file is undefined", () => {
    const a = createAnalyzer();
    a.addSubagent("orphan", [], { agentId: "orphan" });
    expect(a.finish().warnings).toEqual([{ line: 0, reason: "unmatched subagent orphan" }]);
  });

  test("push/finish matches analyzeSession and is idempotent", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test")];
    const a = createAnalyzer();
    for (const l of lines) a.push(l);
    const r = a.finish();
    expect(a.finish()).toBe(r);
    expect(r).toEqual(analyzeSession(lines));
  });
});

describe("masked exit codes", () => {
  const run = (cmd: string, output: string) => one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, { output })]);

  test("pipe to tail with failures in the output => failing, even though the exit is 0", () => {
    expect(run("pytest -q 2>&1 | tail -3", "=== 2 failed, 10 passed in 1s ===")).toMatchObject({
      status: "failing",
      reason: "pytest -q 2>&1 output indicates failures (exit code masked)",
    });
  });

  test("pipe to tail with clean output stays checked, with a reason suffix", () => {
    expect(run("pytest -q | tail -3", "12 passed in 1s")).toMatchObject({
      status: "checked",
      reason: "pytest -q passed after last edit (exit code not verified)",
    });
  });

  test.each([
    ["pytest -v | tail -3", "tests/test_parse.py::test_handles_state[FAILED] PASSED [100%]"],
    ["pnpm test | tail -3", "✓ src/parse.test.ts > renders 2 failed jobs"],
    ["node --test | tail -3", "ok 2 - displays the word FAILED"],
  ])("a passing test title under %s does not produce a failed check", (command, output) => {
    const analyzer = createAnalyzer({ detail: true });
    for (const line of [prompt("q"), ...edit("e1"), ...bash("b1", command, { output })]) analyzer.push(line);
    expect(analyzer.finish().prompts[0]?.status).toBe("checked");
    expect(analyzer.details()[0]!.steps.find((s) => s.check !== undefined)?.check).toMatchObject({
      exitCode: 0,
      passed: true,
      excerpt: "",
    });
  });

  test("trailing echo of the exit code is read from the output", () => {
    expect(run("pytest; echo EXIT=$?", "...\nEXIT=1")).toMatchObject({ status: "failing" });
    expect(run("pytest; echo EXIT=$?", "...\nEXIT=0")).toMatchObject({ status: "checked" });
  });

  test("only the tail of a long output counts (the head is cut at parse time)", () => {
    const long = `${"progress line\n".repeat(200)}=== 1 failed, 4 passed ===`;
    expect(run("pytest | tail -300", long).status).toBe("failing");
    expect(run("pytest | tail -300", `Traceback (most recent call last):\n  boom\n${"progress line\n".repeat(200)}12 passed`).status).toBe("checked");
  });

  test("a reliable exit code is trusted: no inspection of the output", () => {
    expect(run("pytest -q", "1 failed")).toMatchObject({ status: "checked", reason: "pytest -q passed after last edit" });
  });

  test("mutation probe: a clean pass is checked but flagged as possibly reverted", () => {
    expect(run("pytest -q 2>&1 | tail -1; git checkout -q src/add.js", "12 passed")).toMatchObject({
      status: "checked",
      reason: "pytest -q 2>&1 passed after last edit (edits may have been reverted)",
    });
  });

  test("mutation probe with failing output => failing", () => {
    expect(run("pytest -q 2>&1 | tail -1; git checkout -q src/add.js", "1 failed").status).toBe("failing");
  });

  test("a masked failure is superseded by a later clean check", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pytest | tail -1", { output: "1 failed" }), ...edit("e2"), ...bash("b2", "pytest -q")]);
    expect(p.status).toBe("checked");
  });

  test("a masked failure followed by an edit => unchecked, edits after last check", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pytest | tail -1", { output: "1 failed" }), ...edit("e2")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("detail mode: the masked check is shown as failed with the signal line", () => {
    const a = createAnalyzer({ detail: true });
    for (const l of [prompt("q"), ...edit("e1"), ...bash("b1", "pytest | tail -2", { output: "x\n2 failed, 1 passed" })]) a.push(l);
    a.finish();
    const check = a.details()[0]!.steps.find((s) => s.check !== undefined)!;
    expect(check.title).toContain("failed (exit code masked)");
    expect(check.check).toMatchObject({ exitCode: 0, passed: false, excerpt: "2 failed, 1 passed" });
    expect(a.details()[0]!.status).toBe("failing");
  });

  test("a 4096-character tail starting with hunter2 after --password does not report hunter2", () => {
    const first = " hunter2 2 failed";
    const tail = first + "\n" + "o".repeat(4096 - first.length - 1);
    expect(tail).toHaveLength(4096);
    const output = "head\n--password " + tail;
    const a = createAnalyzer({ detail: true });
    for (const l of [prompt("q"), ...edit("e1"), ...bash("b1", "pytest | tail -2", { output })]) a.push(l);
    a.finish();
    const check = a.details()[0]!.steps.find((s) => s.check !== undefined)!;
    expect(check.check?.excerpt).not.toContain("hunter2");
    expect(check.check?.excerpt).toMatch(/2 failed/);
  });

  test("an Exit code prefix on the tail does not apply tailLead to the next line", () => {
    const first = "Exit code 1\n2 failed";
    const tail = first + "\n" + "o".repeat(4096 - first.length - 1);
    expect(tail).toHaveLength(4096);
    const output = "cmd --password" + tail;
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test | grep FAIL", { exit: 1, output })]);
    expect(p.status).toBe("failing");
    expect(p.reason).toMatch(/2 failed/);
  });

  test("a file_path with a newline is a single-line step target", () => {
    const a = createAnalyzer({ detail: true });
    for (const l of [prompt("p"), toolUse("r", "Read", { file_path: "src/foo.ts\nbar.ts" }), toolResult("r", "ok")]) a.push(l);
    a.finish();
    const summary = a.details()[0]!.steps[0]!.actions[0]!.summary;
    expect(summary).not.toMatch(/[\n\r]/);
    expect(summary).toBe("src/foo.ts bar.ts");
  });
});

describe("slash command turns", () => {
  const cmd = (name: string, args = "") =>
    prompt(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>` + (args ? `\n<command-args>${args}</command-args>` : ""));

  test("a work command with edits is its own prompt", () => {
    const a = analyzeSession([prompt("first"), ...edit("e1"), ...bash("b1", "pnpm test"), cmd("review", "the parser"), ...edit("e2"), ...edit("e3", "/home/user/project/src/b.js")]);
    expect(a.prompts).toHaveLength(2);
    expect(a.prompts[0]).toMatchObject({ status: "checked" });
    expect(a.prompts[1]).toMatchObject({ text: "/review the parser", status: "unchecked", reason: "no checks ran" });
    expect(a.prompts[1]!.files).toHaveLength(2);
  });

  test("a command without tool activity is a no-changes prompt", () => {
    expect(analyzeSession([cmd("review")]).prompts[0]).toMatchObject({ text: "/review", status: "no-changes" });
  });

  test("skipped commands open no prompt", () => {
    expect(analyzeSession([prompt("first"), cmd("clear"), cmd("model", "opus"), ...edit("e1")]).prompts).toHaveLength(1);
  });
});

describe("shell edits without bashEditDiff", () => {
  test("sed -i is an edit with the target path and a reason suffix", () => {
    const p = one([prompt("q"), ...bash("b1", "sed -i 's/a/b/' src/x.js")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran (shell edits may be incomplete)" });
    expect(p.files).toEqual([{ path: "/home/user/project/src/x.js", kind: "M", added: 0, removed: 0, maybeIncomplete: true }]);
  });

  test("an unparseable target becomes (shell edit)", () => {
    const p = one([prompt("q"), ...bash("b1", "git apply fix.patch")]);
    expect(p.files.map((f) => f.path)).toEqual(["(shell edit)"]);
  });

  test("edit then passing check => checked, suffix kept", () => {
    expect(one([prompt("q"), ...bash("b1", "perl -pi -e 's/a/b/' lib.pl"), ...bash("b2", "pnpm test")])).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last edit (shell edits may be incomplete)",
    });
  });

  test("a failed command is not an edit", () => {
    expect(one([prompt("q"), ...bash("b1", "sed -i 's/a/b/' x.js", { exit: 1, output: "no such file" })]).status).toBe("no-changes");
  });

  test("scratch redirects and a check's log capture are not edits", () => {
    expect(one([prompt("q"), ...bash("b1", "echo hi > /tmp/x.txt"), ...bash("b2", "ls > $TMPDIR/l"), ...bash("b3", "bash scripts/verify-x.sh > verify.log 2>&1")]).status).toBe("no-changes");
  });

  test("does not double-count when bashEditDiff is present", () => {
    const lines = [
      prompt("q"),
      toolUse("b1", "Bash", { command: "sed -i s/a/b/ x.txt" }),
      toolResult("b1", "", {
        toolUseResult: { bashEditDiff: { files: [{ filePath: "/home/user/project/x.txt", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] }] } },
      }),
    ];
    const p = one(lines);
    expect(p.files).toHaveLength(1);
    expect(p.reason).toBe("no checks ran");
  });

  describe("empty bashEditDiff", () => {
    const empty = { bashEditDiff: { files: [] } };
    const run = (command: string) => one([prompt("q"), toolUse("b1", "Bash", { command }), toolResult("b1", "", { toolUseResult: empty })]);
    test.each([
      ["sed -i + git commit", "sed -i 's/a/b/' x.js && git commit -am m", "unchecked", "no checks ran (shell edits may be incomplete)", ["/home/user/project/x.js"]],
      ["perl -pi + commit", "perl -pi -e 's/a/b/' x.pl && git commit -am m", "unchecked", "no checks ran (shell edits may be incomplete)", ["/home/user/project/x.pl"]],
      ["printf >> file", "printf 'x' >> notes.txt && git commit -am m", "unchecked", "no checks ran (shell edits may be incomplete)", ["/home/user/project/notes.txt"]],
      ["git apply", "git apply fix.patch && git commit -am m", "unchecked", "no checks ran (shell edits may be incomplete)", ["(shell edit)"]],
      ["heredoc write before check", "cat > x.js <<'EOF'\nx\nEOF\npnpm test", "checked", "pnpm test passed after last edit (shell edits may be incomplete)", ["/home/user/project/x.js"]],
      ["check before sed -i", "pnpm test && sed -i 's/a/b/' x.js", "unchecked", "1 edit after last check (shell edits may be incomplete)", ["/home/user/project/x.js"]],
      ["plain git commit", "git add -A && git commit -m m", "no-changes", "no edits", []],
      ["git-op only", "git merge origin/main", "no-changes", "no edits", []],
      ["scratch redirect", "echo hi > /tmp/x && git commit -m m", "no-changes", "no edits", []],
    ])("%s", (_n, command, status, reason, files) => {
      const p = run(command);
      expect({ status: p.status, reason: p.reason, files: p.files.map((f) => f.path) }).toEqual({ status, reason, files });
    });
  });

  test("check and sed -i in one command: order decides", () => {
    expect(one([prompt("q"), ...bash("b1", "sed -i s/a/b/ x.js && pnpm test")])).toMatchObject({ status: "checked" });
    expect(one([prompt("q"), ...bash("b1", "pnpm test && sed -i s/a/b/ x.js")])).toMatchObject({ status: "unchecked", reason: "1 edit after last check (shell edits may be incomplete)" });
  });

  test("subagent suffix follows the shell suffix", () => {
    const p = one([prompt("q"), toolUse("a1", "Agent", { prompt: "x" }), toolResult("a1", "done"), ...bash("b1", "tee out.js < in.js")]);
    expect(p.reason).toBe("no checks ran (shell edits may be incomplete); subagent activity not analysed");
  });
});

describe("git operations", () => {
  const diffBash = (id: string, command: string, path = "/home/user/project/src/merged.js") => [
    toolUse(id, "Bash", { command }),
    toolResult(id, "", {
      toolUseResult: { bashEditDiff: { files: [{ filePath: path, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] }] } },
    }),
  ];

  test("G8: check, then git merge with bashEditDiff => still checked, reason unchanged, file listed as maybeIncomplete", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge main")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
    expect(p.files.map((f) => [f.path, f.maybeIncomplete])).toEqual([
      ["/home/user/project/src/add.js", false],
      ["/home/user/project/src/merged.js", true],
    ]);
  });

  test.each(["git rebase main", "git pull --ff-only", "git checkout main", "git stash pop", "git cherry-pick abc123", "git reset --hard HEAD~1", "git restore src/x.js", "git -C ../w mv a.js b.js"])(
    "%s never invalidates a passing check",
    (cmd) => {
      expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", cmd)]).status).toBe("checked");
    },
  );

  test("a failing check stays failing and an unchecked prompt stays unchecked after a git op", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...diffBash("b2", "git merge main")]).status).toBe("failing");
    expect(one([prompt("q"), ...edit("e1"), ...diffBash("b2", "git merge main")])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("only git operations => no-changes, files still listed", () => {
    const p = one([prompt("q"), ...diffBash("b1", "git merge main")]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no edits (git operations only)" });
    expect(p.files).toHaveLength(1);
    expect(p.files[0]!.maybeIncomplete).toBe(true);
  });

  test("a git op mixed with another mutating segment is a normal edit", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge main && sed -i s/a/b/ src/merged.js")]).status).toBe("unchecked");
  });

  test("git mv without a diff is a git-op edit: listed, never moves the status", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", "git mv src/a.js src/b.js")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
    expect(p.files.map((f) => f.path)).toContain("/home/user/project/src/b.js");
  });

  test("the audit shape: check and git mv in one command never reports 0 edits", () => {
    const p = one([prompt("q"), ...edit("e1"), ...diffBash("b1", "bash scripts/check.sh && git mv a.js b.js", "/home/user/project/b.js")]);
    expect(p.status).toBe("checked");
    expect(p.reason).not.toMatch(/\b0 edits?\b/);
  });

  test("an edit in a command the classifier cannot order is never reported as 0 edits", () => {
    const p = one([prompt("q"), ...edit("e1"), ...diffBash("b1", "make fmt && pnpm test")]);
    expect(p.reason).toBe("edit in the same command as the last check");
    expect(p.status).toBe("unchecked");
  });

  test("R3: a history git op next to an opaque segment leaves the unexplained diff file a plain code edit", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge b && node scripts/build.mjs", "/home/user/project/src/c.js")]);
    expect(p.status).toBe("unchecked");
    expect(p.files.map((f) => f.path)).toContain("/home/user/project/src/c.js");
  });

  test("R3: a parsed git mv target next to an opaque segment stays git-made", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git mv a.js b.js && node scripts/build.mjs", "/home/user/project/b.js")]);
    expect(p.status).toBe("checked");
  });

  test("git op edits do not feed the hints", () => {
    const p = one([prompt("q"), ...diffBash("b1", "git merge main", "/home/user/project/src/auth/login.js")]);
    expect(p.hints).toEqual([]);
  });
});

describe("background checks resolved by task notifications", () => {
  const done = (taskId: string, extra: { toolUseId?: string; status?: string; summary?: string } = {}) =>
    taskNotification({ taskId, status: "completed", summary: 'Background command "pnpm test" completed (exit code 0)', ...extra });
  const all = (lines: string[]) => analyzeSession(lines).prompts;

  test("without a notification the background check stays open", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test")])).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("completed exit 0, matched by task id, arriving after the next prompt began", () => {
    const [p0, p1] = all([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), prompt("next"), done("t1")]);
    expect(p0).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
    expect(p1!.status).toBe("no-changes");
  });

  test("matched by tool-use id alone", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("other", { toolUseId: "b1" })]).status).toBe("checked");
  });

  test("the tool-use id wins over a task id that names another check", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), ...bgBash("b2", "t2", "pnpm lint"), done("t2", { toolUseId: "b1", summary: "exit code 1", status: "failed" })];
    expect(one(lines)).toMatchObject({ status: "failing", reason: "pnpm test failed (exit 1)" });
  });

  test("failed with exit code in the summary => failing (exit N)", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "failed", summary: "failed with exit code 1" })])).toMatchObject({
      status: "failing",
      reason: "pnpm test failed (exit 1)",
    });
  });

  test("failed without an exit code => failing, background check failed", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "failed", summary: "it broke" })])).toMatchObject({
      status: "failing",
      reason: "pnpm test: background check failed",
    });
  });

  test("status failed never passes, even with exit code 0 in the summary", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "failed", summary: "exit code 0" })]).status).toBe("failing");
  });

  test("completed without exit code in the summary counts as exit 0; completed with exit 2 fails", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { summary: "finished" })]).status).toBe("checked");
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { summary: "exit code: 2" })]).reason).toBe("pnpm test failed (exit 2)");
  });

  test("known stop statuses: stopped => unchecked, check stopped", () => {
    for (const status of ["killed", "stopped", "cancelled", "canceled", "timeout", "timed_out", "aborted", "KILLED", "Timeout"]) {
      expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status, summary: "was stopped" })])).toMatchObject({ status: "unchecked", reason: "check stopped" });
    }
  });

  test("unknown non-empty status is a progress event: ignored", () => {
    for (const status of ["weird", "running", "in_progress", "unknown"]) {
      expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status, summary: "running" })])).toMatchObject({ status: "unchecked", reason: "check did not complete" });
    }
  });

  test("1.1: exit code 0 in command text does not mask trailing exit code 1", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      ...bgBash("b1", "t1", 'pytest -k "exit code 0"'),
      done("t1", { status: "completed", summary: 'Command "pytest -k \\"exit code 0\\"" failed with exit code 1' }),
    ];
    expect(one(lines)).toMatchObject({
      status: "failing",
      reason: 'pytest -k "exit code 0" failed (exit 1)',
    });
  });

  test("1.3: exit code 0 in text before trailing exit code does not mask failure", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      ...bgBash("b1", "t1", "pnpm test"),
      done("t1", { status: "completed", summary: 'Task timed out after 60s (last line: check exit code 0) (exit code 1)' }),
    ];
    expect(one(lines)).toMatchObject({
      status: "failing",
      reason: "pnpm test failed (exit 1)",
    });
  });

  test("2.1: progress/monitor notification with running status is ignored and subsequent completed exit 0 passes", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      ...bgBash("b1", "t1", "pnpm test"),
      taskNotification({ taskId: "t1", status: "running", summary: "Command 'pnpm test' is still running" }),
      done("t1", { status: "completed", summary: "Command 'pnpm test' completed with exit code 0" }),
    ];
    expect(one(lines)).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last edit",
    });
  });

  test("status-less notification without exit code is not terminal: ignored", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ taskId: "t1", summary: "monitor event" })]).reason).toBe("check did not complete");
  });

  test("(a) status-less notification then a later completed exit 0 notification => passed", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ taskId: "t1", summary: "progress" }), done("t1")];
    expect(one(lines).status).toBe("checked");
  });

  test("(b) status-less notification with exit code 1 in summary => failed", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ taskId: "t1", summary: "finished (exit code 1)" })])).toMatchObject({
      status: "failing",
      reason: "pnpm test failed (exit 1)",
    });
  });

  test("(c) status-less only => check stays unresolved, same as no notification", () => {
    const withNote = one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ taskId: "t1", summary: "progress" })]);
    const without = one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test")]);
    expect(withNote.status).toBe(without.status);
    expect(withNote.reason).toBe(without.reason);
    expect(withNote).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("a stopped check does not hide an older passing foreground check that covers the edit", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bgBash("b2", "t1", "pnpm lint"), done("t1", { status: "killed" })]).status).toBe("checked");
  });

  test("stopped is not 'did not complete' and counts in the headline's checks", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "killed" })]);
    expect(p.reason).not.toMatch(/did not complete/);
    expect(p.headline).toMatch(/1 check\b/);
  });

  test("a notification with unknown ids has no effect", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("nope", { toolUseId: "toolu_nope" })])).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("a notification with neither id is dropped by the parser", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ status: "completed" })]).reason).toBe("check did not complete");
  });

  test("a notification before the launch result is ignored", () => {
    const lines = [prompt("q"), ...edit("e1"), toolUse("b1", "Bash", { command: "pnpm test", run_in_background: true }), done("t1", { toolUseId: "b1" }), toolResult("b1", "started", { toolUseResult: { backgroundTaskId: "t1" } })];
    expect(one(lines).reason).toBe("check did not complete");
  });

  test("the first terminal notification wins; a later conflicting one is ignored", () => {
    const pass = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1"), done("t1", { status: "failed", summary: "exit code 1" })];
    expect(one(pass).status).toBe("checked");
    const fail = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "failed", summary: "exit code 1" }), done("t1")];
    expect(one(fail).status).toBe("failing");
    const killedFirst = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1", { status: "killed" }), done("t1")];
    expect(one(killedFirst).reason).toBe("check stopped");
  });

  test("two blocks in one record resolve two checks", () => {
    const rec2 = taskNotification([
      { taskId: "t2", status: "completed", summary: "exit code 0" },
      { taskId: "t1", status: "completed", summary: "exit code 0" },
    ]);
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), ...bgBash("b2", "t2", "pnpm lint"), rec2]).status).toBe("checked");
  });

  test("out-of-order completion: the check launched last decides, not the one notified last", () => {
    // lint launched first, test second; test fails first, lint passes later -> latest-launched (test) verdict: failing.
    const lines = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm lint"), ...bgBash("b2", "t2", "pnpm test"), done("t2", { status: "failed", summary: "exit code 1" }), done("t1")];
    expect(one(lines)).toMatchObject({ status: "failing", reason: "pnpm test failed (exit 1)" });
  });

  test("an edit made while the background check ran is not covered", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), ...edit("e2"), done("t1")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
    expect(p.hints.map((h) => h.rule)).toContain("unchecked-edit");
  });

  test("an edit before the launch is covered and raises no unchecked-edit hint", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), done("t1")]);
    expect(p.hints.map((h) => h.rule)).not.toContain("unchecked-edit");
  });

  test("a foreground pass after the background start beats a later background failure", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm lint"), ...edit("e2"), ...bash("b2", "pnpm test"), done("t1", { status: "failed", summary: "exit code 1" })];
    expect(one(lines)).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test("a notification does not resolve a foreground check", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), done("x", { toolUseId: "b1" })];
    expect(one(lines).status).toBe("failing");
  });

  test("a notification in the middle of an unrelated prompt resolves the earlier prompt's check", () => {
    const [p0, p1] = all([prompt("a"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), prompt("b"), ...edit("e2", "/home/user/project/src/z.js"), done("t1")]);
    expect(p0!.status).toBe("checked");
    expect(p1).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("timing is taken from the launch only (the notification adds nothing)", () => {
    const base = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test")];
    const without = analyzeSession(base).prompts[0]!;
    const withNote = analyzeSession([...base, done("t1")]).prompts[0]!;
    expect(withNote.activeMs).toBe(without.activeMs);
    expect(withNote.headline).toBe(without.headline);
  });

  test("a background check in a subagent transcript is resolved by a notification in it", () => {
    const sub = [prompt("task"), ...edit("s1"), ...bgBash("sb", "st1", "pnpm test"), done("st1")];
    const main = [prompt("go"), toolUse("ag", "Agent", { description: "d" }), toolResult("ag", "done")];
    const a = createAnalyzer();
    for (const l of main) a.push(l);
    a.addSubagent("ag", sub, { agentId: "a1", description: "d" });
    expect(a.finish().prompts[0]).toMatchObject({ status: "checked" });
  });
});

describe("scoped checks (FR-017)", () => {
  const P = "/home/user/project";
  const WEB = `${P}/packages/web/src/a.ts`;
  const CORE = `${P}/packages/core/src/b.ts`;
  const CORE_INDEX = `${P}/packages/core/src/index.ts`;
  const BILLING = `${P}/packages/billing/api/handler.ts`;

  const withCwd = (line: string, cwd: string): string => {
    const o = JSON.parse(line) as Record<string, unknown>;
    o.cwd = cwd;
    return JSON.stringify(o);
  };
  const bashFrom = (id: string, cwd: string, command: string): string[] => {
    const lines = bash(id, command);
    lines[0] = withCwd(lines[0]!, cwd);
    return lines;
  };
  const diffBash = (id: string, command: string, path: string) => [
    toolUse(id, "Bash", { command }),
    toolResult(id, "", {
      toolUseResult: { bashEditDiff: { files: [{ filePath: path, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] }] } },
    }),
  ];
  const scoped = (p: ReturnType<typeof one>): (string | null)[] => p.hints.filter((h) => h.rule === "check-scope").map((h) => h.path);

  test("SC-1: a cd-scoped check flags the edited file outside it", () => {
    const p = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "cd packages/web && pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm test passed after last edit (scoped to packages/web)");
    expect(scoped(p)).toEqual([CORE]);
    expect(p.hints.find((h) => h.rule === "check-scope")).toMatchObject({
      severity: "warn",
      reason: "outside the scope of the passing check (packages/web)",
    });
  });

  test("SC-2: an unscoped check covers every edited file", () => {
    const p = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "pnpm test")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
    expect(scoped(p)).toEqual([]);
  });

  test("SC-3: a file covered by an earlier full run is no gap", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm test"), ...edit("e2", WEB), ...bash("b2", "pnpm --filter ./packages/web test")]);
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([]);
  });

  test("SC-4: a named package filter cannot be placed, so it covers no edited file and the file is flagged", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm --filter @acme/web test")]);
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([CORE]);
  });

  test("SC-5: the record cwd scopes the check", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bashFrom("b1", `${P}/packages/web`, "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("(scoped to packages/web)");
    expect(scoped(p)).toEqual([CORE]);
  });

  test("SC-6: a failing scoped check and a later edit are never check-scope hints", () => {
    const failing = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "cd packages/web && pnpm test", { exit: 1 })]);
    expect(failing.status).toBe("failing");
    expect(scoped(failing)).toEqual([]);
    const later = one([prompt("q"), ...edit("e1", WEB), ...bash("b1", "cd packages/web && pnpm test"), ...edit("e2", CORE)]);
    expect(later.status).toBe("unchecked");
    expect(scoped(later)).toEqual([]);
  });

  test("SC-7: documentation and git-operation edits outside the scope are never flagged", () => {
    const p = one([
      prompt("q"),
      ...edit("e1", WEB),
      ...bash("b1", "cd packages/web && pnpm test"),
      ...edit("e2", `${P}/README.md`),
      ...diffBash("b2", "git merge main", CORE),
    ]);
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([]);
    expect(p.hints.some((h) => (h.path ?? "").endsWith("README.md") || h.path === CORE)).toBe(false);
  });

  test("SC-8: a documentation edit after the scoped check keeps the note and the count", () => {
    const p = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "cd packages/web && pnpm test"), ...edit("e3", `${P}/README.md`)]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm test passed after last code edit (scoped to packages/web); 1 documentation edit after it");
    expect(scoped(p)).toEqual([CORE]);
    expect(p.hints.some((h) => (h.path ?? "").endsWith("README.md"))).toBe(false);
  });

  test("SC-9: a cd inside a subshell does not leak into a later full run", () => {
    const p = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "(cd packages/web && pnpm test) && pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm test + pnpm test passed after last edit");
    expect(scoped(p)).toEqual([]);
  });

  test("SC-10: one-file eslint/tsc runs only cover that file", () => {
    for (const command of ["eslint packages/web/src/index.ts", "tsc --noEmit packages/web/src/index.ts"]) {
      const p = one([prompt("q"), ...edit("e1", CORE_INDEX), ...bash("b1", command)]);
      expect(p.status).toBe("checked");
      expect(p.reason).toBe(`${command} passed after last edit (scoped to packages/web/src/index.ts)`);
      expect(scoped(p)).toEqual([CORE_INDEX]);
    }
  });

  test("SC-11: a test-package root does not cover a sibling package", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm exec vitest run packages/e2e")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("vitest run packages/e2e passed after last edit (scoped to packages/e2e)");
    expect(scoped(p)).toEqual([CORE]);
  });

  test("SC-12: a root-level test directory does not cover a sibling package's directory", () => {
    const p = one([prompt("q"), ...edit("e1", BILLING), ...bash("b1", "pnpm exec vitest run tests/api")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("vitest run tests/api passed after last edit (scoped to tests/api)");
    expect(scoped(p)).toEqual([BILLING]);
  });

  test("SC-13: pnpm -r is unscoped even from a package cwd", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bashFrom("b1", `${P}/packages/web`, "pnpm -r test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm -r test passed after last edit");
    expect(scoped(p)).toEqual([]);
  });

  test("SC-14: a glob package filter is not used as a literal scope", () => {
    const p = one([prompt("q"), ...edit("e1", WEB), ...edit("e2", CORE), ...bash("b1", "pnpm --filter './packages/*' test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm --filter './packages/*' test passed after last edit");
    expect(scoped(p)).toEqual([]);
  });

  test("SC-15: npm --prefix after the script and make -C<dir> are scoped", () => {
    const npm = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "npm test --prefix packages/web")]);
    expect(npm.status).toBe("checked");
    expect(npm.reason).toBe("npm test --prefix packages/web passed after last edit (scoped to packages/web)");
    expect(scoped(npm)).toEqual([CORE]);
    const make = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "make -Cpackages/web test")]);
    expect(make.status).toBe("checked");
    expect(make.reason).toBe("make -Cpackages/web test passed after last edit (scoped to packages/web)");
    expect(scoped(make)).toEqual([CORE]);
  });

  test("SC-16: secret option values are never scopes", () => {
    const p = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pytest -q --password hunter2")]);
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([]);
    expect(p.reason).not.toContain("scoped to");
    expect(p.reason).not.toContain("(scoped to hunter2)");
  });
});

describe("documentation edits (FR-015)", () => {
  const P = "/home/user/project/";
  const diffBash = (id: string, command: string, paths: string[] = [`${P}src/merged.js`]) => [
    toolUse(id, "Bash", { command }),
    toolResult(id, "", {
      toolUseResult: {
        bashEditDiff: { files: paths.map((filePath) => ({ filePath, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] })) },
      },
    }),
  ];

  test("DOC-1: doc edit after a passing check keeps it checked", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2", `${P}README.md`)]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last code edit; 1 documentation edit after it" });
  });

  test("DOC-2: two doc edits are counted", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2", `${P}README.md`), ...edit("e3", `${P}docs/a.rst`)]);
    expect(p.status).toBe("checked");
    expect(p.reason.endsWith("; 2 documentation edits after it")).toBe(true);
  });

  test("DOC-3: only doc edits => no-changes, files listed", () => {
    const p = one([prompt("q"), ...edit("e1", `${P}README.md`), ...edit("e2", `${P}LICENSE`)]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only)" });
    expect(p.files).toHaveLength(2);
  });

  test("DOC-4: doc edit plus git operation => documentation only", () => {
    const p = one([prompt("q"), ...edit("e1", `${P}README.md`), ...diffBash("b1", "git merge main")]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only)" });
  });

  test("DOC-5: only git operations keep their reason", () => {
    expect(one([prompt("q"), ...diffBash("b1", "git merge main")])).toMatchObject({ status: "no-changes", reason: "no edits (git operations only)" });
  });

  test("DOC-6: failing check followed by a doc edit stays failing", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...edit("e2", `${P}README.md`)]);
    expect(p.status).toBe("failing");
    expect(p.reason.startsWith("pnpm test failed")).toBe(true);
  });

  test("DOC-7: doc edit without a check does not add to the unchecked count or hints", () => {
    const p = one([prompt("q"), ...edit("e1"), ...edit("e2", `${P}README.md`)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(p.hints.map((h) => h.rule)).toEqual(["unchecked-edit"]);
    expect(p.hints.every((h) => h.path === F)).toBe(true);
  });

  test("DOC-8: mdx is code", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2", `${P}src/page.mdx`)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("DOC-9: a command editing a doc and a code file is a code edit", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "node fix.js", [`${P}README.md`, `${P}src/e.js`])]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("DOC-10: shell heuristic doc edit keeps the incomplete note", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", "sed -i 's/a/b/' README.md")]);
    expect(p).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last code edit; 1 documentation edit after it (shell edits may be incomplete)",
    });
  });

  test("DOC-11: code edit after the check still makes it unchecked", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2"), ...edit("e3", `${P}README.md`)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("DOC-12: unverified exit code note precedes the doc suffix", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test | tail -1"), ...edit("e2", `${P}README.md`)]);
    expect(p.reason).toContain("(exit code not verified); 1 documentation edit after it");
  });

  test("DOC-13: no documentation edits => reason unchanged", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test")]).reason).toBe("pnpm test passed after last edit");
  });
});

describe("scratch files (S-20)", () => {
  const P = "/home/user/project";
  const S = "/tmp/claude-1000/p/s/scratchpad";

  const diffBash = (id: string, command: string, path = `${P}/src/merged.js`) => [
    toolUse(id, "Bash", { command }),
    toolResult(id, "", {
      toolUseResult: {
        bashEditDiff: { files: [{ filePath: path, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] }] },
      },
    }),
  ];
  const withCwd = (line: string, cwd: string): string => {
    const o = JSON.parse(line) as Record<string, unknown>;
    o.cwd = cwd;
    return JSON.stringify(o);
  };
  const editFrom = (id: string, cwd: string, file: string): string[] => {
    const lines = edit(id, file);
    lines[0] = withCwd(lines[0]!, cwd);
    return lines;
  };
  const bashFrom = (id: string, cwd: string, command: string): string[] => {
    const lines = bash(id, command);
    lines[0] = withCwd(lines[0]!, cwd);
    return lines;
  };

  test("SX-1: a scratch edit alone is no-changes and gets no hints", () => {
    const p = one([prompt("q"), ...edit("e1", `${S}/probe.py`)]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (scratch files only)" });
    expect(p.files.map((f) => f.path)).toEqual([`${S}/probe.py`]);
    expect(p.hints).toEqual([]);
  });

  test("SX-2: scratch and documentation edits are no-changes", () => {
    const p = one([prompt("q"), ...edit("e1", `${S}/probe.py`), ...edit("e2", `${P}/README.md`)]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation and scratch files only)" });
  });

  test("SX-3: a scratch edit after a passing check keeps it checked", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2", `${S}/results.txt`)]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last code edit" });
  });

  test("SX-4: documentation after a scratch edit keeps its own tail", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...edit("e2", `${S}/results.txt`), ...edit("e3", `${P}/README.md`)]);
    expect(p.reason).toBe("pnpm test passed after last code edit; 1 documentation edit after it");
  });

  test("SX-5: a code and a scratch edit without a check are unchecked; only the code file is hinted", () => {
    const p = one([prompt("q"), ...edit("e1"), ...edit("e2", `${S}/copy.js`)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(p.hints.map((h) => [h.rule, h.path])).toEqual([["unchecked-edit", F]]);
  });

  test("SX-6: an edit outside the session that is not temp or scratch stays code", () => {
    const p = one([prompt("q"), ...edit("e1", "/home/user/other/src/a.ts")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("SX-7: a temp path inside the call's own working directory stays code", () => {
    const p = one([prompt("q"), ...editFrom("e1", "/tmp/wt", "/tmp/wt/src/a.ts")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("SX-8: shell-heuristic targets resolve against the record cwd", () => {
    const p = one([prompt("q"), ...bashFrom("b1", `${P}/packages/web`, "sed -i 's/a/b/' src/x.js")]);
    expect(p.files.map((f) => f.path)).toEqual([`${P}/packages/web/src/x.js`]);
  });

  test("SX-9: documentation-only and git-only reasons are unchanged", () => {
    expect(one([prompt("q"), ...edit("e1", `${P}/README.md`)])).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only)" });
    expect(one([prompt("q"), ...diffBash("b1", "git merge main")])).toMatchObject({ status: "no-changes", reason: "no edits (git operations only)" });
  });
});

describe("background notifications across files (pinned)", () => {
  test("BN-1: a notification in the parent resolves a subagent's background check", () => {
    const head = [prompt("go"), ...edit("e1"), toolUse("ag", "Agent", { description: "helper" })];
    const sub = [prompt("task"), ...bgBash("sb", "bg1", "pnpm test")];
    const tail = [
      toolResult("ag", "done"),
      taskNotification({ taskId: "bg1", status: "completed", summary: 'Background command "pnpm test" completed (exit code 0)' }),
    ];
    const a = createAnalyzer();
    for (const l of head) a.push(l);
    a.addSubagent("ag", sub, { agentId: "a1", description: "helper" });
    for (const l of tail) a.push(l);
    expect(a.finish().prompts[0]).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit (by subagent helper)" });
  });

  test("BN-2: a notification in a subagent resolves the parent's background check", () => {
    const head = [prompt("go"), ...edit("e1"), ...bgBash("b1", "bg1", "pnpm test"), toolUse("ag", "Agent", { description: "helper" })];
    const sub = [
      prompt("wait"),
      taskNotification({ taskId: "bg1", status: "completed", summary: 'Background command "pnpm test" completed (exit code 0)' }),
    ];
    const tail = [toolResult("ag", "done")];
    const a = createAnalyzer();
    for (const l of head) a.push(l);
    a.addSubagent("ag", sub, { agentId: "a1", description: "helper" });
    for (const l of tail) a.push(l);
    expect(a.finish().prompts[0]).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });
});

describe("checks inside an agent worktree", () => {
  const P = "/home/user/project";
  const WT = `${P}/.claude/worktrees/wt-123`;
  const inWt = (lines: string[]): string[] =>
    lines.map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      o.cwd = WT;
      return JSON.stringify(o);
    });
  // Built after the parent lines so the subagent records are the later ones.
  const run = (parentEdit: string | null, sub: () => string[]) => {
    const a = createAnalyzer();
    const main = [prompt("go"), ...(parentEdit === null ? [] : edit("e1", parentEdit)), toolUse("ag", "Agent", { description: "d", isolation: "worktree" }), toolResult("ag", "done")];
    for (const l of main) a.push(l);
    a.addSubagent("ag", sub(), { agentId: "a1", description: "d" });
    return a.finish().prompts[0]!;
  };

  test("a passing check in the worktree does not cover a main-checkout edit", () => {
    const p = run(`${P}/src/auth.ts`, () => inWt([prompt("task"), ...bash("sb", "pnpm test")]));
    expect(p.status).toBe("unchecked");
    expect(p.reason).not.toContain("worktrees");
  });

  test("an edit inside the worktree checked there stays checked", () => {
    const p = run(null, () => inWt([prompt("task"), ...edit("s1", `${WT}/src/x.ts`), ...bash("sb", "pnpm test")]));
    expect(p.status).toBe("checked");
  });

  test("a worktree check covering some edits behaves like a scoped check", () => {
    const p = run(`${P}/src/auth.ts`, () => inWt([prompt("task"), ...edit("s1", `${WT}/src/x.ts`), ...bash("sb", "pnpm test")]));
    expect(p.status).toBe("checked");
    expect(p.hints.filter((h) => h.rule === "check-scope").map((h) => h.path)).toEqual([`${P}/src/auth.ts`]);
  });

  test("an ordinary scoped check in the main checkout is unchanged", () => {
    const p = one([prompt("q"), ...edit("e1", `${P}/packages/web/src/a.ts`), ...edit("e2", `${P}/src/auth.ts`), ...bash("b1", "pnpm -C packages/web test")]);
    expect(p.status).toBe("checked");
    expect(p.hints.filter((h) => h.rule === "check-scope").map((h) => h.path)).toEqual([`${P}/src/auth.ts`]);
  });
});

describe("mixed git and plain commands (status-accuracy-3, G)", () => {
  const P = "/home/user/project/";
  const diffBash = (id: string, command: string, paths: string[]) => [
    toolUse(id, "Bash", { command }),
    toolResult(id, "", {
      toolUseResult: {
        bashEditDiff: { files: paths.map((filePath) => ({ filePath, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] })) },
      },
    }),
  ];
  const MERGE_SED = "git merge b && sed -i 's/x/y/' plan.md && git commit -qam m";

  test("(a) merge + doc sed + commit after a passing check: still checked, documentation tail", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", MERGE_SED, [`${P}src/a.ts`, `${P}plan.md`])]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last code edit; 1 documentation edit after it" });
    expect(p.files.map((f) => [f.path, f.maybeIncomplete])).toContainEqual([`${P}src/a.ts`, true]);
  });

  test("(b) the same command alone: no code edits (documentation only)", () => {
    const p = one([prompt("q"), ...diffBash("b1", MERGE_SED, [`${P}src/a.ts`, `${P}plan.md`])]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only)" });
    expect(p.files).toHaveLength(2);
  });

  test("(b2) without a diff: a git record plus a doc record", () => {
    const p = one([prompt("q"), ...bash("b1", "git merge b && sed -i 's/x/y/' plan.md && git commit -qam m")]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only) (shell edits may be incomplete)" });
  });

  test("(c) git mv of a directory plus a doc sed: no code edit", () => {
    const cmd = "git mv context/changes/x context/archive/x && sed -i 's/a/b/' context/archive/x/change.md";
    const withDiff = one([prompt("q"), ...diffBash("b1", cmd, [`${P}context/archive/x/change.md`, `${P}context/archive/x/notes.ts`, `${P}context/changes/x/notes.ts`])]);
    expect(withDiff).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only)" });
    const noDiff = one([prompt("q"), ...bash("b1", cmd)]);
    expect(noDiff).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only) (shell edits may be incomplete)" });
  });

  test("(d) a plain edit of a code file counts, the merged files do not", () => {
    const cmd = "git merge b && sed -i 's/x/y/' src/b.ts";
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", cmd, [`${P}src/a.ts`, `${P}src/b.ts`])]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("(d2) a relative target after cd matches the diff path by suffix", () => {
    const cmd = "cd sub && git merge b && sed -i 's/x/y/' src/b.ts";
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", cmd, [`${P}sub/src/a.ts`, `${P}sub/src/b.ts`])]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("cd into /tmp classifies the resolved sed target as scratch", () => {
    const p = one([prompt("q"), ...bash("b1", "cd /tmp/s && sed -i 's/x/y/' src/a.ts")]);
    expect(p.status).toBe("no-changes");
    expect(p.files.map((f) => f.path)).toEqual(["/tmp/s/src/a.ts"]);
  });

  test("an absolute cd outside the session and /tmp stays a code edit", () => {
    const p = one([prompt("q"), ...bash("b1", "cd /repo && sed -i 's/x/y/' src/a.ts")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran (shell edits may be incomplete)" });
    expect(p.files.map((f) => f.path)).toEqual(["/repo/src/a.ts"]);
  });

  test("(e) an unresolved plain target keeps the old behaviour: everything is a plain edit", () => {
    const glob = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge b && sed -i 's/x/y/' src/*.md", [`${P}src/a.ts`, `${P}src/a.md`])]);
    expect(glob.status).toBe("unchecked");
    const nomatch = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge b && sed -i 's/x/y/' gone.ts", [`${P}src/a.ts`])]);
    expect(nomatch.status).toBe("unchecked");
  });

  test("(R3) a doc target missing from a capped diff does not turn the merged files into plain edits", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", "git merge b && sed -i 's/x/y/' plan.md", [`${P}src/a.ts`])]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test.each(["cp /tmp/x src/a.ts", "python3 -c \"open('src/a.ts','w').write('x')\"", "install /tmp/x src/a.ts"])(
    "(H1) an unrecognised writer in the command keeps the old all-plain attribution: %s",
    (writer) => {
      const cmd = `git merge b && sed -i 's/x/y/' plan.md && ${writer}`;
      const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...diffBash("b2", cmd, [`${P}src/a.ts`, `${P}plan.md`])]);
      expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
    },
  );
});

describe("status-accuracy-4 phase 2", () => {
  const P = "/home/user/project";
  const hintPaths = (lines: string[]) => one(lines).hints.map((h) => h.path);
  const diffOf = (paths: string[]) => ({
    bashEditDiff: {
      files: paths.map((filePath) => ({ filePath, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] })),
    },
  });

  test("SPLIT-OPAQUE: opaque command, git mv of a directory, doc sed => no code edits", () => {
    const cmd = "node scripts/build.mjs && git mv context/changes/x context/archive/x && sed -i 's/a/b/' context/archive/x/change.md";
    const p = one([prompt("q"), ...bash("b1", cmd)]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only) (shell edits may be incomplete)" });
    expect(p.hints).toEqual([]);
    expect(p.files.map((f) => f.path)).toEqual([
      `${P}/context/archive/x`,
      `${P}/context/archive/x/change.md`,
      `${P}/context/changes/x`,
    ]);
  });

  test("SPLIT-OPAQUE: the same command with an empty bashEditDiff still splits", () => {
    const cmd = "node scripts/build.mjs && git mv context/changes/x context/archive/x && sed -i 's/a/b/' context/archive/x/change.md";
    const p = one([prompt("q"), toolUse("b1", "Bash", { command: cmd }), toolResult("b1", "", { toolUseResult: { bashEditDiff: { files: [] } } })]);
    expect(p).toMatchObject({ status: "no-changes", reason: "no code edits (documentation only) (shell edits may be incomplete)" });
  });

  test("SPLIT-OPAQUE negative: opaque command, git mv of files, sed of src/a.ts keeps src/a.ts as code", () => {
    const cmd = "node scripts/build.mjs && git mv old/a.ts new/a.ts && sed -i 's/a/b/' src/a.ts";
    const p = one([prompt("q"), ...bash("b1", cmd)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran (shell edits may be incomplete)" });
    expect(p.files.map((f) => f.path)).toEqual([`${P}/new/a.ts`, `${P}/old/a.ts`, `${P}/src/a.ts`]);
    expect(hintPaths([prompt("q"), ...bash("b1", cmd)])).toEqual([`${P}/src/a.ts`]);
  });

  test("C10: git rm is git-made beside a parsed sed", () => {
    const cmd = "git rm old/a.ts && sed -i 's/a/b/' src/a.ts";
    const p = one([prompt("q"), ...bash("b1", cmd)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran (shell edits may be incomplete)" });
    expect(p.files.map((f) => f.path)).toEqual([`${P}/old/a.ts`, `${P}/src/a.ts`]);
    expect(p.hints.map((h) => h.path)).toEqual([`${P}/src/a.ts`]);
  });

  test("an extensionless git mv dest with no child stays listed; a plain extensionless target stays code", () => {
    const makefile = one([prompt("q"), ...bash("b1", "node scripts/build.mjs && git mv src/GNUmakefile dest/GNUmakefile && sed -i 's/a/b/' README.md")]);
    expect(makefile.status).toBe("no-changes");
    expect(makefile.files.map((f) => f.path)).toContain(`${P}/dest/GNUmakefile`);
    const plain = one([prompt("q"), ...bash("b1", "node scripts/build.mjs && git mv old/a.ts new/a.ts && sed -i 's/a/b/' Makefile")]);
    expect(plain.hints.map((h) => h.path)).toEqual([`${P}/Makefile`]);
  });

  test("a non-empty diff on an opaque command does not split git mv from the plain edit", () => {
    const cmd = "node scripts/build.mjs && git mv old/a.ts new/a.ts && sed -i 's/a/b/' src/a.ts";
    const paths = [`${P}/old/a.ts`, `${P}/new/a.ts`, `${P}/src/a.ts`];
    const p = one([prompt("q"), toolUse("b1", "Bash", { command: cmd }), toolResult("b1", "", { toolUseResult: diffOf(paths) })]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(p.hints.map((h) => h.path).sort()).toEqual([...paths].sort());
  });

  test("Q4: a later background check with no notification keeps a covering pass", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bgBash("b2", "t1", "pnpm lint")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit; a later background check did not report" });
    expect(p.hints).toEqual([]);
    expect(p.recommendation).toBe("skim");
  });

  test("Q4: several quiet background checks add the suffix once", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bgBash("b2", "t1", "pnpm lint"), ...bgBash("b3", "t2", "pnpm test")]);
    expect(p.reason).toBe("pnpm test passed after last edit; a later background check did not report");
  });

  test("Q4 negative: no earlier pass stays unchecked", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm lint")])).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("Q4 negative: a foreground check with no result is unchanged", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", "pnpm lint", { none: true })]);
    expect(p).toMatchObject({ status: "unchecked", reason: "check did not complete" });
    expect(p.reason).not.toContain("did not report");
    expect(p.hints).toEqual([]);
  });

  test("Q4: a quiet background check launched before the covering pass adds no suffix", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm lint"), ...bash("b2", "pnpm test")]).reason).toBe("pnpm test passed after last edit");
  });

  test.each([130, 137, 143, 144])("Q5: foreground exit %s alone did not complete", (code) => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: code })])).toMatchObject({ status: "unchecked", reason: "check did not complete" });
  });

  test("Q5: exit 137 after a passing check stays checked", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", "pnpm lint", { exit: 137 })])).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last edit",
    });
  });

  test("Q5: exit 1 is still failing", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 })])).toMatchObject({ status: "failing", reason: "pnpm test failed (exit 1)" });
  });

  test("Q5: a covering failure stays failing when a later signal arrives", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...bash("b2", "pnpm lint", { exit: 137 })])).toMatchObject({
      status: "failing",
      reason: "pnpm test failed (exit 1)",
    });
  });

  test("Q5: a foreground signal does not open the Fix phase", () => {
    const lines = [prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 137 }), ...edit("e2", `${P}/src/a.test.ts`)];
    const a = createAnalyzer({ detail: true });
    for (const l of lines) a.push(l);
    const p = a.finish().prompts[0]!;
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(p.hints.map((h) => h.rule)).not.toContain("test-modified-during-fix");
    const steps = a.details()[0]!.steps;
    expect(steps.map((s) => s.phase)).not.toContain("fix");
    const check = steps.find((s) => s.check !== undefined)!;
    expect(check.title).toBe("Run pnpm test -> no result");
    expect(check.check).toMatchObject({ exitCode: null, passed: null });
    expect(check.check?.stopped).toBeUndefined();
  });

  test.each([
    ["failed", "exit code 137"],
    ["completed", "exit code 143"],
    ["", "exit code 130"],
    ["failed", "exit code 144"],
  ])("Q5: background notification status %j with %s is a signal stop", (status, summary) => {
    const note = status === "" ? taskNotification({ taskId: "t1", summary }) : taskNotification({ taskId: "t1", status, summary });
    const lines = [prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), note];
    const a = createAnalyzer({ detail: true });
    for (const l of lines) a.push(l);
    expect(a.finish().prompts[0]).toMatchObject({ status: "unchecked", reason: "check did not complete" });
    const check = a.details()[0]!.steps.find((s) => s.check !== undefined)!;
    expect(check.title).toBe("Run pnpm test -> no result");
    expect(check.check).toMatchObject({ exitCode: null, passed: null, background: true });
    expect(check.check?.stopped).toBeUndefined();
  });

  test("Q5: a background signal after a covering pass stays checked", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      ...bash("b1", "pnpm test"),
      ...bgBash("b2", "t2", "pnpm lint"),
      taskNotification({ taskId: "t2", status: "failed", summary: "exit code 137" }),
    ];
    expect(one(lines)).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test("C3: a killed notification stays check stopped even when the summary names exit 143", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bgBash("b1", "t1", "pnpm test"), taskNotification({ taskId: "t1", status: "killed", summary: "exit code 143" })])).toMatchObject({
      status: "unchecked",
      reason: "check stopped",
    });
  });

  test("Q2: subagent pass, then main pass, then subagent fail, by timestamp, is failing", () => {
    const lines = [
      prompt("q", { timestamp: at(0) }),
      toolUse("e1", "Edit", { file_path: F, old_string: "a", new_string: "b" }, at(1)),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]), ts: at(2) }),
      toolUse("ag", "Agent", { description: "Run the test suite", prompt: "p" }, at(3)),
      toolUse("b1", "Bash", { command: "pnpm test" }, at(30)),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" }, ts: at(31) }),
      toolResult("ag", "done", { ts: at(50) }),
    ];
    let n = 0;
    const side = (type: string, ts: string, message: unknown, extra: Record<string, unknown> = {}): string => {
      n++;
      return JSON.stringify({ type, uuid: `A-${n}`, isSidechain: true, agentId: "A", sessionId: "s", cwd: P, timestamp: ts, message, ...extra });
    };
    const check = (id: string, t0: number, t1: number, exit = 0): string[] => [
      side("assistant", at(t0), { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "pnpm test" } }] }),
      exit === 0
        ? side("user", at(t1), { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, { toolUseResult: { stdout: "ok" } })
        : side("user", at(t1), { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `Exit code ${exit}\n1 failed`, is_error: true }] }),
    ];
    const tr = parseSubagent(
      [side("user", at(3.5), { role: "user", content: "the delegated task" }), ...check("c1", 10, 11), ...check("c2", 40, 41, 1)],
      { agentId: "A", description: "Run the test suite" },
    );
    const p = analyzeSession(lines, { subagents: new Map([["ag", tr]]) }).prompts[0]!;
    expect(p.status).toBe("failing");
    expect(p.reason).toContain("failed");
    expect(p.reason).toContain("(by subagent Run the test suite)");
    expect(p.reason).not.toContain("passed");
    expect(p.recommendation).toBe("read-flagged");
    expect(p.hints).toEqual([]);
  });
});

describe("C13: gate script after an absolute cd", () => {
  const P = "/home/user/project";
  const diffOf = (paths: string[]) => ({
    bashEditDiff: {
      files: paths.map((filePath) => ({ filePath, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] })),
    },
  });
  const run = (cmd: string) =>
    one([
      prompt("q"),
      toolUse("b1", "Bash", { command: cmd }),
      toolResult("b1", "", { toolUseResult: diffOf([`${P}/src/a.ts`]) }),
    ]);

  test("a sibling worktree gate script lets the merge diff stay git-made", () => {
    const cmd = `cd ${P}-x && node scripts/gate.mjs --merge > /tmp/g.txt && git merge --no-ff b && sed -i 's/a/b/' README.md`;
    expect(run(cmd)).toMatchObject({ status: "no-changes", reason: "no edits (git operations only)" });
  });

  test("an unrelated absolute directory and a non-gate script stay opaque", () => {
    const other = `cd /tmp/other && node scripts/gate.mjs && git merge --no-ff b && sed -i 's/a/b/' README.md`;
    const build = `cd ${P} && node scripts/build.mjs && git merge --no-ff b && sed -i 's/a/b/' README.md`;
    expect(run(other).status).toBe("unchecked");
    expect(run(build).status).toBe("unchecked");
  });
});

describe("review round 1 status", () => {
  const P = "/home/user/project";
  const diffOf = (paths: string[]) => ({
    bashEditDiff: {
      files: paths.map((filePath) => ({ filePath, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] })),
    },
  });
  const withDiff = (cmd: string, paths: string[]) =>
    one([prompt("q"), toolUse("b1", "Bash", { command: cmd }), toolResult("b1", "", { toolUseResult: diffOf(paths) })]);

  test("eval cd then a relative sed is unchecked, not scratch", () => {
    const cmd = `cd /tmp/x; eval "cd /home/user/project"; sed -i 's/a/b/' src/a.ts`;
    expect(one([prompt("q"), ...bash("b1", cmd)])).toMatchObject({
      status: "unchecked",
      reason: "no checks ran (shell edits may be incomplete)",
    });
  });

  test("source and builtin cd then a relative sed are unchecked, not scratch", () => {
    for (const hide of ["source env.sh", "builtin cd /home/user/project", ". ./env.sh"]) {
      const cmd = `cd /tmp/x; ${hide}; sed -i 's/a/b/' src/a.ts`;
      expect(one([prompt("q"), ...bash("b1", cmd)]), hide).toMatchObject({
        status: "unchecked",
        reason: "no checks ran (shell edits may be incomplete)",
      });
    }
  });

  test("python -c sys.modules subprocess beside a merge is unchecked", () => {
    const cmd = `git merge b && sed -i 's/x/y/' plan.md && python3 -c "import sys; sys.modules['subprocess'].run(['sh','-c','echo > src/c.ts'])"`;
    expect(withDiff(cmd, [`${P}/plan.md`, `${P}/src/c.ts`])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("node --eval before a gate script beside a merge is unchecked", () => {
    const cmd = `git merge b && sed -i 's/x/y/' plan.md && node --eval="require('fs').writeFileSync('src/c.ts','x')" scripts/gate.mjs`;
    expect(withDiff(cmd, [`${P}/plan.md`, `${P}/src/c.ts`])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("node --require before a gate script beside a merge is unchecked", () => {
    const cmd = "git merge b && sed -i 's/x/y/' plan.md && node --require=/tmp/x.cjs scripts/gate.mjs";
    expect(withDiff(cmd, [`${P}/plan.md`, `${P}/src/c.ts`])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("npm install --frozen-lockfile beside a merge is unchecked", () => {
    const cmd = "git merge b && sed -i 's/x/y/' plan.md && npm install --frozen-lockfile";
    expect(withDiff(cmd, [`${P}/plan.md`, `${P}/src/c.ts`])).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("a dash-less heredoc code write then a passing check is checked", () => {
    const cmd = "python3 <<'EOF'\np = \"src/a.ts\"\nopen(p, 'w').write('x')\nEOF";
    expect(one([prompt("q"), ...bash("b1", cmd), ...bash("b2", "pnpm test")])).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last edit (shell edits may be incomplete)",
    });
  });

  test("a dash-less heredoc code write alone is unchecked", () => {
    const cmd = "python3 <<'EOF'\np = \"src/a.ts\"\nopen(p, 'w').write('x')\nEOF";
    expect(one([prompt("q"), ...bash("b1", cmd)])).toMatchObject({
      status: "unchecked",
      reason: "no checks ran (shell edits may be incomplete)",
    });
  });

  test("an absolute path with .. is a code edit, not scratch", () => {
    const cmd = "sed -i 's/a/b/' /tmp/../home/user/project/src/a.ts";
    const p = one([prompt("q"), ...bash("b1", cmd)]);
    expect(p).toMatchObject({ status: "unchecked", reason: "no checks ran (shell edits may be incomplete)" });
    expect(p.files.map((f) => f.path)).toEqual(["/home/user/project/src/a.ts"]);
  });

  test("a diff path under /tmp/.. is code", () => {
    const raw = "/tmp/../home/user/project/src/a.ts";
    const p = withDiff("echo hi", [raw]);
    expect(p.status).toBe("unchecked");
    expect(p.files.map((f) => f.path)).toEqual(["/home/user/project/src/a.ts"]);
  });
});

describe("C18: documentation after an untrusted absolute cd", () => {
  const heredoc = (name: string) => `cd /abs/notes; python3 - <<'EOF'\nopen('${name}','w').write('x')\nEOF`;

  test("a doc write after the check stays checked, a code write is unchecked", () => {
    const checked = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", heredoc("plan.md"))]);
    expect(checked).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last code edit; 1 documentation edit after it (shell edits may be incomplete)",
    });
    expect(checked.files.map((f) => f.path)).toContain("/abs/notes/plan.md");
    const unchecked = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...bash("b2", heredoc("a.ts"))]);
    expect(unchecked.status).toBe("unchecked");
  });
});

describe("status-tree (S-37): the check ran on the edited tree", () => {
  const P = "/home/user/project";
  const WT = `${P}/.claude/worktrees/wt-1`;
  const SRC = `${P}/src/a.ts`;
  const WTSRC = `${WT}/src/a.ts`;
  const inCwd = (lines: string[], cwd: string): string[] =>
    lines.map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      o.cwd = cwd;
      return JSON.stringify(o);
    });
  const withSub = (parent: string[], sub: string[]) => {
    const a = createAnalyzer();
    for (const l of [prompt("go"), ...parent, toolUse("ag", "Agent", { description: "d", isolation: "worktree" }), toolResult("ag", "done")]) a.push(l);
    a.addSubagent("ag", sub, { agentId: "a1", description: "d" });
    return a.finish().prompts[0]!;
  };
  const scopedPaths = (p: ReturnType<typeof one>): (string | null)[] => p.hints.filter((h) => h.rule === "check-scope").map((h) => h.path);

  test("unplaced named filters flag the edited file; other package selectors stay whole-project", () => {
    for (const cmd of ["pnpm --filter @acme/web test", "pnpm -F web test", "pnpm --filter=web test", "turbo run test --filter=web", "npm test -w web"]) {
      const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", cmd)]);
      expect(scopedPaths(p), cmd).toEqual([SRC]);
    }
    for (const cmd of ["pnpm -r test", "pnpm --filter './packages/*' test", "nx run web:test", "pnpm test"]) {
      const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", cmd)]);
      expect(scopedPaths(p), cmd).toEqual([]);
    }
  });

  test("an unplaced filter next to a root-level run is still whole-project", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "pnpm test && pnpm --filter web test")]);
    expect(scopedPaths(p)).toEqual([]);
  });

  // Records are stamped in creation order, so the pieces are built in order: head, the Agent call, the subagent, the parent's tail.
  const withSubThen = (head: () => string[], sub: () => string[], tail: () => string[], isolation = true) => {
    const a = createAnalyzer();
    const lines = [prompt("go"), ...head(), toolUse("ag", "Agent", isolation ? { description: "d", isolation: "worktree" } : { description: "d" }), toolResult("ag", "done")];
    const subLines = sub();
    const tailLines = tail();
    for (const l of lines) a.push(l);
    a.addSubagent("ag", subLines, { agentId: "a1", description: "d" });
    for (const l of tailLines) a.push(l);
    return a.finish().prompts[0]!;
  };

  test("a check of the main tree after an edit made only in an agent worktree does not verify it", () => {
    const sub = () => inCwd([prompt("t"), ...edit("s1", WTSRC)], WT);
    expect(withSubThen(() => [], sub, () => bash("pb", "pnpm test")).status).toBe("unchecked");
    expect(withSubThen(() => [], sub, () => bash("pb", "pnpm -C packages/web test")).status).toBe("unchecked");
  });

  test("a main-tree edit stays unchecked next to a worktree check even when a test-file root shares its stem", () => {
    const p = withSub(edit("e1", SRC), inCwd([prompt("t"), ...bash("sb", "pnpm vitest run src/a.test.ts")], WT));
    expect(p.status).toBe("unchecked");
  });

  test("a worktree check covers a main-tree file by folder name only inside its own tree", () => {
    const p = withSub(
      [...edit("e1", `${P}/src/api/x.ts`), ...edit("e2", `${P}/src/api/y.ts`)],
      inCwd([prompt("t"), ...edit("s1", `${WT}/src/api/x.ts`), ...bash("sb", "pnpm vitest run src/api")], WT),
    );
    expect(p.status).toBe("checked");
    expect(scopedPaths(p)).toEqual([`${P}/src/api/x.ts`, `${P}/src/api/y.ts`]);
  });

  test("a relative edit path is resolved: a worktree check that covers nothing does not make it checked", () => {
    const relEdit = [
      toolUse("e1", "Edit", { file_path: "src/a.ts", old_string: "a", new_string: "b" }),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]) }),
    ];
    const p = withSub(relEdit, inCwd([prompt("t"), ...bash("sb", "pnpm test")], WT));
    expect(p.status).toBe("unchecked");
  });

  describe("tree reverted (F4)", () => {
    test("a check that passes while the edits are stashed is not a verification", () => {
      const p = one([prompt("q"), ...edit("e1", SRC), ...bash("g1", "git stash"), ...bash("b1", "pnpm test"), ...bash("g2", "git stash pop")]);
      expect(p.status).toBe("unchecked");
    });

    test("stashed and never restored: still unchecked", () => {
      expect(one([prompt("q"), ...edit("e1", SRC), ...bash("g1", "git stash push -u"), ...bash("b1", "pnpm test")]).status).toBe("unchecked");
    });

    test("a check after stash pop verifies the edits", () => {
      const p = one([prompt("q"), ...edit("e1", SRC), ...bash("g1", "git stash"), ...bash("g2", "git stash pop"), ...bash("b1", "pnpm test")]);
      expect(p.status).toBe("checked");
    });

    test("stash, check and pop in one command is not a verification", () => {
      expect(one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "git stash && pnpm test; git stash pop")]).status).toBe("unchecked");
    });

    test.each(["git checkout -- .", "git checkout -- src/a.ts", "git restore src/a.ts", "git restore ."])("%s reverts the edit until it is made again", (cmd) => {
      const reverted = one([prompt("q"), ...edit("e1", SRC), ...bash("g1", cmd), ...bash("b1", "pnpm test")]);
      expect(reverted.status).toBe("unchecked");
      const again = one([prompt("q"), ...edit("e1", SRC), ...bash("g1", cmd), ...edit("e2", SRC), ...bash("b1", "pnpm test")]);
      expect(again.status).toBe("checked");
    });

    test("read-only and unrelated git commands do not count as a revert", () => {
      for (const cmd of ["git stash list", "git stash show -p", "git restore --staged src/a.ts", "git checkout -b feature", "git checkout -- other/file.ts"]) {
        expect(one([prompt("q"), ...edit("e1", SRC), ...bash("g1", cmd), ...bash("b1", "pnpm test")]).status, cmd).toBe("checked");
      }
    });

    test("a revert of one file leaves the other edit checked and flags the reverted file", () => {
      const p = one([prompt("q"), ...edit("e1", SRC), ...edit("e2", `${P}/src/b.ts`), ...bash("g1", "git checkout -- src/a.ts"), ...bash("b1", "pnpm test")]);
      expect(p.status).toBe("checked");
      expect(scopedPaths(p)).toEqual([SRC]);
    });

    test("a check before the revert keeps its verdict", () => {
      expect(one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "pnpm test"), ...bash("g1", "git stash"), ...bash("g2", "git stash pop")]).status).toBe("checked");
    });
  });
});

describe("status-tree review round 1", () => {
  const P = "/home/user/project";
  const WT = `${P}/.claude/worktrees/wt-1`;
  const SRC = `${P}/src/a.ts`;
  const inCwd = (lines: string[], cwd: string): string[] =>
    lines.map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      o.cwd = cwd;
      return JSON.stringify(o);
    });
  const scopedPaths = (p: ReturnType<typeof one>): (string | null)[] => p.hints.filter((h) => h.rule === "check-scope").map((h) => h.path);
  const run = (head: () => string[], sub: () => string[], tail: () => string[], isolation: boolean) => {
    const a = createAnalyzer();
    const lines = [prompt("go"), ...head(), toolUse("ag", "Agent", isolation ? { description: "d", isolation: "worktree" } : { description: "d" }), toolResult("ag", "done")];
    const subLines = sub();
    const tailLines = tail();
    for (const l of lines) a.push(l);
    a.addSubagent("ag", subLines, { agentId: "a1", description: "d" });
    for (const l of tailLines) a.push(l);
    return a.finish().prompts[0]!;
  };

  test("1: an unplaced filter in an agent worktree covers no more of it than in the main tree", () => {
    const sub = () => inCwd([prompt("t"), ...edit("s1", `${WT}/src/a.ts`), ...bash("sb", "pnpm --filter @acme/web test")], WT);
    expect(run(() => [], sub, () => [], true).status).toBe("unchecked");
    const named = () => inCwd([prompt("t"), ...edit("s1", `${WT}/packages/core/src/a.ts`), ...bash("sb", "pnpm --filter @acme/core test")], WT);
    expect(run(() => [], named, () => [], true).status).toBe("checked");
  });

  test.each(["git stash 2>&1", "git stash >/dev/null 2>&1", "git -C /home/user/project stash", "git --no-pager stash", "git checkout -f main", "git switch -f main", "git switch --discard-changes main"])(
    "2: %s reverts the edit",
    (cmd) => {
      expect(one([prompt("q"), ...edit("e1", SRC), ...bash("g1", cmd), ...bash("b1", "pnpm test")]).status).toBe("unchecked");
    },
  );

  test("3: a subagent without isolation shares the main checkout: its stash reverts the parent's edit", () => {
    const status = run(() => edit("e1", SRC), () => [prompt("t"), ...bash("sg", "git stash")], () => bash("pb", "pnpm test"), false).status;
    expect(status).toBe("unchecked");
  });

  test("3: a parent stash makes a subagent's later check no verification", () => {
    const status = run(() => [...edit("e1", SRC), ...bash("g1", "git stash")], () => [prompt("t"), ...bash("sb", "pnpm test")], () => [], false).status;
    expect(status).toBe("unchecked");
  });

  test("3: a stash in an agent worktree does not revert the main checkout", () => {
    const status = run(() => edit("e1", SRC), () => inCwd([prompt("t"), ...bash("sg", "git stash")], WT), () => bash("pb", "pnpm test"), true).status;
    expect(status).toBe("checked");
  });

  test("4: an exclusion filter is not the whole project", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "pnpm --filter '!web' test")]);
    expect(scopedPaths(p)).toEqual([SRC]);
  });

  test("5: edits only in an agent worktree stay unverified by a scoped main-tree check that follows them", () => {
    const sub = () => inCwd([prompt("t"), ...edit("s1", `${WT}/packages/web/src/a.ts`)], WT);
    expect(run(() => [], sub, () => bash("pb", "pnpm -C packages/web test"), true).status).toBe("unchecked");
  });

  test("6: a failing git stash pop still brings the edits back", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bash("g1", "git stash"), ...bash("g2", "git stash pop", { exit: 1, output: "CONFLICT" }), ...bash("b1", "pnpm test")]);
    expect(p.status).toBe("checked");
  });

  test("7: a cut command with a revert reverts everything", () => {
    const cmd = `git checkout -- ${Array.from({ length: 500 }, (_, i) => `other/file${i}.ts`).join(" ")} src/a.ts`;
    expect(cmd.length).toBeGreaterThan(4000);
    expect(one([prompt("q"), ...edit("e1", SRC), ...bash("g1", cmd), ...bash("b1", "pnpm test")]).status).toBe("unchecked");
  });

  test("8: a named filter matching the package directory of the edit covers it", () => {
    const CORE = `${P}/packages/core/src/a.ts`;
    const same = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm --filter @acme/core test")]);
    expect(same.status).toBe("checked");
    expect(scopedPaths(same)).toEqual([]);
    const other = one([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm --filter @acme/web test")]);
    expect(scopedPaths(other)).toEqual([CORE]);
  });
});

describe("status-evidence (S-38) phase 1: the newest result per check family", () => {
  const run = (...steps: string[][]) => one([prompt("q"), ...edit("e1"), ...steps.flat()]);

  test("a failing test is not hidden by a later passing lint, build or typecheck", () => {
    for (const later of ["pnpm lint", "pnpm build", "pnpm typecheck", "tsc --noEmit", "cargo clippy"]) {
      expect(run(bash("b1", "pnpm test", { exit: 1, output: "1 failed" }), bash("b2", later))).toMatchObject({
        status: "failing",
        reason: "pnpm test failed: 1 failed (not cleared by the later " + later + " pass)",
      });
    }
  });

  test("a failing lint is not hidden by a later passing test", () => {
    expect(run(bash("b1", "pnpm lint", { exit: 1, output: "2 errors" }), bash("b2", "pnpm test")).status).toBe("failing");
  });

  test("a later pass of the same family clears the failure (unchanged)", () => {
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "pnpm test")).status).toBe("checked");
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "vitest run")).status).toBe("checked");
    expect(run(bash("b1", "pnpm lint", { exit: 1 }), bash("b2", "pnpm test"), bash("b3", "pnpm lint")).status).toBe("checked");
  });

  test("a failure before the last edit does not count (unchanged)", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...edit("e2"), ...bash("b2", "pnpm lint")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm lint passed after last edit" });
  });

  test("an edit after the last check is still unchecked (unchanged)", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test", { exit: 1 }), ...bash("b2", "pnpm lint"), ...edit("e2")]);
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("all families passing is checked (unchanged)", () => {
    const p = run(bash("b1", "pnpm test"), bash("b2", "pnpm lint"), bash("b3", "pnpm build"));
    expect(p).toMatchObject({ status: "checked", reason: "pnpm build passed after last edit" });
  });

  test("a masked failure of one family is not hidden by a pass of another", () => {
    expect(run(bash("b1", "pytest -q | tail -3", { output: "2 failed, 3 passed" }), bash("b2", "pnpm lint")).status).toBe("failing");
  });

  test("a background failure of one family is not hidden by a pass of another", () => {
    const p = run(
      bgBash("b1", "t1", "pnpm test"),
      [taskNotification({ taskId: "t1", status: "failed", summary: 'Background command "pnpm test" failed with exit code 1' })],
      bash("b2", "pnpm lint"),
    );
    expect(p.status).toBe("failing");
  });

  test("an unknown check belongs to the family other", () => {
    expect(run(bash("b1", "pnpm run e2e-smoke", { exit: 1 }), bash("b2", "pnpm test")).status).toBe("checked"); // not a check command: no family
    expect(run(bash("b1", "gh pr checks", { exit: 1 }), bash("b2", "pnpm test")).status).toBe("failing");
    expect(run(bash("b1", "gh pr checks", { exit: 1 }), bash("b2", "pnpm test"), bash("b3", "gh pr checks")).status).toBe("checked");
  });

  test("a chain belongs to every family it runs", () => {
    expect(run(bash("b1", "pnpm lint && pnpm test", { exit: 1 }), bash("b2", "pnpm lint")).status).toBe("failing");
    expect(run(bash("b1", "pnpm lint && pnpm test", { exit: 1 }), bash("b2", "pnpm lint"), bash("b3", "pnpm test")).status).toBe("checked");
  });

  test("an aggregate pass (pnpm check) counts for every family; its failure only for other", () => {
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "pnpm check")).status).toBe("checked");
    expect(run(bash("b1", "pnpm check", { exit: 1 }), bash("b2", "pnpm test")).status).toBe("failing");
    expect(run(bash("b1", "pnpm check", { exit: 1 }), bash("b2", "pnpm check")).status).toBe("checked");
  });
});

describe("status-evidence (S-38) phase 2: result not observed", () => {
  const run = (...steps: string[][]) => one([prompt("q"), ...edit("e1"), ...steps.flat()]);

  test.each([
    "pnpm test &",
    "pnpm test > /dev/null 2>&1 || true",
    "pnpm test &>/dev/null; echo done",
    "pnpm test | wc -l",
    "pnpm test | grep -c FAIL",
  ])("%s does not make the prompt checked", (cmd) => {
    expect(run(bash("b1", cmd, { output: "" }))).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("an observed check is unchanged: output discarded without a masked exit, a tail pipe, a plain pass", () => {
    for (const cmd of ["pnpm test > /dev/null 2>&1", "pnpm test 2>&1 | tail -3", "pnpm test"]) {
      expect(run(bash("b1", cmd, { output: "12 passed" })).status).toBe("checked");
    }
  });

  test("a hidden pass does not hide an earlier failure, and a failing exit code is still read", () => {
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "pnpm test > /dev/null 2>&1 || true", { output: "" }))).toMatchObject({
      status: "failing",
      reason: "pnpm test failed (exit 1)",
    });
    expect(run(bash("b1", "pnpm test | wc -l", { output: "3 failed" })).status).toBe("failing");
  });

  test("a hidden check before a real pass changes nothing", () => {
    expect(run(bash("b1", "pnpm lint &", { output: "" }), bash("b2", "pnpm test")).status).toBe("checked");
  });

  test("a masked failure of a discarded-output check still shows when a later command prints it", () => {
    expect(run(bash("b1", "pnpm test >/dev/null 2>&1; echo EXIT=$?", { output: "EXIT=1" })).status).toBe("failing");
  });

  test("detail mode: the hidden check has no verdict", () => {
    const a = createAnalyzer({ detail: true });
    for (const l of [prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test &", { output: "" })]) a.push(l);
    a.finish();
    const check = a.details()[0]!.steps.find((s) => s.check !== undefined)!;
    expect(check.check).toMatchObject({ exitCode: null, passed: null });
  });
});

describe("status-evidence review round 1", () => {
  const run = (...steps: string[][]) => one([prompt("q"), ...edit("e1"), ...steps.flat()]);

  test("check:<x> is not an aggregate: its family is the one of <x>", () => {
    for (const later of ["pnpm check:types", "pnpm check:lint", "pnpm run check:tsc", "pnpm check:foo"]) {
      expect(run(bash("b1", "pnpm test", { exit: 1, output: "1 failed" }), bash("b2", later)).status).toBe("failing");
    }
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "pnpm check:test")).status).toBe("checked");
    expect(run(bash("b1", "pnpm test", { exit: 1 }), bash("b2", "pnpm check")).status).toBe("checked");
  });

  test("a backgrounded check that is waited for, or another segment, stays observed", () => {
    expect(run(bash("b1", "pnpm test & wait", { output: "ok" })).status).toBe("checked");
    expect(run(bash("b1", "pnpm lint & pnpm test", { output: "ok" })).status).toBe("checked");
    expect(run(bash("b1", "pnpm lint & pnpm test &", { output: "" })).status).toBe("unchecked");
  });

  test("a pass followed by a check whose result was not observed is unchecked; alone it is no check", () => {
    expect(run(bash("b1", "pnpm test"), bash("b2", "pnpm typecheck | wc -l", { output: "0" }))).toMatchObject({
      status: "unchecked",
      reason: "check did not complete",
    });
    expect(run(bash("b1", "pnpm test"), bash("b2", "pnpm lint &", { output: "" })).status).toBe("unchecked");
    expect(run(bash("b1", "pnpm typecheck | wc -l", { output: "0" }), bash("b2", "pnpm test")).status).toBe("checked");
    expect(run(bash("b1", "pnpm typecheck | wc -l", { output: "0" }))).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("a count-only pipe with a quiet grep is not observed", () => {
    expect(run(bash("b1", "pnpm test | grep -q passed", { output: "" }))).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("a scoped pass that supersedes an earlier full-project failure says so", () => {
    const WEB = "/home/user/project/packages/web/src/a.ts";
    const p = one([prompt("q"), ...edit("e1", WEB), ...bash("b1", "pnpm test", { exit: 1, output: "1 failed" }), ...bash("b2", "cd packages/web && pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("earlier full run failed");
    // Unchanged: a pass of the same scope as the failure carries no such note.
    const same = one([prompt("q"), ...edit("e1", WEB), ...bash("b1", "pnpm test", { exit: 1 }), ...bash("b2", "pnpm test")]);
    expect(same.reason).toBe("pnpm test passed after last edit");
  });

  test("L13: a failing full run then an edit then a passing scoped check keeps the earlier-failure note", () => {
    const WEB = "/home/user/project/packages/web/src/a.ts";
    const p = one([
      prompt("q"),
      ...edit("e1", WEB),
      ...bash("b1", "pnpm test", { exit: 1, output: "1 failed" }),
      ...edit("e2", WEB),
      ...bash("b2", "cd packages/web && pnpm test"),
    ]);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("earlier full run failed");
  });

  test("L13: an intervening passing full run clears the earlier-failure note", () => {
    const WEB = "/home/user/project/packages/web/src/a.ts";
    const p = one([
      prompt("q"),
      ...edit("e1", WEB),
      ...bash("b1", "pnpm test", { exit: 1, output: "1 failed" }),
      ...bash("b2", "pnpm test"),
      ...edit("e2", WEB),
      ...bash("b3", "cd packages/web && pnpm test"),
    ]);
    expect(p.status).toBe("checked");
    expect(p.reason).not.toContain("earlier full run failed");
  });
});

describe("status-exit-owner (S-42)", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) => one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);

  test("an && chain stays reliable: output is not inspected", () => {
    expect(run("pytest && echo ok", { output: "1 failed" })).toMatchObject({
      status: "checked",
      reason: "pytest passed after last edit",
    });
    expect(run("gh run watch --exit-status 12345 && echo done", { output: "1 failed" })).toMatchObject({
      status: "checked",
      reason: "gh run watch --exit-status 12345 passed after last edit",
    });
  });

  test.each(["pnpm test && echo ok || true", "pnpm test && echo ok; true", "pnpm test && echo ok\ntrue"])(
    "%j is masked by a later operator",
    (cmd) => {
      expect(run(cmd, { output: "12 passed" }).reason).toContain("(exit code not verified)");
      expect(run(cmd, { output: "2 failed" })).toMatchObject({
        status: "failing",
        reason: "pnpm test output indicates failures (exit code masked)",
      });
    },
  );

  test("a filter pipe's non-zero exit is not a failure when the output shows none", () => {
    for (const cmd of ["pnpm test | grep FAIL", "pnpm test | rg FAIL", "pnpm test | awk '/FAIL/'", "pnpm test | sed -n '/FAIL/p'"]) {
      expect(run(cmd, { exit: 1, output: "" }), cmd).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    }
  });

  test("a failure signal in a filtered check still fails it", () => {
    expect(run("pnpm test | grep FAIL", { exit: 1, output: "2 failed" })).toMatchObject({
      status: "failing",
      reason: "pnpm test failed: 2 failed",
    });
    expect(run("node --test | grep fail", { exit: 1, output: "ℹ fail 2" })).toMatchObject({ status: "failing" });
  });

  test("a signal exit of a filtered check is unchanged", () => {
    expect(run("pnpm test | grep FAIL", { exit: 137, output: "" })).toMatchObject({
      status: "unchecked",
      reason: "check did not complete",
    });
  });

  test("detail mode: a filtered no-match has no result", () => {
    const a = createAnalyzer({ detail: true });
    for (const l of [prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test | grep FAIL", { exit: 1, output: "" })]) a.push(l);
    a.finish();
    const check = a.details()[0]!.steps.find((s) => s.check !== undefined)!;
    expect(check.title).toBe("Run pnpm test -> no result");
    expect(check.check).toMatchObject({ exitCode: null, passed: null });
  });

  test("--exit-zero hides a clean exit and still surfaces a failure in the output", () => {
    expect(run("flake8 --exit-zero", { output: "12 passed" }).reason).toContain("(exit code not verified)");
    expect(run("flake8 --exit-zero", { output: "1 failed" })).toMatchObject({
      status: "failing",
      reason: "flake8 --exit-zero output indicates failures (exit code masked)",
    });
  });

  test("flake8 --exit-zero with a diagnostic line is failing", () => {
    expect(run("flake8 --exit-zero", { output: "src/a.py:1:1: F401 'os' imported but unused" })).toMatchObject({
      status: "failing",
      reason: "flake8 --exit-zero output indicates failures (exit code masked)",
    });
    const esc = String.fromCharCode(27);
    expect(run("flake8 --exit-zero", { output: `${esc}[31msrc/a.py:1:1: F401 'os' imported but unused` })).toMatchObject({
      status: "failing",
    });
  });

  test.each(["eslint --print-config src/a.ts", "make -q test", "make --question test", "make -qk test"])(
    "%s is not a passing check",
    (cmd) => {
      expect(run(cmd)).toMatchObject({ status: "unchecked", reason: "no checks ran" });
      expect(run(cmd, { exit: 1, output: "out of date" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    },
  );

  test("a coloured node:test summary is still a failure under a masked exit", () => {
    const esc = String.fromCharCode(27);
    expect(run("node --test; echo done", { output: `${esc}[34mℹ fail 1${esc}[39m` })).toMatchObject({ status: "failing" });
  });

  test("make -I with an attached directory is still a check", () => {
    expect(run("make -Iquery test", { exit: 2, output: "recipe failed" })).toMatchObject({ status: "failing" });
  });

  test("a later & masks the check, and a filter stops at the first non-pipe", () => {
    expect(run("pnpm test && echo ok &", { output: "12 passed" }).reason).toContain("(exit code not verified)");
    expect(run("pnpm test | grep FAIL; rg x", { exit: 1, output: "" }).status).toBe("failing");
  });
});

describe("filtered check actions (S-58)", () => {
  const run = (checkRecords: string[]) => {
    const analyzer = createAnalyzer({ detail: true });
    for (const line of [prompt("q"), ...edit("e1"), ...checkRecords]) analyzer.push(line);
    const promptResult = analyzer.finish().prompts[0];
    const step = analyzer.details()[0]!.steps.find((s) => s.check !== undefined);
    return { promptResult, step };
  };

  test.each([
    "pnpm test | grep FAIL",
    "pnpm test | rg FAIL",
    "pnpm test | awk '/FAIL/' | command /usr/bin/grep FAIL",
  ])("%s no-match has a neutral check and no failed action badge", (command) => {
    const { promptResult, step } = run(bash("b1", command, { exit: 1, output: "" }));
    expect(promptResult).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(step).toMatchObject({
      phase: "check",
      title: "Run pnpm test -> no result",
      check: { exitCode: null, passed: null },
      actions: [{ tool: "Bash", summary: command, ok: true }],
    });
  });

  test.each([
    { kind: "failure signal", command: "pnpm test | grep FAIL", exit: 1, output: "2 failed", status: "failing", verdict: { exitCode: 1, passed: false } },
    { kind: "filter error", command: "pnpm test | grep FAIL", exit: 2, output: "grep: invalid pattern", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "exit-1 filter diagnostic", command: "pnpm test | awk '/FAIL/'", exit: 1, output: "awk: syntax error", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "quiet awk error", command: "pnpm test | grep FAIL | awk 'BEGIN { exit 1 }'", exit: 1, output: "", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "quiet sed error", command: "pnpm test | sed -n 'q1'", exit: 1, output: "", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "signal exit", command: "pnpm test | grep FAIL", exit: 137, output: "", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "non-filter failure", command: "pnpm test", exit: 1, output: "", status: "failing", verdict: { exitCode: 1, passed: false } },
    { kind: "negated pipeline", command: "! pnpm test | grep FAIL", exit: 1, output: "", status: "unchecked", verdict: { exitCode: null, passed: null } },
    { kind: "skipped pipeline", command: "false && pnpm test | grep FAIL", exit: 1, output: "", status: "unchecked", verdict: { exitCode: null, passed: null } },
  ])("a $kind retains its failed action badge", ({ command, exit, output, status, verdict }) => {
    const { promptResult, step } = run(bash("b1", command, { exit, output }));
    expect(promptResult?.status).toBe(status);
    expect(step).toMatchObject({ check: verdict, actions: [{ tool: "Bash", ok: false }] });
  });

  test("a refused filtered command still did not run", () => {
    const command = "pnpm test | grep FAIL";
    const { promptResult, step } = run([
      toolUse("b1", "Bash", { command }),
      toolResult("b1", "<tool_use_error>Blocked</tool_use_error>", { isError: true }),
    ]);
    expect(promptResult).toMatchObject({ status: "unchecked", reason: "no checks ran" });
    expect(step).toMatchObject({
      title: "Run pnpm test -> did not run",
      check: { exitCode: null, passed: null },
      actions: [{ tool: "Bash", summary: command, ok: false }],
    });
  });
});

describe("status-chain-2 (S-53) phase 2: later operator masks discarded output", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);

  test.each([
    "pnpm test >/dev/null 2>&1 && echo ok || true",
    "pnpm test >/dev/null 2>&1 && echo ok; true",
    "pnpm test >/dev/null 2>&1 && echo ok\ntrue",
  ])("%j is hidden", (cmd) => {
    expect(run(cmd, { output: "" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("a later pipe does not mask, and && echo ok without a later mask stays observed", () => {
    expect(run("pnpm test >/dev/null 2>&1 && echo ok | cat", { output: "" }).status).toBe("checked");
    expect(run("pnpm test >/dev/null 2>&1 && echo ok", { output: "" }).status).toBe("checked");
  });
});

describe("status-chain-2 (S-53) phase 3: a check that may not have run", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);

  test("true || pnpm test exit 0 is not a pass", () => {
    expect(run("true || pnpm test")).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("true || pnpm test exit 0 with a failure line is not scanned", () => {
    expect(run("true || pnpm test", { output: "2 failed" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("foo || pnpm test with a non-zero exit stays failing (T ran)", () => {
    expect(run("foo || pnpm test", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });

  test("pnpm test || pnpm lint is unchanged", () => {
    expect(run("pnpm test || pnpm lint")).toMatchObject({ status: "checked" });
    expect(run("pnpm test || pnpm lint", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });

  test("npm ci || npm install && npm test is unchanged", () => {
    expect(run("npm ci || npm install && npm test")).toMatchObject({ status: "checked" });
  });

  test.each(["false && pnpm test", "exit 1 && pnpm test"])("%j exit 1 is not a failure", (cmd) => {
    expect(run(cmd, { exit: 1, output: "" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test.each(["exit 0 && pnpm test", "return 0 && pnpm test"])("%j does not count", (cmd) => {
    expect(run(cmd)).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("true || false && pnpm test exit 1 stays failing (T ran)", () => {
    expect(run("true || false && pnpm test", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });

  test("go vet && go test | grep FAIL owns a non-zero exit", () => {
    expect(run("go vet && go test | grep FAIL", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });

  test("cd x && pnpm test | grep FAIL stays filtered", () => {
    expect(run("cd x && pnpm test | grep FAIL", { exit: 1, output: "" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });
});

describe("conditional check reasons (S-58)", () => {
  const alternate = "pnpm test || pnpm lint";
  const run = (command: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", command, outcome)]);

  test.each([
    alternate,
    "pnpm test | tail -5 || printf x | pnpm lint",
    "pnpm test || echo retry || pnpm lint",
    "(pnpm test) || (pnpm lint)",
  ])("%s describes the successful shell result", (command) => {
    expect(run(command)).toMatchObject({
      status: "checked",
      reason: "Check command returned successfully after last edit (exit code not verified)",
    });
  });

  test("a non-zero shell exit carries no conjunctive attribution", () => {
    expect(run(alternate, { exit: 2, output: "" })).toMatchObject({
      status: "failing",
      reason: "Check command failed (exit 2)",
    });
  });

  test("a failure retains the available output evidence", () => {
    expect(run(alternate, { exit: 1, output: "2 failed" })).toMatchObject({
      status: "failing",
      reason: "Check command failed: 2 failed",
    });
    expect(run(alternate, { output: "2 failed" })).toMatchObject({
      status: "failing",
      reason: "Check command output indicates failures (exit code masked)",
    });
  });

  test("a failure of another family retains its reason without naming both later alternatives", () => {
    expect(one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm build", { exit: 1 }), ...bash("b2", alternate)])).toMatchObject({
      status: "failing",
      reason: "pnpm build failed (exit 1) (not cleared by the later check command's successful exit)",
    });
  });

  test.each([
    ["pnpm test && pnpm lint", "pnpm test + pnpm lint passed after last edit"],
    ["pnpm test || echo 'pnpm lint'", "pnpm test passed after last edit (exit code not verified)"],
    ["pnpm test || echo ok; pnpm lint", "pnpm test + pnpm lint passed after last edit (exit code not verified)"],
    ["pnpm test && (echo ok || echo fallback) && pnpm lint", "pnpm test + pnpm lint passed after last edit (exit code not verified)"],
  ])("%s keeps its existing reason", (command, reason) => {
    expect(run(command)).toMatchObject({ status: "checked", reason });
  });

  test("Steps still show the recorded command", () => {
    const analyzer = createAnalyzer({ detail: true });
    for (const line of [prompt("q"), ...edit("e1"), ...bash("b1", alternate)]) analyzer.push(line);
    analyzer.finish();
    expect(analyzer.details()[0]!.steps.find((s) => s.check !== undefined)).toMatchObject({
      check: { command: alternate, exitCode: 0, passed: true },
      actions: [{ tool: "Bash", summary: alternate }],
    });
  });
});

describe("status-chain-2 (S-53) phase 4: negation", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);
  const cmds = ["! pnpm test", "time ! pnpm test", "! time pnpm test", "! FOO=1 pnpm test", "! echo x | pnpm test"];

  test.each(cmds)("%j exit 0 clean is not a pass", (cmd) => {
    expect(run(cmd)).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test.each(cmds)("%j exit 1 clean is not a failure", (cmd) => {
    expect(run(cmd, { exit: 1, output: "" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test.each(cmds)("%j exit 0 with a failure line is failing", (cmd) => {
    expect(run(cmd, { output: "2 failed" })).toMatchObject({ status: "failing" });
  });
});

describe("status-chain-2 (S-53) phase 5: pipe sinks head, true, :", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);

  test.each(["pnpm test | head -n 20", "pnpm test | true", "pnpm test | :"])("%j is hidden", (cmd) => {
    expect(run(cmd, { output: "" })).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("pnpm test | head -n 20 with a failure line is failing", () => {
    expect(run("pnpm test | head -n 20", { output: "2 failed" })).toMatchObject({ status: "failing" });
  });

  test("set -o pipefail leaves a head pipe observed", () => {
    expect(run("set -o pipefail; pnpm test | head -n 20", { output: "12 passed" })).toMatchObject({
      status: "checked",
    });
  });

  test("a tail pipe stays observed", () => {
    expect(run("pnpm test | tail -5", { output: "12 passed" })).toMatchObject({
      status: "checked",
      reason: expect.stringContaining("(exit code not verified)"),
    });
  });
});

describe("status-chain-2 (S-53) review round 1", () => {
  const run = (cmd: string, outcome: { exit?: number; output?: string } = {}) =>
    one([prompt("q"), ...edit("e1"), ...bash("b1", cmd, outcome)]);

  test("true || echo x | pnpm test exit 0 clean is not a pass", () => {
    expect(run("true || echo x | pnpm test")).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("false && echo x | pnpm test exit 1 is not a failure", () => {
    expect(run("false && echo x | pnpm test", { exit: 1, output: "" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("! pnpm lint || pnpm test exit 0 clean is not a pass", () => {
    expect(run("! pnpm lint || pnpm test")).toMatchObject({ status: "unchecked", reason: "no checks ran" });
  });

  test("./precheck.sh || pnpm test exit 0 with a diagnostic is not scanned", () => {
    expect(run("./precheck.sh || pnpm test", { output: "error TS2304" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("cat err.log; false && pnpm test exit 1 with a failure line is not failing", () => {
    expect(run("cat err.log; false && pnpm test", { exit: 1, output: "2 failed" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("go vet; go test | grep FAIL exit 1 empty is filtered", () => {
    expect(run("go vet; go test | grep FAIL", { exit: 1, output: "" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("go vet then newline then go test | grep FAIL exit 1 empty is filtered", () => {
    expect(run("go vet\ngo test | grep FAIL", { exit: 1, output: "" })).toMatchObject({
      status: "unchecked",
      reason: "no checks ran",
    });
  });

  test("go vet && go test | grep FAIL still owns a non-zero exit", () => {
    expect(run("go vet && go test | grep FAIL", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });

  test("! false && pnpm test exit 0 is checked", () => {
    expect(run("! false && pnpm test")).toMatchObject({ status: "checked" });
  });

  test("! false && pnpm test exit 1 is failing", () => {
    expect(run("! false && pnpm test", { exit: 1, output: "" })).toMatchObject({ status: "failing" });
  });
});

describe("status-launch-edge (S-54) phase 1: coverage at launch", () => {
  const emptyDiff = { bashEditDiff: { files: [] } };
  const parallelUse = (
    ...blocks: Array<{ id: string; name: string; input: Record<string, unknown> }>
  ): string =>
    JSON.stringify({
      type: "assistant",
      uuid: `parallel-${blocks.map((b) => b.id).join("-")}`,
      sessionId: "00000000-0000-4000-8000-000000000001",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/home/user/project",
      gitBranch: "main",
      message: {
        role: "assistant",
        content: blocks.map((b) => ({ type: "tool_use", id: b.id, name: b.name, input: b.input })),
      },
    });
  const editBlock = (id: string) => ({ id, name: "Edit", input: { file_path: F, old_string: "a", new_string: "b" } });
  const checkBlock = (id: string, command = "pnpm test") => ({ id, name: "Bash", input: { command } });

  test("foreground: edit while a passing check runs is unchecked", () => {
    const lines = [
      prompt("q"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      ...edit("e1"),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("foreground: edit while a failing check runs is unchecked (Q-C)", () => {
    const lines = [
      prompt("q"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      ...edit("e1"),
      toolResult("b1", "Exit code 1\nfail", { isError: true }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("parallel blocks: edit result before check result with edit launched first is checked", () => {
    const lines = [
      prompt("q"),
      parallelUse(editBlock("e1"), checkBlock("b1")),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]) }),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    expect(one(lines)).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test("parallel blocks: edit result after check result is unchecked", () => {
    const lines = [
      prompt("q"),
      parallelUse(editBlock("e1"), checkBlock("b1")),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]) }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("parallel blocks: check launched before edit launch is unchecked", () => {
    const lines = [
      prompt("q"),
      parallelUse(checkBlock("b1"), editBlock("e1")),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]) }),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    expect(one(lines)).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("same-command: sed then check stays checked", () => {
    expect(one([prompt("q"), ...bash("b1", "sed -i s/a/b/ x.js && pnpm test")])).toMatchObject({ status: "checked" });
  });

  test("same-command: check then sed stays unchecked", () => {
    expect(one([prompt("q"), ...bash("b1", "pnpm test && sed -i s/a/b/ x.js")])).toMatchObject({
      status: "unchecked",
      reason: "1 edit after last check (shell edits may be incomplete)",
    });
  });

  test("same-command: unordered edit stays same-command reason", () => {
    const p = one([
      prompt("q"),
      ...edit("e1"),
      toolUse("b1", "Bash", { command: "make fmt && pnpm test" }),
      toolResult("b1", "", {
        toolUseResult: {
          bashEditDiff: {
            files: [{ filePath: "/home/user/project/src/merged.js", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-a", "+b", "+c"] }] }],
          },
        },
      }),
    ]);
    expect(p.reason).toBe("edit in the same command as the last check");
    expect(p.status).toBe("unchecked");
  });

  test("subagent check straddling a parent edit is unchecked", () => {
    const lines = [
      prompt("q", { timestamp: at(0) }),
      toolUse("ag", "Agent", { description: "Run the test suite", prompt: "p" }, at(3)),
      toolUse("e1", "Edit", { file_path: F, old_string: "a", new_string: "b" }, at(15)),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]), ts: at(16) }),
      toolResult("ag", "done", { ts: at(50) }),
    ];
    let n = 0;
    const side = (type: string, ts: string, message: unknown, extra: Record<string, unknown> = {}): string => {
      n++;
      return JSON.stringify({ type, uuid: `A-${n}`, isSidechain: true, agentId: "A", sessionId: "s", cwd: "/home/user/project", timestamp: ts, message, ...extra });
    };
    const tr = parseSubagent(
      [
        side("user", at(3.5), { role: "user", content: "the delegated task" }),
        side("assistant", at(10), { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "pnpm test" } }] }),
        side("user", at(20), { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }] }, { toolUseResult: { stdout: "ok" } }),
      ],
      { agentId: "A", description: "Run the test suite" },
    );
    const p = analyzeSession(lines, { subagents: new Map([["ag", tr]]) }).prompts[0]!;
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check" });
  });

  test("concurrent: after-check sed is not covered by a check launched while it ran", () => {
    const lines = [
      prompt("q"),
      toolUse("a1", "Bash", { command: "pnpm test && sed -i 's/a/b/' a.ts" }),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
      toolResult("a1", "", { toolUseResult: emptyDiff }),
    ];
    expect(one(lines)).toMatchObject({
      status: "unchecked",
      reason: "1 edit after last check (shell edits may be incomplete)",
    });
  });

  test("Q-A: later-finishing fail of the same family decides (ordering as on main)", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("a1", "Bash", { command: "pnpm test" }),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
      toolResult("a1", "Exit code 1\nfail", { isError: true }),
    ];
    expect(one(lines)).toMatchObject({ status: "failing", reason: "pnpm test failed: fail" });
  });

  test("subagent edit during a parent check is unchecked", () => {
    const lines = [
      prompt("q", { timestamp: at(0) }),
      toolUse("e0", "Edit", { file_path: F, old_string: "a", new_string: "b" }, at(1)),
      toolResult("e0", "File updated.", { toolUseResult: patchResult(["b"], ["a"]), ts: at(2) }),
      toolUse("ag", "Agent", { description: "Write b", prompt: "p" }, at(3)),
      toolUse("b1", "Bash", { command: "pnpm test" }, at(10)),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" }, ts: at(20) }),
      toolResult("ag", "done", { ts: at(50) }),
    ];
    let n = 0;
    const side = (type: string, ts: string, message: unknown, extra: Record<string, unknown> = {}): string => {
      n++;
      return JSON.stringify({ type, uuid: `A-${n}`, isSidechain: true, agentId: "A", sessionId: "s", cwd: "/home/user/project", timestamp: ts, message, ...extra });
    };
    const tr = parseSubagent(
      [
        side("user", at(3.5), { role: "user", content: "the delegated task" }),
        side("assistant", at(15), {
          role: "assistant",
          content: [{ type: "tool_use", id: "s1", name: "Edit", input: { file_path: "/home/user/project/src/b.js", old_string: "a", new_string: "b" } }],
        }),
        side(
          "user",
          at(16),
          { role: "user", content: [{ type: "tool_result", tool_use_id: "s1", content: "File updated." }] },
          { toolUseResult: { type: "update", structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] } },
        ),
      ],
      { agentId: "A", description: "Write b" },
    );
    const p = analyzeSession(lines, { subagents: new Map([["ag", tr]]) }).prompts[0]!;
    expect(p).toMatchObject({ status: "unchecked", reason: "1 edit after last check (by subagent Write b)" });
  });

  test("same file: later-launched earlier-finishing edit is not covered by a scoped check launched between them", () => {
    const CORE = "/home/user/project/packages/core/src/b.ts";
    const lines = [
      prompt("q"),
      toolUse("e1", "Edit", { file_path: CORE, old_string: "a", new_string: "b" }),
      toolUse("c1", "Bash", { command: "cd packages/core && pnpm test" }),
      toolUse("e2", "Edit", { file_path: CORE, old_string: "b", new_string: "c" }),
      toolResult("e2", "File updated.", { toolUseResult: patchResult(["c"], ["b"]) }),
      toolResult("e1", "File updated.", { toolUseResult: patchResult(["b"], ["a"]) }),
      toolResult("c1", "ok", { toolUseResult: { stdout: "ok" } }),
      ...bash("c2", "cd packages/web && pnpm test"),
    ];
    const p = one(lines);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("scoped to packages/web");
    expect(p.hints.some((h) => h.rule === "check-scope" && h.path === CORE)).toBe(true);
  });

  test("unchecked-edit hint for check launch then edit launch then edit result then check result", () => {
    const lines = [
      prompt("q"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      ...edit("e1"),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    const p = one(lines);
    expect(p.status).toBe("unchecked");
    expect(p.hints.map((h) => h.rule)).toContain("unchecked-edit");
  });

  test("concurrent: after-check sed finishing before a later check is not covered", () => {
    const lines = [
      prompt("q"),
      toolUse("a1", "Bash", { command: "pnpm test && sed -i 's/a/b/' a.ts" }),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      toolResult("a1", "", { toolUseResult: emptyDiff }),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    expect(one(lines)).toMatchObject({
      status: "unchecked",
      reason: "1 edit after last check (shell edits may be incomplete)",
    });
  });

  test("hiddenFailure: a failing check launched before the last edit does not stay failing", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("t1", "Bash", { command: "pnpm test" }),
      ...edit("e2"),
      toolResult("t1", "Exit code 1\n1 failed", { isError: true }),
      ...bash("l1", "pnpm lint"),
    ];
    expect(one(lines)).toMatchObject({ status: "checked", reason: "pnpm lint passed after last edit" });
  });

  test("supersedes: a full-project fail launched before the last edit is not an earlier full run", () => {
    const WEB = "/home/user/project/packages/web/src/a.ts";
    const lines = [
      prompt("q"),
      ...edit("e1", WEB),
      toolUse("t1", "Bash", { command: "pnpm test" }),
      ...edit("e2", WEB),
      toolResult("t1", "Exit code 1\n1 failed", { isError: true }),
      ...bash("t2", "cd packages/web && pnpm test"),
    ];
    const p = one(lines);
    expect(p.status).toBe("checked");
    expect(p.reason).not.toContain("earlier full run failed");
  });

  test("docsAfter: a documentation edit launched while a check ran is after it", () => {
    const lines = [
      prompt("q"),
      ...edit("e1"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      ...edit("e2", "/home/user/project/README.md"),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok" } }),
    ];
    expect(one(lines)).toMatchObject({
      status: "checked",
      reason: "pnpm test passed after last code edit; 1 documentation edit after it",
    });
  });
});

describe("status-tree-2 (H2): a whole-project check covers only the session tree", () => {
  const P = "/home/user/project";
  const SRC = `${P}/src/a.ts`;
  const SIBLING = "/home/user/other-repo/src/a.ts";
  const OUTSIDE = "/Users/u/other/f.ts";
  const CORE = `${P}/packages/core/src/b.ts`;
  const WEB_DIR = `${P}/packages/web`;

  const withCwd = (lines: string[], cwd: string): string[] =>
    lines.map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      o.cwd = cwd;
      return JSON.stringify(o);
    });
  const dropCwd = (lines: string[]): string[] =>
    lines.map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      delete o.cwd;
      return JSON.stringify(o);
    });
  const bashFrom = (id: string, cwd: string, command: string): string[] => withCwd(bash(id, command), cwd);
  const scoped = (p: ReturnType<typeof one>) => p.hints.filter((h) => h.rule === "check-scope");

  test("a sibling-worktree edit plus a whole check stays checked with an outside-tree hint", () => {
    const p = one([prompt("q"), ...edit("e1", SIBLING), ...bash("b1", "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason.endsWith("(outside the session tree)")).toBe(true);
    expect(p.reason).not.toContain("scoped to");
    expect(scoped(p)).toEqual([
      expect.objectContaining({
        path: SIBLING,
        severity: "warn",
        reason: "outside the session tree of the passing check",
      }),
    ]);
  });

  test("an outside absolute path is a tree gap", () => {
    const p = one([prompt("q"), ...edit("e1", OUTSIDE), ...bash("b1", "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason.endsWith("(outside the session tree)")).toBe(true);
    expect(scoped(p).map((h) => h.path)).toEqual([OUTSIDE]);
  });

  test("a ~-style path is never a tree gap: the home directory is unknown (F7)", () => {
    const p = one([prompt("q"), ...edit("e1", "~/src/a.ts"), ...bash("b1", "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason).toBe("pnpm test passed after last edit");
    expect(scoped(p)).toEqual([]);
  });

  test("mixed in-tree and outside edits: only the outside file is hinted", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...edit("e2", SIBLING), ...bash("b1", "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(p.reason.endsWith("(outside the session tree)")).toBe(true);
    expect(scoped(p).map((h) => h.path)).toEqual([SIBLING]);
  });

  test("a whole check run from a sibling dir covers none of the session files", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bashFrom("b1", "/home/user/other-repo", "pnpm test")]);
    expect(p.status).toBe("checked");
    expect(scoped(p).map((h) => h.path)).toEqual([SRC]);
    expect(p.reason).toContain("scoped to");
  });

  test("a whole command (pnpm -r test) run from a sibling directory covers none of the session's edits", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bashFrom("b1", "/home/user/other-repo", "pnpm -r test")]);
    expect(p.status).toBe("checked");
    expect(scoped(p).map((h) => h.path)).toEqual([SRC]);
    expect(p.reason).toContain("scoped to");
    expect(scoped(p)[0]?.reason).toMatch(/outside/);
  });

  test("cd ../x && pnpm -r test is rooted at ../x", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "cd ../x && pnpm -r test")]);
    expect(p.status).toBe("checked");
    expect(scoped(p).map((h) => h.path)).toEqual([SRC]);
  });

  test("session started in packages/web: a core edit is covered when repoRoot is the git toplevel", () => {
    const p = one(withCwd([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm -r test")], WEB_DIR), { repoRoot: P });
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([]);
    expect(p.reason).toBe("pnpm -r test passed after last edit");
  });

  test("session started in packages/web: a core edit is a tree gap without repoRoot", () => {
    const p = one(withCwd([prompt("q"), ...edit("e1", CORE), ...bash("b1", "pnpm -r test")], WEB_DIR));
    expect(p.status).toBe("checked");
    expect(p.reason.endsWith("(outside the session tree)")).toBe(true);
    expect(scoped(p).map((h) => h.path)).toEqual([CORE]);
  });

  test("sessionRoot === null is unchanged: an outside edit stays covered", () => {
    const p = one(dropCwd([prompt("q"), ...edit("e1", SIBLING), ...bash("b1", "pnpm -r test")]));
    expect(p.status).toBe("checked");
    expect(scoped(p)).toEqual([]);
    expect(p.reason).toBe("pnpm -r test passed after last edit");
  });

  test("in-tree edits are unchanged", () => {
    const p = one([prompt("q"), ...edit("e1", SRC), ...bash("b1", "pnpm test")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
    expect(scoped(p)).toEqual([]);
  });
});

describe("S-43 review round 1: L13 note", () => {
  const WEB = "/home/user/project/packages/web/src/a.ts";

  test("a masked full run does not clear the earlier full failure (F2)", () => {
    const p = one([
      prompt("q"),
      ...edit("e1", WEB),
      ...bash("b1", "pnpm test", { exit: 1, output: "1 failed" }),
      ...bash("b2", "pnpm test | tail -3", { output: "1 failed" }),
      ...edit("e2", WEB),
      ...bash("b3", "cd packages/web && pnpm test"),
    ]);
    expect(p.status).toBe("checked");
    expect(p.reason).toContain("earlier full run failed");
  });

  test("in-flight overlap: a full run launched before an edit and finished after the next is not an earlier failure (F2)", () => {
    const p = one([
      prompt("q"),
      ...edit("e1", WEB),
      toolUse("t1", "Bash", { command: "pnpm test" }),
      ...edit("e2", WEB),
      ...edit("e3", WEB),
      toolResult("t1", "Exit code 1\n1 failed", { isError: true }),
      ...bash("t2", "cd packages/web && pnpm test"),
    ]);
    expect(p.status).toBe("checked");
    expect(p.reason).not.toContain("earlier full run failed");
  });
});

describe("unknown writers (S-44)", () => {
  const SUFFIX = "(mcp edits may be incomplete)";
  const mcp = (id: string, name = "mcp__fs__write_file", input: Record<string, unknown> = { path: "/x/a.txt", content: "hi" }, isError = false): string[] => [
    toolUse(id, name, input),
    toolResult(id, isError ? "failed" : "ok", isError ? { isError: true } : {}),
  ];

  test("check passes, then an MCP write, no later check => unchecked with the suffix", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...mcp("m1")]);
    expect(p.status).toBe("unchecked");
    expect(p.reason).toBe(`1 edit after last check ${SUFFIX}`);
    expect(p.files.map((f) => f.path)).toEqual([F]);
  });

  test("an MCP write, then a passing check => checked, no suffix", () => {
    const p = one([prompt("q"), ...edit("e1"), ...mcp("m1"), ...bash("b1", "pnpm test")]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test("an errored MCP write does nothing", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), ...mcp("m1", undefined, undefined, true)]);
    expect(p).toMatchObject({ status: "checked" });
  });

  test("read-only and non-file MCP calls do nothing", () => {
    const p = one([
      prompt("q"),
      ...edit("e1"),
      ...bash("b1", "pnpm test"),
      ...mcp("m1", "mcp__fs__read_file", { path: "/x/a.txt" }),
      ...mcp("m2", "mcp__github__create_issue", { title: "t", body: "b" }),
      ...mcp("m3", "mcp__fs__search", { path: "/x", query: "q" }),
    ]);
    expect(p).toMatchObject({ status: "checked", reason: "pnpm test passed after last edit" });
  });

  test("only an MCP write and no check => unchecked, not no-changes", () => {
    const p = one([prompt("q"), ...mcp("m1")]);
    expect(p).toMatchObject({ status: "unchecked", reason: `no checks ran ${SUFFIX}` });
    expect(p.files).toEqual([]);
  });

  test("a shape-only writer (unknown name, path + content) counts", () => {
    const p = one([prompt("q"), ...mcp("m1", "mcp__x__frobnicate", { file: "/x/a.txt", content: "hi" })]);
    expect(p.status).toBe("unchecked");
  });

  test("a check launched before the MCP write finished does not cover it (S-54)", () => {
    const p = one([
      prompt("q"),
      toolUse("b1", "Bash", { command: "pnpm test" }),
      toolUse("m1", "mcp__fs__write_file", { path: "/x/a.txt", content: "hi" }),
      toolResult("m1", "ok"),
      toolResult("b1", "ok", { toolUseResult: { stdout: "ok", stderr: "", interrupted: false } }),
    ]);
    expect(p.status).toBe("unchecked");
    expect(p.reason).toContain(SUFFIX);
  });

  test("a documentation edit plus an MCP write is not documentation only", () => {
    const p = one([prompt("q"), ...edit("e1", "/home/user/project/README.md"), ...mcp("m1")]);
    expect(p.status).toBe("unchecked");
    expect(p.reason).toBe(`no checks ran ${SUFFIX}`);
  });

  const SHAPE_ONLY = "mcp__x__frobnicate";
  const shapeInput = { path: "/x/a.txt", content: "hi" };

  // Changed on this branch (S-44 review round 1, A5): shape-only tool so the parser's writeShape is what is tested.
  test("an MCP write in a subagent before the main-thread check is covered by it", () => {
    const a = createAnalyzer();
    for (const l of [prompt("go"), toolUse("ag", "Agent", { description: "d" }), toolResult("ag", "done")]) a.push(l);
    a.addSubagent("ag", [prompt("task"), ...mcp("sm1", SHAPE_ONLY, shapeInput)], { agentId: "a1", description: "d" });
    for (const l of bash("b1", "pnpm test")) a.push(l);
    const p = a.finish().prompts[0]!;
    expect(p.status).toBe("checked");
    expect(p.reason).not.toContain(SUFFIX);
  });

  test("an MCP write in a subagent after the main-thread check is not covered", () => {
    const a = createAnalyzer();
    for (const l of [prompt("go"), ...bash("b1", "pnpm test"), toolUse("ag", "Agent", { description: "d" }), toolResult("ag", "done")]) a.push(l);
    a.addSubagent("ag", [prompt("task"), ...mcp("sm1", SHAPE_ONLY, shapeInput)], { agentId: "a1", description: "d" });
    const p = a.finish().prompts[0]!;
    expect(p.status).toBe("unchecked");
    expect(p.reason).toContain(SUFFIX);
    expect(p.reason).toContain("by subagent d");
  });

  test("an Edit without file_path is not an unknown writer", () => {
    const p = one([prompt("q"), ...edit("e1"), ...bash("b1", "pnpm test"), toolUse("e2", "Edit", { old_string: "a", new_string: "b" }), toolResult("e2", "ok")]);
    expect(p.reason).not.toContain(SUFFIX);
  });

  describe("trees (S-44 review round 1, O1)", () => {
    const P = "/home/user/project";
    const WT = `${P}/.claude/worktrees/wt-9`;
    const inWt = (lines: string[]): string[] =>
      lines.map((l) => {
        const o = JSON.parse(l) as Record<string, unknown>;
        o.cwd = WT;
        return JSON.stringify(o);
      });

    test("a check in an agent worktree does not cover an MCP write of the main tree", () => {
      const a = createAnalyzer();
      for (const l of [prompt("go"), ...mcp("m1"), toolUse("ag", "Agent", { description: "d", isolation: "worktree" }), toolResult("ag", "done")]) a.push(l);
      a.addSubagent("ag", inWt([prompt("task"), ...bash("sb", "pnpm test")]), { agentId: "a1", description: "d" });
      const p = a.finish().prompts[0]!;
      expect(p.status).toBe("unchecked");
      expect(p.reason).not.toContain("worktrees");
    });

    test("a check run outside the tree gets the same verdict for an MCP write as for a code edit", () => {
      const cmd = "cd /tmp/other && pnpm test";
      const code = one([prompt("q"), ...edit("e1", `${P}/src/a.ts`), ...bash("b1", cmd)]);
      resetIds();
      const viaMcp = one([prompt("q"), ...mcp("m1"), ...bash("b1", cmd)]);
      expect(viaMcp.status).toBe(code.status);
      expect(viaMcp.reason).toBe(code.reason);
    });
  });
});
