import { describe, expect, test } from "vitest";
import { isBuiltinTool, isUnknownWriter } from "./unknown-writers.js";

const shaped = { writeShape: true };

describe("isUnknownWriter: edits", () => {
  test.each([
    "mcp__fs__write_file",
    "mcp__fs__edit_file",
    "mcp__fs__create_directory",
    "mcp__fs__move_file",
    "mcp__serena__replace_symbol_body",
    "mcp__serena__insert_after_symbol",
    "mcp__fs__apply_patch",
    "mcp__github__create_or_update_file",
    "mcp__github__push_files",
    "mcp__fs__delete_file",
    "mcp__fs__write",
    "mcp__fs__createJSONFile",
    "mcp__fs__writeFile",
    "mcp__a__b__c__write_file",
    "write_file",
    "mcp__serena__replace_regex",
    "mcp__jetbrains__rename_refactoring",
    "mcp__jetbrains__reformat_file",
    "mcp__serena__replace_symbol_body",
    "mcp__x__apply_patch",
  ])("%s", (name) => {
    expect(isUnknownWriter(name, {})).toBe(true);
  });

  test("a tool with a path and a body is a writer whatever its name", () => {
    expect(isUnknownWriter("mcp__x__frobnicate", shaped)).toBe(true);
  });

  test("the shape rule overrides the read veto", () => {
    expect(isUnknownWriter("mcp__x__get_file_contents", shaped)).toBe(true);
  });
});

describe("isUnknownWriter: not edits", () => {
  test.each([
    "mcp__github__create_issue",
    "mcp__github__create_pull_request",
    "mcp__github__add_comment",
    "mcp__github__get_file_contents",
    "mcp__fs__list_files",
    "mcp__editor__list_tabs",
    "mcp__editor__search",
    "mcp__tracker__edit_issue",
    "mcp__tracker__move_issue",
    "mcp__tracker__append_comment",
    "mcp__git__get_patch",
    "mcp__git__list_patches",
    "mcp__git__get_edit_history",
    "mcp__x__update_ticket",
    "mcp__x__read_file",
    "mcp__x",
    "mcp__playwright__browser_mouse_move",
    "mcp__browser__browser_insert_text",
    "mcp__slack__channel_rename",
    "mcp__linear__issue_edit",
    "mcp__git__git_get_patch",
    "mcp__github__update_code_scanning_alert",
    "mcp__shop__add_line_item",
  ])("%s", (name) => {
    expect(isUnknownWriter(name, {})).toBe(false);
  });

  test("built-in tools are never consulted", () => {
    for (const n of ["TodoRead", "LSP", "ListMcpResourcesTool", "ReadMcpResourceTool", "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "Monitor"]) {
      expect(isBuiltinTool(n), n).toBe(true);
    }
    for (const n of ["TodoWrite", "Agent", "SendMessage", "Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "TaskCreate", "TaskUpdate", "Read", "Grep"]) {
      expect(isBuiltinTool(n)).toBe(true);
      expect(isUnknownWriter(n, shaped)).toBe(false);
    }
    expect(isBuiltinTool("mcp__fs__write_file")).toBe(false);
  });
});
