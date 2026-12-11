#!/usr/bin/env node
// Run against the tested commit in a full GitHub Actions checkout.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGateBlock, run, tierOf } from "./gate.mjs";

const SHA = /^[0-9a-f]{40}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GATE_BLOCK = /^## Merge gate\n[\s\S]*?^result: (?:PASS|FAIL|NEEDS-EYES) \(exit [012]\)$/gm;

function git(args) {
  return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commit(value, field) {
  if (typeof value !== "string" || !SHA.test(value) || /^0+$/.test(value)) {
    throw new Error(`${field} must name a nonzero commit SHA`);
  }
  let resolved;
  try {
    resolved = git(["rev-parse", "--verify", `${value}^{commit}`]).trim();
  } catch {
    throw new Error(`${field} commit is missing from the checkout`);
  }
  if (resolved !== value) throw new Error(`${field} must name a commit directly`);
  return resolved;
}

function slug(value) {
  if (!SLUG.test(value)) throw new Error("invalid change plan identifier");
  return value;
}

function branchPlan(ref) {
  if (typeof ref !== "string" || ref.length === 0) throw new Error("PR head ref is missing");
  return ref.startsWith("change/") ? slug(ref.slice("change/".length)) : null;
}

function pushPlan(message, merge) {
  const subject = message.split("\n", 1)[0];
  const localMerge = merge && /^Merge branch 'change\/([^']*)'/.exec(subject);
  if (merge && subject.startsWith("Merge branch 'change/") && !localMerge) {
    throw new Error("malformed change merge subject");
  }
  const inferred = localMerge ? slug(localMerge[1]) : null;
  const references = message.split("\n").filter((line) => /^Gate-Plan\s*:/i.test(line));
  if (references.length > 1) throw new Error("more than one Gate-Plan reference");
  const explicit = references.length === 1 ? slug(references[0].slice(references[0].indexOf(":") + 1).trim()) : null;
  if (explicit && inferred && explicit !== inferred) throw new Error("Gate-Plan reference disagrees with merge subject");
  return explicit ?? inferred;
}

function planBlob(head, path) {
  const entries = git(["ls-tree", "--full-tree", "-z", head, "--", path]).split("\0").filter(Boolean);
  if (entries.length === 0) return null;
  const entry = entries[0];
  const blob = /^(100644|100755) blob ([0-9a-f]{40})\t(.*)$/.exec(entry);
  if (entries.length !== 1 || !blob || blob[3] !== path) throw new Error(`expected a regular committed plan at ${path}`);
  const body = git(["cat-file", "blob", blob[2]]);
  if (!parseGateBlock(body)) throw new Error(`committed plan has no gate block at ${path}`);
  return { path, body };
}

function resolvePlan(head, id, archives) {
  if (!id) return null;
  const active = planBlob(head, `context/changes/${id}/plan.md`);
  if (active) return active;

  if (archives) {
    const pattern = new RegExp(`^context/archive/\\d{4}-\\d{2}-\\d{2}-${id}/plan\\.md$`);
    const matches = git(["ls-tree", "--full-tree", "--name-only", "-r", "-z", head, "--", "context/archive/"])
      .split("\0").filter((path) => pattern.test(path));
    if (matches.length === 1) return planBlob(head, matches[0]);
    if (matches.length > 1) throw new Error(`more than one archived plan matches ${id}`);
  }
  throw new Error(`no committed plan matches ${id}`);
}

function gate(base, head, plan) {
  const args = ["--base", base, "--head", head];
  let workspace;
  try {
    if (plan) {
      workspace = mkdtempSync(join(tmpdir(), "lgtm-gate-ci-"));
      const path = join(workspace, "plan.md");
      writeFileSync(path, plan.body, { mode: 0o600 });
      args.push("--plan", path);
    }
    let text = "";
    const status = run(args, process.env, (output) => { text += output; });
    process.stdout.write(text);
    return { status, text };
  } finally {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  }
}

function advisory(block) {
  const result = [];
  let item;
  for (const line of block.split("\n")) {
    const start = /^- EYES ([a-z-]+): .+$/.exec(line);
    if (start) {
      item = { name: start[1], evidence: [line] };
      result.push(item);
    } else if (item && line.startsWith("    ")) {
      item.evidence.push(line);
    } else {
      item = undefined;
    }
  }
  return result;
}

function explains(message, items) {
  const notes = new Map();
  for (const line of message.split("\n")) {
    const match = /^EYES explained(?: ([a-z-]+))?:\s*(\S.*)$/.exec(line);
    if (!match) continue;
    const name = match[1] ?? "";
    if (notes.has(name)) return false;
    notes.set(name, match[2]);
  }
  if (items.length === 1 && notes.size === 1 && notes.has("")) return true;
  return notes.size === items.length && items.every(({ name }) => notes.has(name));
}

