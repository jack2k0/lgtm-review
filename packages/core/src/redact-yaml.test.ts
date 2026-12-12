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

test.each(["---", "...", "~~~", "~~~synthetic", "```synthetic", "-----synthetic"])(
  "indented %s can start a YAML plain scalar",
  (first) => {
    const input = ["password:", "  " + first, "  u6wN4t", "mode: safe"].join("\r\n");
    const expected = ["password:", "  [redacted:secret]", "  [redacted:secret]", "mode: safe"].join("\r\n");
    expect(redact(input)).toEqual({ text: expected, count: 2 });
    expect(redact(expected)).toEqual({ text: expected, count: 0 });
  },
);

test("only indentation ends a started scalar even on ambiguous indented rows", () => {
  const input = [
    "  password:", "      h7pQ2s", "    # comment", "", "    ---", "    ...", "    ~~~v8mR3k",
    "    ```u6wN4t", "    [malformed", "    ]", "    key: r2tM7y", "    - a2bX8z",
    "  mode: safe", "... # document boundary", "---", "  display: visible",
  ];
  const expected = input.map((row, i) => i === 1 || (i >= 4 && i <= 11) ? row.replace(/\S.*$/, "[redacted:secret]") : row).join("\r\n");
  expect(redact(input.join("\r\n"))).toEqual({ text: expected, count: 9 });
  expect(redact(expected)).toEqual({ text: expected, count: 0 });
});

test("a document marker at column zero ends a scalar without consuming the next document", () => {
  const input = "password:\n  h7pQ2s\n...\n---\n  display: visible";
  expect(redact(input)).toEqual({ text: input.replace("h7pQ2s", "[redacted:secret]"), count: 1 });
});
