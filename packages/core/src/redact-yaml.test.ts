import { expect, test } from "vitest";
import { redact } from "./redact.js";

test("redacts short YAML continuations after comments and blank lines, stopping at mapping entries", () => {
  const input = [
    "  - password: # hint",
    "  # before the value",
    "",
    "      abcdef",
    "        ghijkl",
    "",
    "      mnopqr",
    "    retries: 3",
    "  - password:",
    "      file: /run/secret",
    "  - password:",
    "      [one, two]",
    "  - comment: visible",
  ].join("\r\n");
  const expected = input.replace(/abcdef|ghijkl|mnopqr/g, "[redacted:secret]");
  expect(redact(input)).toEqual({ text: expected, count: 3 });
  expect(redact(expected)).toEqual({ text: expected, count: 0 });
});

test("a plain YAML scalar stops at the key indentation", () => {
  const input = "  password:\n    abcdef\n  outside\n    keep this";
  expect(redact(input).text).toBe(input.replace("abcdef", "[redacted:secret]"));
});
