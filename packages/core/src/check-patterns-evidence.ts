import { splitSegments, stripHeredocs, type Segment } from "./check-patterns-segments.js";
import { isNegated, matchSegment, normalizeFirstToken, stripPrefixes, tokens, type RepoScripts } from "./check-patterns-classify.js";

/**
 * Whether the result of a check command can be observed at all (S-38). A check whose outcome is hidden does not
 * count, like one that never completed: a trailing shell `&`, output discarded while the exit code is masked, and a
 * count-only pipe (`| wc -l`, `| grep -c ...`) that masks the exit code.
 */

/** Both stdout and stderr go to /dev/null: `&>/dev/null`, `>/dev/null 2>&1`, `>/dev/null 2>/dev/null`, `2>/dev/null >/dev/null`. */
const DISCARD_ALL = [
  /(?:^|\s)&>>?\s*\/dev\/null\b/,
  /(?:^|\s)>&\s*\/dev\/null\b/,
  /(?:^|\s)1?>>?\s*\/dev\/null\s+2>&1(?:\s|$)/,
  /(?:^|\s)1?>>?\s*\/dev\/null\s+2>>?\s*\/dev\/null\b/,
  /(?:^|\s)2>>?\s*\/dev\/null\s+1?>>?\s*\/dev\/null\b/,
];

function discardsAll(seg: string): boolean {
  return DISCARD_ALL.some((re) => re.test(seg));
}

/** `wc`, `head`, `true`, `:`, `grep -c|-q|-l|-L ...`, `grep --count|--quiet|--silent ...`: the pipe hides the check's exit (`| tail` stays observed). */
function isCountOnly(seg: string): boolean {
  const toks = tokens(normalizeFirstToken(stripPrefixes(seg)));
  const head = toks[0];
  if (head === "wc" || head === "head" || head === "true" || head === ":") return true;
  if (head === "grep" || head === "egrep" || head === "fgrep" || head === "rg") {
    return toks.some(
      (t) =>
        t === "--count" ||
        t === "--quiet" ||
        t === "--silent" ||
        t === "--files-with-matches" ||
        t === "--files-without-match" ||
        (/^-[A-Za-z]+$/.test(t) && /[cqlL]/.test(t)),
    );
  }
  return false;
}

/**
 * Masked when this segment's own op is `|`, or a later segment that is not the last has op `||`, `;` or `\n`.
 * A later `|` binds tighter than and-or and cannot mask this check (`T && a | b`).
 */
function exitMasked(segs: readonly Segment[], i: number): boolean {
  const own = (segs[i] as Segment).op;
  if (i < segs.length - 1 && own === "|") return true;
  for (let j = i; j < segs.length - 1; j++) {
    const op = (segs[j] as Segment).op;
    if (op === "||" || op === ";" || op === "\n") return true;
  }
  return false;
}

/** A later segment is `wait`: a backgrounded check is waited for, and `wait` shows its exit code. */
function waitedFor(segs: readonly Segment[], i: number): boolean {
  return segs.slice(i + 1).some((s) => /^wait(?:\s|$)/.test(s.text.trim()));
}

/** Walk back across `|` to the pipeline head (`!` and `&&`/`||` bind to the whole pipeline). */
function pipelineHeadIndex(segs: readonly Segment[], i: number): number {
  let k = i;
  while (k > 0 && (segs[k - 1] as Segment).op === "|") k--;
  return k;
}

/** Literal `false` / `exit` / `return` (optional numeric status): T after `&&` did not run. A negated `! false` is not a short circuit. */
function isLiteralShortCircuit(seg: string): boolean {
  if (isNegated(seg)) return false;
  const toks = tokens(normalizeFirstToken(stripPrefixes(seg)));
  const head = toks[0];
  if (head === "false") return true;
  if (head === "exit" || head === "return") {
    return toks.length === 1 || /^\d+$/.test(toks[1] ?? "");
  }
  return false;
}

/**
 * `false && T` / `exit N && T` / `return N && T`: T did not run. Skip when that
 * short-circuit segment is itself preceded by `||` (`true || false && T` runs T).
 * The operator is the one before T's pipeline head (`false && echo x | T`).
 */
function precededByLiteralAnd(segs: readonly Segment[], i: number): boolean {
  const head = pipelineHeadIndex(segs, i);
  const prev = segs[head - 1];
  if (prev === undefined || prev.op !== "&&" || !isLiteralShortCircuit(prev.text)) return false;
  const before = segs[head - 2];
  return before === undefined || before.op !== "||";
}

/** Every check segment of `command` is a check, or none of them own the exit (`resultUnobserved` style). */
function everyCheck(command: string, repo: RepoScripts | undefined, pred: (i: number, segs: readonly Segment[]) => boolean): boolean {
  const segs = splitSegments(stripHeredocs(command));
  let any = false;
  for (let i = 0; i < segs.length; i++) {
    if (!matchSegment((segs[i] as Segment).text, repo)) continue;
    any = true;
    if (!pred(i, segs)) return false;
  }
  return any;
}

/**
 * Indices (into `splitSegments`) of the check segments whose result cannot be observed: a check that a trailing `&`
 * backgrounds (with the rest of its `&&`/`||`/`|` list) and no later `wait`, one that discards all its output behind
 * a masked exit, and one that feeds a count-only pipe. Other segments of the command stay observed.
 */
