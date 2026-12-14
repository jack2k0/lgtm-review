import js from "@eslint/js";
import tseslint from "typescript-eslint";
import { builtinModules } from "node:module";
import { readFileSync } from "node:fs";
import { URL } from "node:url";

const corePkg = JSON.parse(
  readFileSync(new URL("./packages/core/package.json", import.meta.url), "utf8")
);
const coreNodeSubpaths = Object.keys(corePkg.exports || {})
  .filter((k) => k !== ".")
  .map((k) => `${corePkg.name}/${k.replace(/^\.\/?/, "")}`);

const bannedNodeBuiltins = Array.from(
  new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`), "node:test", "test"])
);

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/fixtures/**",
      "**/__golden__/**",
      "**/coverage/**",
      "**/*.d.ts",
      "node_modules/**",
      ".turbo/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // A disable comment that no longer suppresses anything hides that its reason is gone.
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
  },
  {
    files: ["scripts/**/*.{js,mjs}"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        URL: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
  {
    files: ["packages/*/src/**/*.{ts,tsx,js,jsx}", "scripts/**/*.{ts,js,mjs}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-expressions": "error",
      "@typescript-eslint/no-unused-vars": "error",
      "no-control-regex": "error",
      "no-empty": "error",
      "no-regex-spaces": "error",
      "no-useless-assignment": "error",
      "no-useless-escape": "error",
      "prefer-const": "error",
    },
  },
  {
    files: [
      "packages/core/src/**",
      "packages/web/src/**",
    ],
    ignores: [
      "packages/core/src/node/**",
      "packages/core/src/testing/**",
      "**/*.test.{ts,tsx,mjs}",
      "**/*.perf.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...bannedNodeBuiltins.map((name) => ({
              name,
              message: `Node builtin '${name}' is forbidden in packages/core (outside src/node/ and src/testing/) and packages/web per AGENTS.md.`,
            })),
            ...coreNodeSubpaths.map((name) => ({
              name,
              message: `Node subpath '${name}' is forbidden in packages/core (outside src/node/ and src/testing/) and packages/web per AGENTS.md.`,
            })),
          ],
          patterns: [
            {
              group: ["./node/*", "../node/*", "**/core/src/node/*"],
              message: "Node-specific code in core/src/node is forbidden in packages/core (outside src/node/ and src/testing/) and packages/web per AGENTS.md.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: `ImportExpression[source.value=/^(${bannedNodeBuiltins.map((m) => m.replace("/", ".")).join("|")})$/]`,
          message: "Dynamic import of Node builtins is forbidden in packages/core (outside src/node/ and src/testing/) and packages/web per AGENTS.md.",
        },
        {
          selector: "MemberExpression[object.name='process']:matches([computed=false][property.name='getBuiltinModule'], [computed=true][property.value='getBuiltinModule'])",
          message: "process.getBuiltinModule is forbidden in browser-safe sources per AGENTS.md.",
        },
      ],
    },
  },
  {
    files: [
      "packages/cli/src/**",
      "packages/core/src/node/**",
      "packages/core/src/testing/**",
      "scripts/**",
    ],
    ignores: [
      "**/*.test.{ts,tsx,mjs}",
      "**/*.perf.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:child_process",
              importNames: ["exec", "execSync"],
              message: "Git and commands must only use execFile or spawn with fixed arguments per AGENTS.md.",
            },
            {
              name: "child_process",
              importNames: ["exec", "execSync"],
              message: "Git and commands must only use execFile or spawn with fixed arguments per AGENTS.md.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "Property[key.name='shell'][computed=false][value.value=true], Property[key.value='shell'][value.value=true]",
          message: "Use execFile or spawn with fixed arguments and no shell per AGENTS.md.",
        },
        {
          selector: "ImportDeclaration[source.value=/^(node:)?child_process$/] > ImportNamespaceSpecifier",
          message: "Use named imports from child_process because namespace imports defeat the named import rule.",
        },
      ],
    },
  },
);