function reviewedAdvisory(base, head, parents, message, current) {
  if (parents.length !== 2) return false;
  const blocks = [...message.matchAll(GATE_BLOCK)];
  if (blocks.length !== 1) return false;
  const block = blocks[0];
  const record = block[0];
  const afterRecord = message.slice(block.index + record.length);
  const header = `base main ${base.slice(0, 10)} / head worktree ${parents[1].slice(0, 10)}`;
  if (record.split("\n")[1] !== header
      || !record.endsWith("result: NEEDS-EYES (exit 2)")
      || !/^- PASS committed: /m.test(record)
      || !/^- PASS check: check exited 0(?: .*)?$/m.test(record)
      || !/^- PASS review: /m.test(record)
      || /^- FAIL /m.test(record)
      || (record.match(/^## Merge gate$/gm) ?? []).length !== 1) return false;
  const items = advisory(current);
  if (items.length === 0 || !explains(afterRecord, items)
      || items.some(({ evidence }) => evidence.some((line) => /^    … \d+ more$/.test(line)))) return false;
  if (JSON.stringify(advisory(record)) !== JSON.stringify(items)) return false;
  const tree = (revision) => git(["rev-parse", "--verify", `${revision}^{tree}`]).trim();
  return tree(head) === tree(parents[1]);
}

function pullRequest(event, head) {
  const base = commit(event.pull_request?.base?.sha, "PR base");
  const source = commit(event.pull_request?.head?.sha, "PR head");
  const parents = git(["show", "-s", "--format=%P", head]).trim().split(" ");
  if (parents.length !== 2 || parents[0] !== base || parents[1] !== source) {
    throw new Error("tested PR merge commit does not match the event parents");
  }
  const plan = resolvePlan(head, branchPlan(event.pull_request.head.ref), false);
  return gate(base, head, plan).status;
}

function requirePushPlan(base, revision, merge) {
  const paths = git(["diff", "--name-only", "-z", "--no-renames", base, revision, "--"])
    .split("\0").filter(Boolean);
  const docs = (path) => tierOf(path) === "Low"
    && !path.split("/").includes("__golden__")
    && (path.endsWith(".md") || /^(docs|context)\//.test(path));
  if (paths.some((path) => !docs(path))) {
    const kind = merge ? "merge commit" : "direct commit";
    throw new Error(`non-documentation ${kind} ${revision.slice(0, 10)} requires a Gate-Plan reference`);
  }
}

function mainPush(event, head) {
  if (event.ref !== "refs/heads/main") throw new Error("push gate requires refs/heads/main");
  const before = commit(event.before, "push before");
  const after = commit(event.after, "push after");
  if (after !== head) throw new Error("tested commit does not match push after");
  const commits = git(["rev-list", "--first-parent", "--reverse", "--parents", `${before}..${after}`])
    .trim().split("\n").filter(Boolean).map((line) => line.split(" "));
  let previous = before;
  for (const [revision, parent] of commits) {
    if (parent !== previous) throw new Error("push before is not on the first-parent chain of push after");
    previous = revision;
  }
  if (previous !== after) throw new Error("push range does not reach push after");

  let outcome = 0;
  let base = before;
  for (const [revision, ...parents] of commits) {
    const message = git(["show", "-s", "--format=%B", revision]);
    const merge = parents.length > 1;
    const plan = resolvePlan(revision, pushPlan(message, merge), true);
    if (!plan) requirePushPlan(base, revision, merge);
    process.stdout.write(`Push range ${base.slice(0, 10)}..${revision.slice(0, 10)}${plan ? ` using ${plan.path}` : ""}\n`);
    const { status, text } = gate(base, revision, plan);
    if (status === 1) outcome = 1;
    if (status === 2) {
      if (reviewedAdvisory(base, revision, parents, message, text)) {
        process.stdout.write("Push advisory matches the recorded merge review.\n");
      } else {
        process.stdout.write("Push advisory requires matching reviewed merge evidence and an explanation.\n");
        if (outcome === 0) outcome = 2;
      }
    }
    base = revision;
  }
  if (commits.length === 0) process.stdout.write("Push range is empty.\n");
  return outcome;
}

try {
  const { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventPath, GITHUB_SHA: sha } = process.env;
  if (name !== "pull_request" && name !== "push") throw new Error("expected a pull_request or push event");
  if (!eventPath) throw new Error("GITHUB_EVENT_PATH is missing");
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const head = commit(sha, "GITHUB_SHA");
  if (git(["rev-parse", "--verify", "HEAD^{commit}"]).trim() !== head) throw new Error("checkout does not match GITHUB_SHA");
  process.exitCode = name === "pull_request" ? pullRequest(event, head) : mainPush(event, head);
} catch (error) {
  process.stderr.write(`gate-ci: ${error.message.split("\n")[0]}\n`);
  process.exitCode = 1;
}