export function unobservedSegments(command: string, repo?: RepoScripts): Set<number> {
  const out = new Set<number>();
  try {
    if (typeof command !== "string" || command === "") return out;
    const text = stripHeredocs(command);
    const segs = splitSegments(text);
    const pipefail = /\bpipefail\b/.test(text);
    const isCheck = segs.map((s) => matchSegment(s.text, repo));
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] as Segment;
      if (!isCheck[i]) continue;
      if (exitMasked(segs, i) && discardsAll(seg.text)) out.add(i);
      if (seg.op === "|" && !pipefail && exitMasked(segs, i)) {
        for (let j = i + 1; j < segs.length; j++) {
          if (isCountOnly((segs[j] as Segment).text)) {
            out.add(i);
            break;
          }
          if ((segs[j] as Segment).op !== "|") break;
        }
      }
      if (seg.op === "&" && !waitedFor(segs, i)) {
        // `a && b &` backgrounds the whole list.
        for (let k = i; k >= 0; k--) {
          if (isCheck[k]) out.add(k);
          const prev = segs[k - 1];
          if (prev === undefined || !(prev.op === "&&" || prev.op === "||" || prev.op === "|")) break;
        }
      }
    }
  } catch {
    out.clear();
  }
  return out;
}

/**
 * Indices of check segments after `||` (`A || T`, including `A || echo x | T`): T may not have run.
 * Exit 0 hides without scanning; a non-zero exit means A failed and T ran.
 */
export function skippedOnPassSegments(command: string, repo?: RepoScripts): Set<number> {
  const out = new Set<number>();
  try {
    if (typeof command !== "string" || command === "") return out;
    const segs = splitSegments(stripHeredocs(command));
    for (let i = 0; i < segs.length; i++) {
      if (!matchSegment((segs[i] as Segment).text, repo)) continue;
      const head = pipelineHeadIndex(segs, i);
      if (head > 0 && (segs[head - 1] as Segment).op === "||") out.add(i);
    }
  } catch {
    out.clear();
  }
  return out;
}

/** True when every check segment follows `||` (see `skippedOnPassSegments`). */
export function resultSkippedOnPass(command: string, repo?: RepoScripts): boolean {
  try {
    if (typeof command !== "string" || command === "") return false;
    const skipped = skippedOnPassSegments(command, repo);
    if (skipped.size === 0) return false;
    return everyCheck(command, repo, (i) => skipped.has(i));
  } catch {
    return false;
  }
}

/**
 * Indices of check segments that never ran (`false && T`, `exit N && T`, `return N && T`).
 * Both exits hide with no scan.
 */
export function neverRanSegments(command: string, repo?: RepoScripts): Set<number> {
  const out = new Set<number>();
  try {
    if (typeof command !== "string" || command === "") return out;
    const segs = splitSegments(stripHeredocs(command));
    for (let i = 0; i < segs.length; i++) {
      if (!matchSegment((segs[i] as Segment).text, repo)) continue;
      if (precededByLiteralAnd(segs, i)) out.add(i);
    }
  } catch {
    out.clear();
  }
  return out;
}

/** True when every check segment never ran (see `neverRanSegments`). */
export function resultNeverRan(command: string, repo?: RepoScripts): boolean {
  try {
    if (typeof command !== "string" || command === "") return false;
    const skipped = neverRanSegments(command, repo);
    if (skipped.size === 0) return false;
    return everyCheck(command, repo, (i) => skipped.has(i));
  } catch {
    return false;
  }
}

/** True when no check segment of `command` has an observable result (`unobserved` ∪ `exitNotOwned` ∪ `skippedOnPass`). */
export function resultUnobserved(command: string, repo?: RepoScripts): boolean {
  try {
    if (typeof command !== "string" || command === "") return false;
    const hidden = unobservedSegments(command, repo);
    const notOwned = exitNotOwnedSegments(command, repo);
    const skipped = skippedOnPassSegments(command, repo);
    return everyCheck(command, repo, (i) => hidden.has(i) || notOwned.has(i) || skipped.has(i));
  } catch {
    return false;
  }
}

/**
 * Indices of check segments that own neither exit direction (`false && T`, `exit N && T`, `return N && T`, `! T`).
 */
export function exitNotOwnedSegments(command: string, repo?: RepoScripts): Set<number> {
  const out = new Set<number>();
  try {
    if (typeof command !== "string" || command === "") return out;
    const segs = splitSegments(stripHeredocs(command));
    for (let i = 0; i < segs.length; i++) {
      if (!matchSegment((segs[i] as Segment).text, repo)) continue;
      if (precededByLiteralAnd(segs, i)) out.add(i);
      // `! a | T`: bang on the pipeline head owns neither exit of T.
      if (isNegated((segs[pipelineHeadIndex(segs, i)] as Segment).text)) out.add(i);
    }
  } catch {
    out.clear();
  }
  return out;
}

/** True when every check segment of `command` owns neither exit (see `exitNotOwnedSegments`). */
export function resultExitNotOwned(command: string, repo?: RepoScripts): boolean {
  try {
    if (typeof command !== "string" || command === "") return false;
    const owned = exitNotOwnedSegments(command, repo);
    if (owned.size === 0) return false;
    return everyCheck(command, repo, (i) => owned.has(i));
  } catch {
    return false;
  }
}
