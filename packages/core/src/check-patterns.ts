/**
 * Detection of "check" commands (tests, linters, type checks, builds) in Bash command strings.
 * Pure string logic, best effort, never throws. The pattern list is a constant on purpose
 * (no config file in this slice).
 *
 * Entry point aggregating segmentation, command classification, scope resolution,
 * and masked exit code detection.
 */

import { redact, trimPartialSecret } from "./redact.js";

/**
 * Re-exported shell lexical analysis, subshell boundary tracking,
 * arithmetic command parsing and heredoc segmentation.
 */
export {
  scanParenPairEnd,
  scanBracketPairEnd,
  isArithmeticCommandStart,
  checkArithmeticOpener,
  parseHeredocStarts,
  heredocEnds,
  stripHeredocs,
  isGroupingSubshellOpen,
  splitSegments,
  type Segment,
  type HeredocStart,
} from "./check-patterns-segments.js";

/**
 * Re-exported command classification, prefix stripping, token normalization,
 * and check command pattern matching.
 */
export {
  stripPrefixes,
  isNegated,
  normalizeFirstToken,
  matchSegment,
  classifyCommand,
  isFilteredCheck,
  type RepoScripts,
  type CommandClass,
} from "./check-patterns-classify.js";

/**
 * Re-exported check scope and target resolution.
 */
export {
  checkScope,
  placeCheckScope,
  type PlacedScope,
} from "./check-patterns-scope.js";

/**
 * Re-exported tree-state operations (`git stash`, `git checkout -- .`, `git restore`, `git stash pop`).
 */
export { treeOps, type TreeOp } from "./check-patterns-tree.js";

/**
 * Re-exported check families (test, typecheck, lint, build, other) and the "result not observed" detection.
 */
export { checkFamilies, CHECK_FAMILIES, type CheckFamily, type CheckFamilies } from "./check-patterns-family.js";
export {
  resultUnobserved,
  unobservedSegments,
  resultExitNotOwned,
  exitNotOwnedSegments,
  resultSkippedOnPass,
  skippedOnPassSegments,
  resultNeverRan,
  neverRanSegments,
} from "./check-patterns-evidence.js";

// --- Masked exit codes ------------------------------------------------------------------------

/** How much of a result's tail is inspected for failure signals. */
export const MASKED_TAIL_MAX = 4096;
/** Look-behind before a `MASKED_TAIL_MAX` cut; matches `TAIL_LEAD_MAX` in parse.ts. */
const TAIL_LEAD_MAX = 512;
const TRACEBACK_LINES = 12;

