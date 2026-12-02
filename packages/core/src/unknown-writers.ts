// Detection of edits made through tools the analyzer does not know (MCP servers, unknown tools). Pure: no `node:` imports.

/** Tools with their own handling (or none needed): never judged by name or shape. */
const BUILTIN_TOOLS = new Set([
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Bash",
  "BashOutput",
  "KillShell",
  "KillBash",
  "Grep",
  "Glob",
  "LS",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "Agent",
  "Task",
  "SendMessage",
  "ExitPlanMode",
  "EnterPlanMode",
  "AskUserQuestion",
  "Skill",
  "ToolSearch",
  "TodoRead",
  "LSP",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "EnterWorktree",
  "ExitWorktree",
  "CronCreate",
  "CronDelete",
  "CronList",
  "Monitor",
]);

export function isBuiltinTool(name: string): boolean {
  return BUILTIN_TOOLS.has(name) || name.startsWith("Task");
}

const STRONG = new Set(["write", "edit", "replace", "insert", "patch", "append", "overwrite", "rename", "move", "apply", "reformat"]);
const WEAK = new Set(["create", "delete", "remove", "update", "add", "save", "put", "push"]);
const FILE_NOUNS = new Set(["file", "files", "dir", "directory", "folder", "notebook", "symbol"]);
/** Nouns that name a place in a file; they count only next to a STRONG verb (`insert_line`, not `add_line_item`). */
const LINE_NOUNS = new Set(["line", "lines"]);
/** Words that may follow a STRONG word without naming another object (`replace_symbol_body`, `apply_patch`). */
const NEUTRAL = new Set(["body", "regex", "refactoring", "content", "contents", "text", "string", "to", "in", "at", "after", "before", "by", "with", "on", "the", "a"]);
const READ_FIRST = new Set(["get", "list", "read", "search", "find", "view", "show", "fetch", "describe", "query", "grep"]);

/** The tool part of `mcp__<server>__<tool>` (the server name never counts); the whole name for other tools. */
function toolPart(name: string): string {
  if (!name.startsWith("mcp__")) return name;
  const parts = name.split("__");
  return parts.length >= 3 ? parts.slice(2).join("__") : "";
}

function words(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase());
}

function nameRule(name: string): boolean {
  const w = words(toolPart(name));
  if (w.length === 0 || READ_FIRST.has(w[0]!)) return false;
  const hasFileNoun = w.some((x) => FILE_NOUNS.has(x));
  if (w.some((x) => WEAK.has(x)) && hasFileNoun) return true;
  const strong = w.some((x) => STRONG.has(x));
  if (strong && (hasFileNoun || w.some((x) => LINE_NOUNS.has(x)))) return true;
  // A STRONG word without a file noun: no other object noun may appear anywhere (`write`, `apply_patch`; not `channel_rename`).
  return strong && w.every((x) => STRONG.has(x) || NEUTRAL.has(x));
}

/**
 * True when a call of a non-built-in tool probably changes files: by the words of its name, or by the shape of its input
 * (`writeShape`: a path key and a body key, set by the parser). Fails closed.
 */
export function isUnknownWriter(name: string, input: { writeShape?: boolean }): boolean {
  if (isBuiltinTool(name)) return false;
  return input.writeShape === true || nameRule(name);
}