const ESC = String.fromCharCode(27);
/** Start of a line: blanks and ANSI colour codes may precede the text. */
const LINE_START = `^\\s*(?:${ESC}\\[[0-9;]*m)*\\s*`;
const EXIT_NUM = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]\\d?)";
const FAILURE_SIGNALS: RegExp[] = [
  /^\s*FAIL(?:[\s:]|$)/, // jest/vitest `FAIL src/x.test.ts`, go `FAIL\tpkg` and a bare `FAIL`
  /^\s*--- FAIL:/,
  /^(?:Killed|Terminated)(?:[\s:]|$)/,
  /\b[1-9]\d* (?:failures?|errors?)\b/,
  new RegExp(`(?:^|\\s)(?:EXIT|exit|rc)[=:]\\s*${EXIT_NUM}\\b`),
  new RegExp(`\\b[Ee]xit code[=:]?\\s*${EXIT_NUM}\\b`),
  /(?:^|\s)status[=:]\s*[1-9]\d?\b/,
  /BUILD FAILURE/,
  /Tests run:.*(?:Failures|Errors): [1-9]/,
  /\bnot ok\b/,
  new RegExp(`${LINE_START}(?:ℹ|#) fail [1-9]\\d*\\b`), // node:test `ℹ fail 2`, TAP `# fail 2`, including a coloured spec line
  /\bFailed!/,
  /\bFailed:\s+[1-9]/,
  // The signals below name tool output at the start of a line (after blanks and colour codes); a test title or log text
  // that merely mentions them does not count under a masked exit.
  new RegExp(`${LINE_START}(?:\\S+(?:\\(\\d+,\\d+\\)|:\\d+:\\d+)\\s*[:-]\\s*)?error TS\\d+\\b`), // tsc `src/a.ts(1,1): error TS2304: ...`
  new RegExp(`${LINE_START}\\S+\\.pyi?:\\d+:\\d+: [EFWC]\\d{3} `), // flake8/pycodestyle/pyflakes `src/a.py:1:1: F401 ...`
  new RegExp(`${LINE_START}error\\[E\\d+\\]`), // rustc `error[E0425]: ...`
  new RegExp(`${LINE_START}npm ERR!`),
  /^make(?:\[\d+\])?: \*\*\*/, // `make: *** [test] Error 1`
  new RegExp(`${LINE_START}(?:[\\w./-]+: )(?:line \\d+: )?(?:[\\w./+-]+: )?command not found\\b`), // `bash: vitest: command not found`, `zsh: command not found: pytest`
  new RegExp(`${LINE_START}ERR_PNPM_\\w+`), // `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`
  new RegExp(`${LINE_START}\\S+: FAIL code [1-9]\\d*\\b`), // tox 4 `  py311: FAIL code 1 (2.3 seconds)`
  new RegExp(`${LINE_START}evaluation failed(?:\\s*:\\(|\\s*$)`), // tox 4 summary `  evaluation failed :( (2.5 seconds)`
  new RegExp(`${LINE_START}nox > Session \\S+ failed\\b`), // nox `nox > Session tests-3.11 failed.`
  new RegExp(`${LINE_START}[1-9]\\d* failing\\s*(?:${ESC}\\[[0-9;]*m)*\\s*$`), // mocha and cypress `  2 failing`
  new RegExp(`${LINE_START}(?:FAILURES|ERRORS)!`), // phpunit
  new RegExp(`${LINE_START}Tests: \\d+,.*\\b(?:Failures|Errors): [1-9]\\d*\\b`), // phpunit `Tests: 5, Assertions: 7, Failures: 1.`
  new RegExp(`${LINE_START}Test Suite '.*' failed at\\b`), // swift test (XCTest)
  new RegExp(`${LINE_START}(?:[^\\w\\s]\\s+)?Test run with \\d+ tests?\\b.*\\bfailed after\\b`), // swift-testing `✘ Test run with 3 tests in 1 suite failed after ...`
];
// These signals can also occur in passing test titles.
const TITLE_FAILURE_SIGNAL = /\b(?:FAILED|[1-9]\d* failed)\b/;
const ANSI_COLOUR = new RegExp(`${ESC}\\[[0-9;]*m`, "g");
const PYTEST_PASS = /^[^\s:]+\.py::\S.*\sPASSED(?:\s+\[\s*\d{1,3}%\])?$/;
const TAP_PASS = /^ok\s+\d+\s+-\s+\S/;
const VITEST_PASS = /^✓\s+\S/;
const TEST_RESULT_COUNT = "\\d+\\s+(?:failed|passed|skipped)\\b(?:\\s*\\(\\d+\\))?";
const VITEST_SUMMARY = new RegExp(
  `^✓\\s+(?:(?:Test Files|Tests)\\s+)?${TEST_RESULT_COUNT}(?:\\s*[,|]\\s*${TEST_RESULT_COUNT})*` +
  `(?:\\s+in\\s+\\d+(?:\\.\\d+)?\\s*(?:ms|s))?$`,
);

function isPassingTestResult(line: string): boolean {
  const clean = line.replace(ANSI_COLOUR, "").trim();
  return PYTEST_PASS.test(clean) || TAP_PASS.test(clean) || (VITEST_PASS.test(clean) && !VITEST_SUMMARY.test(clean));
}

const TRACEBACK = /Traceback \(most recent call last\)/;
/** Explicitly negative phrases ("0 failed", "no errors", "errors: 0", "All tests passed"). */
const NEGATIVE = /\b0 (?:failed|failures?|errors?)\b|\bno errors\b|\berrors?: 0\b|\bAll tests passed\b/i;

/**
 * Looks for failure signals in the last ~4 KB of a check's output, for checks whose exit code does not
 * reflect the check (pipe, `|| true`, `; echo`). Returns the first line with a signal, or null.
 * A failure signal wins over a negative phrase anywhere in the tail; only the negative phrase of a final
 * summary line (`0 failed`, `no errors`, `All tests passed`, `Ran N tests ... OK`) is blanked out before
 * matching. A traceback counts only near the end.
 */
export function findMaskedFailure(output: string, lead?: string): string | null {
  try {
    if (typeof output !== "string" || output === "") return null;
    let tail = output;
    let tailLead = lead ?? "";
    if (output.length > MASKED_TAIL_MAX) {
      // A tail that starts mid-token would keep a secret's suffix, which no longer redacts: drop the partial token only,
      // so a failure signal later on the same line still counts.
      const start = output.length - MASKED_TAIL_MAX;
      tail = output.slice(start);
      const rawLead = output.slice(Math.max(0, start - TAIL_LEAD_MAX), start);
      const nl = rawLead.lastIndexOf("\n");
      tailLead = nl === -1 ? rawLead : rawLead.slice(nl + 1);
    }
    const lines = tail.split("\n");
    let firstReporterLine = "";
    if (tailLead.length > 0 && lines.length > 0) {
      const originalFirstLine = lines[0] as string;
      // Split the look-behind at its last whitespace so redact sees the joined flag/token
      // (`--passw` + `ord`) before any mid-token drop. Fail closed if the redacted lead prefix
      // is not a prefix of the redacted join.
      const wsAt = tailLead.search(/\s\S*$/);
      const leadPrefix = wsAt === -1 ? "" : tailLead.slice(0, wsAt + 1);
      const leadTok = wsAt === -1 ? tailLead : tailLead.slice(wsAt + 1);
      const redactedBoth = redact(tailLead + originalFirstLine).text;
      // A full look-behind window may start mid-line. Only classify the reporter form when its start is known.
      if (tailLead.length < TAIL_LEAD_MAX) firstReporterLine = redactedBoth;
      const redactedPrefix = redact(leadPrefix).text;
      if (!redactedBoth.startsWith(redactedPrefix)) lines[0] = "";
      else {
        let rest = redactedBoth.slice(redactedPrefix.length);
        if (leadTok !== "") {
          const tokWs = rest.search(/\s/);
          if (tokWs === -1) rest = "";
          else {
            const completed = rest.slice(0, tokWs).trim();
            let after = rest.slice(tokWs);
            const nextStart = after.search(/\S/);
            if (nextStart !== -1) {
              const fromNext = after.slice(nextStart);
              const nextEnd = fromNext.search(/\s/);
              const nextTok = nextEnd === -1 ? fromNext : fromNext.slice(0, nextEnd);
              if (trimPartialSecret(`${completed} ${nextTok}`) !== `${completed} ${nextTok}`) {
                after = nextEnd === -1 ? "" : fromNext.slice(nextEnd);
              }
            }
            rest = after;
          }
        }
        lines[0] = rest;
      }
    }
    let last = lines.length - 1;
    while (last >= 0 && (lines[last] as string).trim() === "") last--;
    if (last < 0) return null;
    const finalLine = lines[last] as string;
    const isFinalSummary =
      NEGATIVE.test(finalLine) ||
      (finalLine.trim() === "OK" && lines.slice(Math.max(0, last - 4), last).some((l) => /^Ran \d+ tests?\b/.test(l.trim())));
    const tracebackFrom = Math.max(0, lines.length - TRACEBACK_LINES);
    for (let i = 0; i < lines.length; i++) {
      const originalLine = lines[i] as string;
      let line = originalLine;
      // On the final summary line the negative phrase itself is not a signal ("0 FAILED"); the rest still is.
      if (isFinalSummary && i === last) line = line.replace(new RegExp(NEGATIVE.source, "gi"), " ");
      if (FAILURE_SIGNALS.some((re) => re.test(line)) || (i >= tracebackFrom && TRACEBACK.test(line))) return line.trim();
      const reporterLine = i === 0 && tailLead.length > 0 ? firstReporterLine : originalLine;
      if (TITLE_FAILURE_SIGNAL.test(line) && !isPassingTestResult(reporterLine)) return line.trim();
    }
    return null;
  } catch {
    return null;
  }
}

