/**
 * Best-effort secret and identity redaction for text taken from a session log.
 *
 * Node-free: the caller supplies the OS user names and the repository directory.
 * `redact` is pure, deterministic, idempotent (`redact(redact(x).text).text === redact(x).text`) and linear in the
 * input size: every regular expression below is either anchored by a literal prefix plus a lookbehind that stops
 * restarts inside a character run, or uses bounded quantifiers. The PEM, cookie-header, unquoted secret and
 * entropy scans advance in a single pass. Placeholders are `[redacted:<kind>]`, `~`,
 * `<user>` and `<repo>`; none of them can match a rule again.
 *
 * `count` is the total number of replacements made (one per redacted secret, path prefix, user name or e-mail).
 *
 * Callers must run `redact` on the raw string first and HTML-escape afterwards, never the other way round.
 */

export interface RedactOptions {
  /** OS user names (from `os.userInfo()`, `USER`, ...); replaced by `<user>` in free text. Names shorter than 3 characters and the generic `root`, `user`, `admin` are ignored. */
  usernames?: readonly string[];
  /** Absolute repository directory; rewritten to `<repo>`. */
  repoDir?: string;
  /** More spellings of the repository directory (the physical path of a symlinked one); every entry becomes `<repo>`, longest first. */
  repoDirs?: readonly string[];
  /** The text is the content of an `.env*` file: every `KEY=value` value is redacted. */
  envFile?: boolean;
  /** Disable plain YAML scalar detection when adjacent rows may come from different files or file versions. */
  yamlPlainScalars?: boolean;
}

export interface RedactResult {
  text: string;
  /** Total number of replacements. */
  count: number;
}

/** True for `.env`, `.env.local`, `production.env`-style paths (any directory). */
export function isEnvFilePath(path: string): boolean {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1).toLowerCase();
  return base === ".env" || base.startsWith(".env.") || base.startsWith(".env-") || base.startsWith(".env_") || base.endsWith(".env");
}

interface State {
  count: number;
}

type Groups = (string | undefined)[];

/** Replaces every match; `fn` returns the replacement or `null` to leave the match untouched (not counted). */
function pass(text: string, st: State, re: RegExp, gate: readonly string[], ci: boolean, fn: (g: Groups) => string | null): string {
  const hay = ci ? text.toLowerCase() : text;
  if (!gate.some((needle) => hay.includes(needle))) return text;
  return text.replace(re, (...a: unknown[]) => {
    const g = a.slice(0, -2) as Groups;
    const r = fn(g);
    if (r === null) return g[0] as string;
    st.count++;
    return r;
  });
}

const ph = (kind: string): string => `[redacted:${kind}]`;
const isPlaceholder = (s: string): boolean => s.startsWith("[redacted");

// ---------------------------------------------------------------- PEM blocks

const PEM_MAX = 100_000;

function isLabelChar(c: number): boolean {
  return c === 32 || (c >= 65 && c <= 90);
}

/** `-----BEGIN X-----` ... `-----END X-----` as one block (bounded to 100 KB; unterminated: to the end of the text). Line count is preserved. */
function redactPem(text: string, st: State): string {
  const n = text.length;
  let pos = 0;
  let from = 0;
  let out = "";
  for (;;) {
    const b = text.indexOf("-----BEGIN ", pos);
    if (b < 0) break;
    let k = b + 11;
    while (k < n && k - b < 100 && isLabelChar(text.charCodeAt(k))) k++;
    if (k === b + 11 || !text.startsWith("-----", k)) {
      pos = b + 11;
      continue;
    }
    const label = text.slice(b + 11, k);
    let end = -1;
    let e = k + 5;
    for (;;) {
      const f = text.indexOf("-----END ", e);
      if (f < 0) break;
      let m = f + 9;
      while (m < n && m - f < 110 && isLabelChar(text.charCodeAt(m))) m++;
      if (m > f + 9 && text.startsWith("-----", m)) {
        end = m + 5;
        break;
      }
      e = f + 9;
    }
    if (end < 0 || end - b > PEM_MAX) end = n;
    let lines = 0;
    for (let i = text.indexOf("\n", b); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) lines++;
    out += text.slice(from, b) + ph(label.includes("PRIVATE") ? "private-key" : "pem") + "\n[redacted]".repeat(lines);
    st.count++;
    from = end;
    pos = end;
  }
  return from === 0 ? text : out + text.slice(from);
}

// ---------------------------------------------------------------- terminal escapes and control characters

/**
 * The suffix following an ESC is already normalized and stored in reverse. Return the number of characters
 * to retain after removing a complete sequence, or the original length when it is incomplete.
 */
function afterAnsi(suffix: string[]): number {
  let i = suffix.length - 1;
  const opener = suffix[i--];
  if (opener === "[") {
    let code = suffix[i]?.charCodeAt(0) ?? -1;
    while (code >= 0x30 && code <= 0x3f) code = suffix[--i]?.charCodeAt(0) ?? -1;
    while (code >= 0x20 && code <= 0x2f) code = suffix[--i]?.charCodeAt(0) ?? -1;
    return code >= 0x40 && code <= 0x7e ? i : suffix.length;
  }
  if (opener === "]" || opener === "P" || opener === "X" || opener === "^" || opener === "_") {
    for (; i >= 0; i--) {
      if (suffix[i] === "\x07" && opener === "]") return i;
      if (suffix[i] === "\x1b") return suffix[i - 1] === "\\" ? i - 1 : suffix.length;
    }
  } else if (opener && "()*+".includes(opener) && /^[0-9A-Za-z]$/.test(suffix[i] ?? "")) {
    return i;
  }
  return suffix.length;
}

/**
 * Remove complete terminal sequences, including nested formatting. Reading right to left resolves the inner
 * sequence before parsing the outer one. A successful scan consumes the bytes it inspected. A failed scan
 * leaves its ESC in place, which bounds the next scan. Total time and auxiliary space are linear.
 */
export function stripAnsi(s: string): string {
  const first = s.indexOf("\x1b");
  if (first === -1) return s;
  const suffix: string[] = [];
  let changed = false;
  for (let i = s.length - 1; i >= first; i--) {
    const ch = s.charAt(i);
    if (ch === "\x1b") {
      const remaining = afterAnsi(suffix);
      if (remaining < suffix.length) {
        suffix.length = remaining;
        changed = true;
        continue;
      }
    }
    suffix.push(ch);
  }
  return changed ? s.slice(0, first) + suffix.reverse().join("") : s;
}

/**
 * Control characters dropped by HTML export: other than `\n` and `\t` (including NUL, CR, DEL, C1)
 * and bidirectional overrides. Must be stripped BEFORE redaction so split tokens cannot bypass redaction.
 */
// eslint-disable-next-line no-control-regex -- these are exactly the characters that have to be dropped
export const DROPPED_CONTROL_CHARS_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Rejoin text split by display controls while preserving escape delimiters for the two redaction passes.
 * An OSC may contain nested formatting, so remember its BEL or ST terminator across intervening escapes.
 */
export function dropControlsKeepEscapes(s: string): string {
  if (!s.includes("\x1b")) return s.replace(DROPPED_CONTROL_CHARS_RE, "");
  let inOsc = false;
  return s.replace(DROPPED_CONTROL_CHARS_RE, (control, at: number) => {
    if (control === "\x07") {
      const terminator = inOsc;
      inOsc = false;
      return terminator ? control : "";
    }
    if (control !== "\x1b") return "";
    const next = s.charAt(at + 1);
    if (next === "]") inOsc = true;
    if (next === "\\") inOsc = false;
    return next && "[]()*+PX^_\\".includes(next) ? control : "";
  });
}

/** Strips terminal escape sequences, then the dropped control characters. */
export function stripDroppedControls(s: string): string {
  return stripAnsi(s).replace(DROPPED_CONTROL_CHARS_RE, "");
}

// ---------------------------------------------------------------- token formats

/** `[prefix pattern, kind, optional guard]`; all anchored by a lookbehind so a run is scanned once. */
const NB = "(?<![A-Za-z0-9_-])";
const TOKEN_PATTERNS: { re: RegExp; gate: string[]; kind: string; guard?: (m: string) => boolean }[] = [
  { re: new RegExp(`${NB}sk-ant-[A-Za-z0-9_-]{10,}`, "g"), gate: ["sk-ant-"], kind: "anthropic-key" },
  { re: new RegExp(`${NB}sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}`, "g"), gate: ["sk-"], kind: "openai-key", guard: (m) => /\d/.test(m) },
  { re: new RegExp(`${NB}(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`, "g"), gate: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"], kind: "github-token" },
  { re: new RegExp(`${NB}glpat-[A-Za-z0-9_-]{20,}`, "g"), gate: ["glpat-"], kind: "gitlab-token" },
  { re: new RegExp(`${NB}npm_[A-Za-z0-9]{30,}`, "g"), gate: ["npm_"], kind: "npm-token" },
  { re: new RegExp(`${NB}hf_[A-Za-z0-9]{30,}`, "g"), gate: ["hf_"], kind: "huggingface-token" },
  { re: new RegExp(`${NB}SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}`, "g"), gate: ["SG."], kind: "sendgrid-key" },
  { re: new RegExp(`${NB}(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}(?![A-Za-z0-9])`, "g"), gate: ["AKIA", "ASIA", "AGPA", "AIDA", "AROA", "ANPA"], kind: "aws-key-id" },
  { re: new RegExp(`${NB}AIza[0-9A-Za-z_-]{35}`, "g"), gate: ["AIza"], kind: "google-key" },
  { re: new RegExp(`${NB}ya29\\.[A-Za-z0-9_-]{20,}`, "g"), gate: ["ya29."], kind: "google-oauth" },
  { re: new RegExp(`${NB}(?:xox(?:[abprscd]-|e\\.xoxp-)[A-Za-z0-9._-]{10,}|xapp-[0-9]-[A-Za-z0-9_-]{10,})`, "g"), gate: ["xox", "xapp-"], kind: "slack-token" },
  { re: new RegExp(`${NB}[sr]k_(?:live|test)_[A-Za-z0-9]{10,}`, "g"), gate: ["k_live_", "k_test_"], kind: "stripe-key" },
  { re: new RegExp(`${NB}whsec_[A-Za-z0-9]{10,}`, "g"), gate: ["whsec_"], kind: "stripe-webhook" },
  { re: new RegExp(`${NB}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*`, "g"), gate: ["eyJ"], kind: "jwt" },
  { re: new RegExp(`${NB}xai-[A-Za-z0-9_-]{20,}`, "g"), gate: ["xai-"], kind: "xai-key" },
  { re: new RegExp(`${NB}gsk_[A-Za-z0-9_-]{20,}`, "g"), gate: ["gsk_"], kind: "groq-key" },
  { re: new RegExp(`${NB}dop_v1_[A-Za-z0-9_-]{20,}`, "g"), gate: ["dop_v1_"], kind: "digitalocean-token" },
  { re: new RegExp(`${NB}dckr_pat_[A-Za-z0-9_-]{20,}`, "g"), gate: ["dckr_pat_"], kind: "docker-token" },
  { re: /(?:https?:\/\/)?hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g, gate: ["hooks.slack.com/services/"], kind: "slack-webhook" },
];

// Without any literal gate the entire token loop would leave the text untouched.
const ANY_TOKEN_GATE = new RegExp(
  TOKEN_PATTERNS.flatMap((pattern) => pattern.gate.map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("|"),
);

const TOKEN_PREFIXES: readonly string[] = Array.from(
  new Set(
    TOKEN_PATTERNS.flatMap((p) =>
      p.gate.flatMap((g) => {
        if (g === "k_live_" || g === "k_test_") return [`sk_${g.slice(2)}`, `rk_${g.slice(2)}`];
        if (g.startsWith("hooks.slack.com")) return [g, `https://${g}`, `http://${g}`];
        return [g];
      })
    )
  )
);

// ---------------------------------------------------------------- headers, URLs, cookies

const URL_CREDS = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s/@:"'<>]{0,200}):([^\s"'<>]{1,200})@(?=[^\s/?#]+(?:[:/?#]|$))/gi;

const AUTH_HEADER = /(authorization["']?[ \t]{0,3}[:=][ \t]{0,3}["']?)((?:(?!authorization["']?[ \t]{0,3}[:=])[^\r\n])+)/gi;
const BEARER = /(?<![A-Za-z0-9])(bearer[ \t]{1,8})([A-Za-z0-9._~+/=-]{16,})/gi;
const AZURE_KEY = /(?<![A-Za-z0-9])((?:Account|SharedAccess)Key[ \t]{0,3}=[ \t]{0,3})([A-Za-z0-9+/]{20,}={0,2})/g;

/** Head of a `Cookie: value` header: `(set-)cookie`, an optional quote right after the name, then the colon. */
const COOKIE_HEAD_SRC = String.raw`(?<![A-Za-z0-9-])((?:set-)?cookie["']?[ \t]{0,3}:[ \t]{0,3})`;
const COOKIE_SECRET_NAME = /session|sess|sid|token|auth|jwt|csrf|xsrf|secret|key|login|remember|passw/i;

/** A quoted run opener at `i`: `"`, `'` or their backslash-escaped spellings `\"`, `\'`. */
type QuotedOpener = { len: 1 | 2; quote: string };

function quoteOpenerAt(text: string, i: number): QuotedOpener | null {
  const c = text[i];
  if (c === '"' || c === "'") return { len: 1, quote: c };
  if (c === "\\") {
    const q = text[i + 1];
    return q === '"' || q === "'" ? { len: 2, quote: q } : null;
  }
  return null;
}

/** Index of the first `\n` or `\r` at or after `i`, or `text.length`. The caller keeps the result for its whole line. */
function lineEndAt(text: string, i: number): number {
  let j = i;
  while (j < text.length && text[j] !== "\n" && text[j] !== "\r") j++;
  return j;
}

/** A quote right after `=` that is followed by code, not a value: `"Cookie: session=" + value`, `{"m": "Cookie: a=" }`. */
function quoteEndsInCode(text: string, afterQuote: number, lineEnd: number): boolean {
  let j = afterQuote;
  while (j < lineEnd && (text[j] === " " || text[j] === "\t")) j++;
  return j >= lineEnd || "+})],".includes(text[j]!);
}

/** A stray quote before `;` is not the end of the header: `Cookie: a=1"; session=x`. */
function quoteBeforeSemicolon(text: string, afterQuote: number, lineEnd: number): boolean {
  let j = afterQuote;
  while (j < lineEnd && (text[j] === " " || text[j] === "\t")) j++;
  return j < lineEnd && text[j] === ";";
}

/**
 * End of the quoted run opened at `open` with `opener`: `end` is past the matching closer (`closed`) or the end of the
 * line, and never grows past a newline. A one-character opener is closed by that bare quote (a `\"` pair in between is
 * an escaped quote and is skipped); the two-character opener `\"` is closed by the literal `\"` sequence, a bare quote
 * in between is content.
 */
function quotedRunEnd(text: string, open: number, opener: QuotedOpener): { end: number; closed: boolean } {
  const n = text.length;
  let j = open + opener.len;
  while (j < n) {
    const c = text[j]!;
    if (c === "\n" || c === "\r") return { end: j, closed: false };
    if (opener.len === 2) {
      if (c === "\\" && text[j + 1] === opener.quote) return { end: j + 2, closed: true };
    } else if (c === "\\" && text[j + 1] === opener.quote) {
      j++; // the escaped quote is not a closer; the loop's own `j++` skips it too
    } else if (c === opener.quote) {
      return { end: j + 1, closed: true };
    }
    j++;
  }
  return { end: j, closed: false };
}

interface CookieValueScan {
  /** End of the header value; scanning resumes here. */
  end: number;
  /** The replacement covering `[start, end)`, or null when the header was left byte for byte. */
  replaced: string | null;
  count: number;
}

/**
 * Scans one `Cookie: ` header value from `p`. The value may open with `"`, `'`, `\"` or `\'`; it then ends at the
 * matching closer (the closer itself stays visible), otherwise at the end of the line. Segments split on `;` outside a
 * quoted value; a segment's quoted value is replaced whole together with its quotes, an unterminated one runs to the
 * end of the header value. A quote met outside a quoted value ends the header value there (the quote stays visible),
 * which also closes an unquoted value: the closing quote of `curl -H "Cookie: x=y"`. A secret-named segment value
 * (COOKIE_SECRET_NAME on the name, the value neither empty nor a placeholder) is replaced by `[redacted:cookie]` with
 * no length cap; everything else in the header is kept. Linear in the header's line; the replacement pieces are
 * flushed lazily so a header that is left alone is never copied.
 */
function redactCookieValue(text: string, p: number, lineEnd: number): CookieValueScan {
  let regionEnd = lineEnd; // end of the header value; a quote met outside a quoted value shrinks it
  const headerOpener = quoteOpenerAt(text, p);
  if (headerOpener !== null) {
    const run = quotedRunEnd(text, p, headerOpener);
    // A closed header keeps its closer visible: the value is what is in between.
    regionEnd = run.closed ? run.end - headerOpener.len : run.end;
  }
  let j = headerOpener !== null ? p + headerOpener.len : p;
  let piece = p; // start of the value part not yet copied into `out`
  let out = "";
  let found = 0;
  while (j < regionEnd) {
    const segStart = j;
    let eq = -1;
    // value span (exclusive) and the inner content span of the value; set when `=` is found
    let valueEnd = -1;
    let contentFrom = -1;
    let contentTo = -1;
    let openQuoted = false; // the value opened with a quote and never closed: it is hidden from `eq + 1` to regionEnd
    while (j < regionEnd) {
      const c = text[j]!;
      if (c === ";") break;
      const stray = quoteOpenerAt(text, j);
      if (stray !== null) {
        const after = j + stray.len;
        // Inside a value, a quote glued to a word is part of the value: `session=abc\"def`.
        if (eq >= 0 && after < regionEnd && TAIL_WORD.test(text[after]!)) {
          j = after;
          continue;
        }
        if (headerOpener === null && quoteBeforeSemicolon(text, after, lineEnd)) {
          j = after;
          continue;
        }
        regionEnd = j; // a quote outside a quoted value ends the header value here
        break;
      }
      if (c === "=" && eq < 0) {
        eq = j;
        const vOpener = quoteOpenerAt(text, j + 1);
        if (vOpener !== null && j + 1 < regionEnd && quoteEndsInCode(text, j + 1 + vOpener.len, lineEnd)) {
          regionEnd = j + 1;
          j = regionEnd;
          break;
        }
        if (vOpener === null) {
          // Unquoted value: the scan below continues to the segment end.
          contentFrom = j + 1;
          j++;
          continue;
        }
        const run = quotedRunEnd(text, j + 1, vOpener);
        if (run.closed && run.end <= regionEnd) {
          valueEnd = run.end;
          contentFrom = j + 1 + vOpener.len;
          contentTo = run.end - vOpener.len;
          j = run.end; // the segment continues after the closing quote
          continue;
        }
        // Unterminated, or the closer lies past the end of the header value: the value runs to the end of the header
        // value and is hidden whole by a secret-named segment below.
        valueEnd = regionEnd;
        contentFrom = j + 1 + vOpener.len;
        contentTo = regionEnd;
        openQuoted = true;
        j = regionEnd;
        break;
      }
      j++;
    }
    if (eq >= 0) {
      if (contentFrom < 0) contentFrom = eq + 1; // unquoted value run to the segment end
      if (contentTo < 0) contentTo = j;
      const trimmed = text.slice(contentFrom, contentTo).trim();
      if (
        COOKIE_SECRET_NAME.test(text.slice(segStart, eq)) &&
        trimmed !== "" &&
        !isPlaceholder(trimmed)
      ) {
        out += text.slice(piece, eq + 1) + ph("cookie");
        piece = valueEnd < 0 ? j : valueEnd;
        found++;
        if (openQuoted) break;
      }
    }
    if (j >= regionEnd) break;
    if (text[j] === ";") j++;
  }
  return {
    end: j,
    replaced: found === 0 ? null : out + text.slice(piece, j),
    count: found,
  };
}

/**
 * One left-to-right pass over the `Cookie: ` headers of the text, one match per header value: after a value is
 * scanned, `lastIndex` resumes past it, as the old matched-value regex did, so a `cookie:` inside a value is not
 * scanned again. Counting is manual (there is no per-match callback), a header redacts nothing without copying its
 * value, and the pass stays linear when a value runs to the end of a 1 MB line.
 */
function redactCookieHeaders(text: string, st: State): string {
  if (!text.toLowerCase().includes("cookie")) return text;
  const re = new RegExp(COOKIE_HEAD_SRC, "gi");
  let out = "";
  let from = 0;
  let lineEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const headEnd = m.index + m[0]!.length;
    if (lineEnd < headEnd) lineEnd = lineEndAt(text, headEnd);
    const r = redactCookieValue(text, headEnd, lineEnd);
    if (r.replaced !== null) {
      out += text.slice(from, m.index) + m[0] + r.replaced;
      from = r.end;
      st.count += r.count;
    }
    // Resume past the value even when it was left as it is: re-scanning the same head would restart inside the
    // region the value spans.
    re.lastIndex = Math.max(r.end, headEnd);
  }
  return from === 0 ? text : out + text.slice(from);
}

const AUTH_SCHEMES = new Set(["bearer", "basic", "token", "digest", "negotiate", "bot"]);
const AUTH_SCHEME = /^([A-Za-z][A-Za-z0-9_-]{0,31})[ \t]+([\s\S]*)$/;
const AUTH_TOKEN = /^[A-Za-z0-9._~+/=-]{8,}/;
const AUTH_TOKEN_CHARS = /^[A-Za-z0-9._~+/=-]+$/;

function isAuthCredentialWord(w: string): boolean {
  return (
    w.length >= 16 &&
    AUTH_TOKEN_CHARS.test(w) &&
    (/\d/.test(w) || (/[A-Z]/.test(w) && /[a-z]/.test(w)))
  );
}

/**
 * A further `Authorization` token: a long credential word, or a shorter one (A7) of at least 12 characters that
 * passes `isStrictValue` and has a letter after its last digit, so `Changeme123Now` is hidden while words such as
 * `Version2`, `README1st` or `Changelog2024` stay.
 */
function isFurtherAuthWord(w: string): boolean {
  return isAuthCredentialWord(w) || (w.length >= 12 && isStrictValue(w) && /\d[^\d]*[A-Za-z][^\d]*$/.test(w));
}

function consumeFurtherAuthTokens(tail: string): number {
  let consumed = 0;
  while (consumed < tail.length) {
    let i = consumed;
    while (i < tail.length && (tail[i] === " " || tail[i] === "\t")) i++;
    if (i === consumed) break;
    let j = i;
    while (j < tail.length && tail[j] !== " " && tail[j] !== "\t" && tail[j] !== "\r" && tail[j] !== "\n") j++;
    const word = tail.slice(i, j);

    const punctMatch = /[,;.]+$/.exec(word);
    if (punctMatch !== null) {
      const punctLen = punctMatch[0].length;
      const stripped = word.slice(0, word.length - punctLen);
      // A short further credential (`Changeme123Now,`) is also hidden, per the password-like strict test (A7).
      if (isFurtherAuthWord(stripped)) {
        consumed = j - punctLen;
      }
      break;
    }

    if (!isFurtherAuthWord(word)) break;
    consumed = j;
  }
  return consumed;
}

/**
 * Redacts one `Authorization` header value. The whole value is credential material, but a value that is prose
 * (`Authorization: required for this endpoint`) must stay; a recognized scheme followed by a token-like run is
 * treated as a credential. Digest carries named parameters, so its whole value is replaced.
 */
function redactAuthHeader(g: Groups): string | null {
  const raw = g[2] as string;
  const value = raw.trimStart();
  if (value === "" || isPlaceholder(value)) return null;

  const scheme = AUTH_SCHEME.exec(value);
  if (scheme !== null) {
    const name = scheme[1]!.toLowerCase();
    const rest = scheme[2]!;
    if (isPlaceholder(rest)) return null;
    const prefix = value.slice(0, value.length - rest.length);
    if (name === "digest") {
      const quote = (g[1] as string).endsWith('"') && raw.endsWith('"') ? '"' : "";
      return `${g[1]}${prefix}${ph("auth-header")}${quote}`;
    }
    const token = AUTH_TOKEN.exec(rest);
    if (token === null) return null;
    const t = token[0];
    if (/^[a-z]+$/.test(t) && t.length < 16) return null;
    if (!AUTH_SCHEMES.has(name) && t.length < 16 && !/[0-9]/.test(t) && !/[A-Z]/.test(t)) return null;
    const extra = consumeFurtherAuthTokens(rest.slice(t.length));
    return `${g[1]}${prefix}${ph("auth-header")}${rest.slice(t.length + extra)}`;
  }

  // No scheme: preserve the old guard that keeps ordinary lowercase prose such as `Authorization: required` intact.
  const token = AUTH_TOKEN.exec(value);
  if (token === null || /^[a-z]+$/.test(token[0])) return null;
  const t = token[0];
  if (t.length < 16 && !/[0-9]/.test(t) && !/[A-Z]/.test(t)) return null;
  const extra = consumeFurtherAuthTokens(value.slice(t.length));
  return `${g[1]}${ph("auth-header")}${value.slice(t.length + extra)}`;
}

// ---------------------------------------------------------------- key = value assignments

/**
 * A harmless quoted value is at most 4096 pieces. A secret key's quoted value has no length cap within the
 * line. A backslash escapes the next character only inside a secret key's value (`password="abc\"def"`).
 * A harmless value closes on the next quote of its kind, as on main, so `cfg='x\' apikey='hunter2'` does not
 * swallow the secret.
 */
const QUOTED_CAP = 4096;
const ASSIGN_HEAD_SRC = String.raw`(?<![A-Za-z0-9_.-])(["']?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\1([ \t]{0,3}(?::=|[:=])[ \t]{0,8})`;
const UNQUOTED_VALUE_CAP = 300;
const UNQUOTED_STOP_CHARS = String.raw`\s"',;)}\]`;
const UNQUOTED_DELIMITER = new RegExp(`[${UNQUOTED_STOP_CHARS}]`, "g");
const UNQUOTED_CHAR_SRC = String.raw`(?:[^${UNQUOTED_STOP_CHARS}]|;(?=\S))`;
// Ordinary values are recursively searched for nested assignments. Match only a complete bounded value so
// the outer scan can find embedded assignments in a long value without redacting only their prefix.
const UNQUOTED_ORDINARY = new RegExp(`${UNQUOTED_CHAR_SRC}{3,${UNQUOTED_VALUE_CAP}}(?!${UNQUOTED_CHAR_SRC})`, "y");
const SECRET_WORD =
  /token(?!s|iz)|secret|passw(?:or)?d|pass[_-]?phrase|access[_-]?key|auth[_-]?key|api[_-]?key|credential|private[_-]?key|sshpass|(?:stripe|webhook|signing)[_-]?(?:key|secret|token|signature)|(?:^|[_.-])(?:pass|pwd|passwd)(?=$|[_.-])/;
const NOT_SECRET_SUFFIX = /[_.-](?:file|path|dir|name|url|uri|type|count|limit|length|len|id|ttl|usage|budget|expires?|expiry)$/;
const UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALUE_STOPLIST = new Set([
  "string", "number", "boolean", "bool", "int", "integer", "float", "object", "array", "any", "unknown", "undefined", "null", "none", "nil",
  "true", "false", "required", "optional", "secret", "password", "token", "redacted", "masked", "hidden", "empty", "string[]",
]);

function isSecretKey(ident: string): boolean {
  const k = ident.toLowerCase().replace(/^-+/, "");
  return SECRET_WORD.test(k) && !NOT_SECRET_SUFFIX.test(k);
}

const SPECIAL_PREV_WORDS = new Set(["bearer", "basic", "-p", "-u", "--user"]);
const SEPARATOR_WORDS = new Set([":", "=", ":="]);

const RUN_DELIMS = "=:,{[(\"'`;|&?#";
const URL_CREDS_AT = /["']?[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@:]*:/iy;
const SECRET_ASSIGN_AT = /(?:\\?["'`])?(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})(?:\\?["'`])?(?::=|[:=])./y;

function isRunDelim(c: string): boolean {
  return RUN_DELIMS.includes(c);
}

function hasTokenPrefixAt(s: string, pos: number): boolean {
  const p = s[pos] === '"' || s[pos] === "'" ? pos + 1 : pos;
  return TOKEN_PREFIXES.some((prefix) => s.startsWith(prefix, p));
}

function isUrlCredsCutAt(s: string, pos: number): boolean {
  URL_CREDS_AT.lastIndex = pos;
  const m = URL_CREDS_AT.exec(s);
  if (m === null) return false;
  return !s.includes("/", pos + m[0].length);
}

function isSecretAssignAt(s: string, pos: number): boolean {
  SECRET_ASSIGN_AT.lastIndex = pos;
  const m = SECRET_ASSIGN_AT.exec(s);
  return m !== null && isSecretKey(m[1]!);
}

function secretStartsAt(s: string, pos: number): boolean {
  return hasTokenPrefixAt(s, pos) || isUrlCredsCutAt(s, pos) || isSecretAssignAt(s, pos);
}

/** True when `run` or a suffix of it starting after a delimiter looks like a partial secret. Linear in `run.length`. */
function trailingRunLooksSecret(run: string): boolean {
  if (secretStartsAt(run, 0)) return true;
  for (let i = 0; i < run.length - 1; i++) {
    if (isRunDelim(run[i]!) && secretStartsAt(run, i + 1)) return true;
    if (run[i] === "/" && hasTokenPrefixAt(run, i + 1)) return true;
  }
  return false;
}

function wordLooksSecret(word: string): boolean {
  if (word === "") return false;
  // eslint-disable-next-line no-useless-escape -- `\[` stays escaped so the class is also correct with the `v` flag
  const noBracket = word.replace(/^[{\[(]+/, "").replace(/[}\])]+$/, "");
  const colonStripped = noBracket.replace(/[:=]+$/, "");
  const quoteStripped = colonStripped.replace(/^["'`\\]+|["'`\\]+$/g, "");
  const lower = quoteStripped.toLowerCase();
  if (SPECIAL_PREV_WORDS.has(lower) || SPECIAL_PREV_WORDS.has(quoteStripped)) return true;
  return isSecretKey(quoteStripped.replace(/^-+/, ""));
}

function lastDelimSegment(word: string): string {
  const stripped = word.replace(/[:="'\\`}\])]+$/, "");
  for (let i = stripped.length - 1; i >= 0; i--) {
    if (isRunDelim(stripped[i]!)) return stripped.slice(i + 1);
  }
  return stripped;
}

/**
 * Trims a trailing whitespace-delimited run that looks like the start of a secret cut mid-token:
 * - starts with a known token prefix, or a suffix after `= : , { [ ( " ' \` ; | & ? #` does;
 * - is a URL with credentials cut inside the password (same suffixes);
 * - is `key=value` or `key:value` (optionally quoted, closing quote before `:`/`=` allowed) where `isSecretKey(key)` is true;
 * - preceded by a secret flag/key (`isSecretKey` after stripping dashes/colons/equals) or Bearer/Basic/-p/-u/--user,
 *   including when separated by a spaced `:` or `=` or `:=`, and when that word is the last delimiter-separated segment
 *   (`Authorization:Bearer`, `x=Bearer`).
 * Otherwise returns `cut` unchanged. Linear in the length of `cut`.
 */
export function trimPartialSecret(cut: string): string {
  if (cut.length === 0 || /\s/.test(cut[cut.length - 1]!)) return cut;

  let runStart = cut.length - 1;
  while (runStart > 0 && !/\s/.test(cut[runStart - 1]!)) {
    runStart--;
  }
  const run = cut.slice(runStart);

  let wsStart = runStart;
  while (wsStart > 0 && /\s/.test(cut[wsStart - 1]!)) {
    wsStart--;
  }

  let prevStart = 0;
  let prevWord = "";
  if (wsStart > 0) {
    prevStart = wsStart - 1;
    while (prevStart > 0 && !/\s/.test(cut[prevStart - 1]!)) {
      prevStart--;
    }
    prevWord = cut.slice(prevStart, wsStart);

    if (SEPARATOR_WORDS.has(prevWord)) {
      let sepWsStart = prevStart;
      while (sepWsStart > 0 && /\s/.test(cut[sepWsStart - 1]!)) {
        sepWsStart--;
      }
      let sepWordStart = sepWsStart;
      while (sepWordStart > 0 && !/\s/.test(cut[sepWordStart - 1]!)) {
        sepWordStart--;
      }
      prevWord = cut.slice(sepWordStart, sepWsStart);
      prevStart = sepWordStart;
    }
  }

  let isPrevSecret = wordLooksSecret(prevWord) || wordLooksSecret(lastDelimSegment(prevWord));
  let dropFrom = wsStart;
  if (!isPrevSecret && /^["'`]/.test(prevWord) && prevStart > 0) {
    let beforeWs = prevStart;
    while (beforeWs > 0 && /\s/.test(cut[beforeWs - 1]!)) beforeWs--;
    let beforeStart = beforeWs;
    while (beforeStart > 0 && !/\s/.test(cut[beforeStart - 1]!)) beforeStart--;
    let beforeWord = cut.slice(beforeStart, beforeWs);
    if (SEPARATOR_WORDS.has(beforeWord)) {
      let sepWs = beforeStart;
      while (sepWs > 0 && /\s/.test(cut[sepWs - 1]!)) sepWs--;
      let sepStart = sepWs;
      while (sepStart > 0 && !/\s/.test(cut[sepStart - 1]!)) sepStart--;
      beforeWord = cut.slice(sepStart, sepWs);
    }
    if (wordLooksSecret(beforeWord) || wordLooksSecret(lastDelimSegment(beforeWord))) {
      isPrevSecret = true;
      dropFrom = prevStart;
    }
  }

  if (trailingRunLooksSecret(run) || isPrevSecret) {
    return cut.slice(0, dropFrom);
  }
  return cut;
}

/**
 * Cuts log-derived text to at most `max` characters for display, ellipsis included. A cut that lands inside
 * a token must not leave a secret prefix that later redaction no longer recognises, so the cut ends on the
 * last whitespace of its final `wordWindow` (20) characters when there is one, then passes through `trimPartialSecret`.
 * A cut that still lands inside a token drops a trailing run of 8+ token characters
 * (`[A-Za-z0-9_+\-/=.~%]`), unless that run has fewer than 4 distinct characters.
 * Text that already fits is returned unchanged.
 */
export function cutForDisplay(s: string, max: number, ellipsis = "…", wordWindow = 20): string {
  if (s.length <= max) return s;
  const keep = Math.max(0, max - ellipsis.length);
  let cut = s.slice(0, keep);
  if (keep < s.length && !/\s/.test(s[keep]!)) {
    const from = Math.max(0, keep - wordWindow);
    for (let i = cut.length - 1; i >= from; i--) {
      if (/\s/.test(cut[i]!)) {
        if (i > 0) cut = cut.slice(0, i);
        break;
      }
    }
  }
  const trimmed = trimPartialSecret(cut);
  const midToken =
    trimmed.length === cut.length &&
    cut.length > 0 &&
    cut.length < s.length &&
    !/\s/.test(s[cut.length]!) &&
    !/\s/.test(cut[cut.length - 1]!);
  cut = (midToken ? dropTokenTail(trimmed) : trimmed).trimEnd();
  return cut === "" ? "" : cut + ellipsis;
}

const TOKEN_BODY = /[A-Za-z0-9_+\-/=.~%]/;

/**
 * Stored and step-target cut of a file path. A mid-segment cut drops back to the last `/`
 * with no entropy threshold. A non-empty input over `max` is never `""`; if no `/` survives,
 * the result is `[long-path]`. Inputs that already fit, and `""`, are unchanged.
 */
export function cutPath(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const slash = cut.lastIndexOf("/");
  if (slash >= 0) return cut.slice(0, slash + 1);
  return "[long-path]";
}

/** `s` without a trailing run of 8+ token-body characters, unless the run has fewer than 4 distinct characters. */
function dropTokenTail(s: string): string {
  let i = s.length;
  while (i > 0 && TOKEN_BODY.test(s[i - 1]!)) i--;
  if (s.length - i < 8) return s;
  const distinct = new Set<string>();
  for (let j = i; j < s.length && distinct.size < 4; j++) distinct.add(s[j]!);
  return distinct.size < 4 ? s : s.slice(0, i);
}

/**
 * A value that names a secret instead of holding it: `${NAME}` or `$(cmd` (also cut before the closing), `$NAME`,
 * `%NAME%`, `%s` / `%(name)s`, `<<EOF`, `<(cmd`, and an angle-bracket placeholder of words (`<your-api-key>`,
 * `<PASSWORD>`). A leading `$`, `%` or `<` alone is not enough: `$uper$ecret99`, `%21Xk9pQ2vLm8nR4tZ` and
 * `<k3y-9fA2xQ>` are literals, so each form is matched whole.
 */
const REFERENCE = /^(?:\$[{(]|\$[A-Za-z_][A-Za-z0-9_]*$|%[A-Z_][A-Z0-9_]*%$|%(?:[sd]|\([A-Za-z_]\w*\)s)$|<<|<\(|<[A-Za-z][A-Za-z _.-]*>?$|<[A-Z][A-Z0-9_]*>$)/;

function isReference(v: string): boolean {
  return REFERENCE.test(v);
}

/**
 * One dotted segment that looks random (a token body): at least 12 characters, both letter cases, and digits
 * between letters. An identifier that ends in a number (`PasswordMaxLength256`) has no digit before a letter.
 */
function isRandomSegment(seg: string): boolean {
  return seg.length >= 12 && /[a-z]/.test(seg) && /[A-Z]/.test(seg) && /[A-Za-z]\d+[A-Za-z]/.test(seg);
}

/** Values that are references, types or masks rather than literals. A secret-like key disables the UUID and quoted-prose exemptions. */
function isNonLiteral(v: string, quoted: boolean, secretContext = false): boolean {
  if (isPlaceholder(v)) return true;
  if (!secretContext && UUID_VALUE.test(v)) return true;
  if (VALUE_STOPLIST.has(v.toLowerCase())) return true;
  if (/^[*x\u2022.]+$/i.test(v)) return true;
  if (isReference(v)) return true;
  if (/^(?:\{\{|\{|\()/.test(v)) return true;
  if (quoted && !secretContext) return /\s/.test(v) && v.length > 40;
  if (/[([{]/.test(v)) return true;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)) return !(secretContext && v.split(".").some(isRandomSegment));
  if (/^[A-Z][A-Z_]*_[A-Z_]*$/.test(v)) return true;
  return false;
}

/**
 * Quoted value under a secret key (`redactAssign`). A value with `(`, `[` or `{` is code only when it is, as a whole,
 * a redaction marker, a `<...>` placeholder, `${VAR}` or one `{{ }}` template with a brace-free body. Other values are
 * redacted (`"{{abc"`, `"${VAR}secret"`). Values without brackets follow `isNonLiteral`.
 */
const WHOLE_REDACTION_MARKER = /^\[redacted(?::[A-Za-z0-9_-]+)?\]$/;
const QUOTED_BRACKET_EXEMPT = /^(?:<[^<>]*>|\$\{[A-Za-z_][\w.-]*\}|\{\{[^{}]*\}\})$/;

function isNonLiteralQuotedSecret(v: string): boolean {
  if (!/[([{]/.test(v)) return isNonLiteral(v, true, true);
  return WHOLE_REDACTION_MARKER.test(v) || QUOTED_BRACKET_EXEMPT.test(v);
}

/**
 * A value that belongs to a harmless key can itself hold an assignment (`cmd = "PASSWORD=..."`); the outer match has
 * consumed it, so the inner text is scanned again here (a quoted value is at most 4096 pieces, so this stays cheap).
 */
function redactInner(g: Groups, st: State): string | null {
  const q = g[4] !== undefined ? '"' : g[5] !== undefined ? "'" : "";
  const v = (g[4] ?? g[5] ?? g[6]) as string;
  if (!v.includes("=") && !v.includes(":")) return null;
  const inner: State = { count: 0 };
  const r = redactAssignRegions(v, inner);
  if (inner.count === 0) return null;
  st.count += inner.count - 1; // the caller counts the replacement itself once
  return `${g[1]}${g[2]}${g[1]}${g[3]}${q}${r}${q}`;
}

function redactAssign(g: Groups, st: State): string | null {
  const ident = g[2] as string;
  if (!isSecretKey(ident)) return redactInner(g, st);
  const k = ident.toLowerCase().replace(/^-+/, "");
  const rawVal = (g[4] ?? g[5] ?? g[6]) as string;
  if (k === "pwd" && /^[.~/]/.test(rawVal)) return null;
  const q = g[1] as string;
  const head = q + ident + q + (g[3] as string);
  if (g[4] !== undefined) return isNonLiteralQuotedSecret(g[4]) || g[4].length < 3 ? null : `${head}"${ph("secret")}"`;
  if (g[5] !== undefined) return isNonLiteralQuotedSecret(g[5]) || g[5].length < 3 ? null : `${head}'${ph("secret")}'`;
  const v = g[6] as string;
  const sep = g[3] as string;
  const kClean = k.replace(/-/g, "");
  const isPassLike =
    kClean.includes("password") ||
    kClean.includes("passwd") ||
    kClean.includes("passphrase") ||
    kClean === "pass" ||
    kClean === "pwd" ||
    kClean === "secret";
  const minLen = sep.includes("=") ? 3 : isPassLike ? 3 : 4;
  // Beyond the former scan cap, the heuristic exemptions can expose an entire long literal.
  if (v.length < minLen || (v.length <= UNQUOTED_VALUE_CAP && isNonLiteral(v, false, true))) return null;
  return head + ph("secret");
}

type QuotedScan = { end: number; value: string; closed: boolean };

/** Quote at `quoteAt` opens another secret assignment whose value is at least three pieces. Returns that key's index. */
function secretOpenerKeyStart(text: string, quoteAt: number): number | null {
  let i = quoteAt;
  let spaces = 0;
  while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t") && spaces < 8) {
    i--;
    spaces++;
  }
  if (i >= 2 && text.startsWith(":=", i - 2)) i -= 2;
  else if (i >= 1 && (text[i - 1] === "=" || text[i - 1] === ":")) i -= 1;
  else return null;
  spaces = 0;
  while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t") && spaces < 3) {
    i--;
    spaces++;
  }
  const identEnd = i;
  let s = i;
  while (s > 0 && /[A-Za-z0-9_.-]/.test(text[s - 1]!)) s--;
  const matched = /-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60}$/.exec(text.slice(s, identEnd));
  if (matched === null) return null;
  const ident = matched[0];
  const identStart = identEnd - ident.length;
  if (identStart > 0 && /[A-Za-z0-9_.-]/.test(text[identStart - 1]!)) return null;
  if (!isSecretKey(ident)) return null;
  let j = quoteAt + 1;
  let pieces = 0;
  while (j < text.length && pieces < 3) {
    const c = text[j]!;
    if (c === "\n" || c === "\r" || c === '"' || c === "'") return null;
    if (pieces === 0 && (c === " " || c === "\t")) return null;
    if (c === "\\") {
      if (j + 1 >= text.length || text[j + 1] === "\n" || text[j + 1] === "\r") return null;
      j += 2;
    } else {
      j++;
    }
    pieces++;
  }
  return pieces >= 3 ? identStart : null;
}

/** Value starts with a Windows drive (`C:\`) and this backslash-quote is followed by whitespace or end of line. */
function driveQuoteCloses(text: string, start: number, slash: number): boolean {
  if (slash < start + 2 || text[start + 1] !== ":" || text[start + 2] !== "\\") return false;
  const c0 = text.charCodeAt(start);
  if (!((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122))) return false;
  const after = slash + 2;
  if (after >= text.length) return true;
  const c = text[after]!;
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/**
 * Scan one quoted value starting at the opening quote. Secret values treat a backslash as an escape, have no
 * length cap, and stop before a later secret assignment so that assignment keeps its own quote. A drive-path
 * value does not treat `\"` as an escape when that quote is followed by whitespace or the end of the line.
 * A harmless value past QUOTED_CAP does not match.
 */
function scanQuoted(text: string, open: number, quote: string, escapes: boolean): QuotedScan | "over" | null {
  const n = text.length;
  const start = open + 1;
  let j = start;
  let pieces = 0;
  while (j < n) {
    const c = text[j]!;
    if (c === "\n" || c === "\r") {
      return j === start ? null : { end: j, value: text.slice(start, j), closed: false };
    }
    if (escapes && c === "\\") {
      if (j + 1 < n && text[j + 1] === quote && driveQuoteCloses(text, start, j)) {
        j++;
        pieces++;
        continue;
      }
      if (j + 1 >= n || text[j + 1] === "\n" || text[j + 1] === "\r") {
        return { end: j + 1, value: text.slice(start, j + 1), closed: false };
      }
      j += 2;
      pieces++;
      continue;
    }
    if (c === quote) {
      if (escapes) {
        const keyAt = secretOpenerKeyStart(text, j);
        if (keyAt !== null && keyAt >= start) return { end: keyAt, value: text.slice(start, keyAt), closed: false };
      }
      return { end: j + 1, value: text.slice(start, j), closed: true };
    }
    if (!escapes && pieces >= QUOTED_CAP) return "over";
    j++;
    pieces++;
  }
  return j === start ? null : { end: j, value: text.slice(start, j), closed: false };
}

/**
 * Old close-on-first-quote output glues the real tail on: `password="[redacted:secret]"def ghi"`. Drop that tail.
 * One piece is a glued word run that ends in the next closing quote of the same kind, bounded like a value scan:
 * no newline, no `=` or `:`, at most 300 characters. Pieces repeat in junk such as `def"ghi jkl"` and `x\\"x\\"...`
 * (also once decoding has flattened the escapes to `x"x"x...`), so consume the whole chain of glued pieces in one
 * call: after a piece ends in the quote, continue while the next character is again a glued word, and stop when a
 * piece does not end in the quote (at a stop character, past the 300 limit or at the end). The per-pass rules are
 * unchanged; what changed is the pace. Eating one piece per pass hit `MAX_ROUNDS` on a long chain, so the result
 * depended on the call count, and leaving the rest of the chain kept text visible that the pre-`redact-long-escaped`
 * output hid. Redaction fails closed toward hiding, so the chain is removed.
 */
const TAIL_WORD = /[A-Za-z0-9_]/;

function leakedTailEnd(text: string, end: number, quote: string): number {
  if (end >= text.length) return end;
  // Only a word glued to the closing quote is a tail; `}, "name"` after a value is ordinary structure.
  if (!TAIL_WORD.test(text[end]!)) return end;
  let eaten = end;
  for (;;) {
    let i = eaten;
    let found = -1;
    while (i < text.length && i - eaten <= 300) {
      const c = text[i]!;
      if (c === "\n" || c === "\r" || c === "=" || c === ":") break;
      if (c === quote) {
        found = i;
        break;
      }
      i++;
    }
    if (found < 0) return eaten;
    eaten = found + 1;
    // Chain on: the next character must again be a glued word for the chain to continue.
    if (eaten >= text.length || !TAIL_WORD.test(text[eaten]!)) return eaten;
  }
}

function openQuotedSecret(ident: string, keyQ: string, sep: string, value: string, quote: string): string | null {
  const k = ident.toLowerCase().replace(/^-+/, "");
  if (k === "pwd" && /^[.~/]/.test(value)) return null;
  if (value.length < 3 || isNonLiteral(value, true, true)) return null;
  return `${keyQ}${ident}${keyQ}${sep}${quote}${ph("secret")}`;
}

/** Unquoted assignments share delimiters. A semicolon followed by a non-space character stays in the value. */
function scanUnquotedValue(text: string, start: number, secret: boolean): string | undefined {
  if (!secret) {
    UNQUOTED_ORDINARY.lastIndex = start;
    return UNQUOTED_ORDINARY.exec(text)?.[0];
  }
  UNQUOTED_DELIMITER.lastIndex = start;
  let end = text.length;
  for (let stop = UNQUOTED_DELIMITER.exec(text); stop !== null; stop = UNQUOTED_DELIMITER.exec(text)) {
    if (stop[0] === ";" && /\S/.test(text.charAt(stop.index + 1))) continue;
    end = stop.index;
    break;
  }
  return end - start >= 3 ? text.slice(start, end) : undefined;
}

/**
 * One left-to-right pass over assignments. Escapes apply only when the key is secret; harmless values close on
 * the next quote and are scanned again for an assignment inside them.
 */
const BLOCK_INDICATOR = /^[|>](?:[+-][1-9]?|[1-9][+-]?)$/;

function redactAssignRegions(text: string, st: State): string {
  if (!text.includes("=") && !text.includes(":")) return text;
  const head = new RegExp(ASSIGN_HEAD_SRC, "gi");
  let out = "";
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = head.exec(text)) !== null) {
    const keyQ = m[1]!;
    const ident = m[2]!;
    const sep = m[3]!;
    const at = m.index + m[0].length;
    const secret = isSecretKey(ident);
    if (at < text.length && (text[at] === '"' || text[at] === "'")) {
      const quote = text[at]!;
      const scanned = scanQuoted(text, at, quote, secret);
      if (scanned === "over" || scanned === null) {
        // The opening quote did not yield a value. Continue after it; restarting at the key is quadratic on a long line.
        head.lastIndex = at + 1;
        continue;
      }
      const advance = Math.max(scanned.end, m.index + 1);
      const marker = secret && scanned.closed ? WHOLE_REDACTION_MARKER.test(scanned.value) : isPlaceholder(scanned.value);
      if (marker) {
        const end = scanned.closed ? leakedTailEnd(text, scanned.end, quote) : scanned.end;
        if (end !== scanned.end) {
          out += text.slice(from, scanned.end);
          from = end;
          st.count++;
        }
        head.lastIndex = end === scanned.end ? advance : end;
        continue;
      }
      if (!secret) {
        if (scanned.value.includes("=") || scanned.value.includes(":")) {
          const inner: State = { count: 0 };
          const innerText = redactAssignRegions(scanned.value, inner);
          if (inner.count > 0) {
            const closer = scanned.closed ? quote : "";
            out += text.slice(from, at + 1) + innerText + closer;
            from = scanned.end;
            st.count += inner.count;
          }
        }
        // Resume at the closing quote so it can serve as the opening quote of the next key.
        head.lastIndex = scanned.closed ? scanned.end - 1 : advance;
        continue;
      }
      const g: Groups = ["", keyQ, ident, sep, quote === '"' ? scanned.value : undefined, quote === "'" ? scanned.value : undefined, undefined];
      const repl = scanned.closed ? redactAssign(g, st) : openQuotedSecret(ident, keyQ, sep, scanned.value, quote);
      if (repl === null) {
        head.lastIndex = advance;
        continue;
      }
      out += text.slice(from, m.index) + repl;
      from = scanned.end;
      st.count++;
      head.lastIndex = advance;
      continue;
    }
    const value = scanUnquotedValue(text, at, secret);
    if (value === undefined) continue;
    if (BLOCK_INDICATOR.test(value)) {
      head.lastIndex = at + value.length;
      continue;
    }
    const g: Groups = ["", keyQ, ident, sep, undefined, undefined, value];
    const repl = redactAssign(g, st);
    const end = at + value.length;
    if (repl === null) {
      head.lastIndex = end;
      continue;
    }
    out += text.slice(from, m.index) + repl;
    from = end;
    st.count++;
    head.lastIndex = end;
  }
  return from === 0 ? text : out + text.slice(from);
}

const STRICT_VALUE_CHARS = /^[A-Za-z0-9_+/=.~!@#$%^&*-]+$/;
const STRICT_B64_CHARS = /^[A-Za-z0-9_+/=]+$/;

function hasEqualsOnlyAtEnd(word: string): boolean {
  const eq = word.indexOf("=");
  if (eq === -1) return true;
  if (eq === 0) return false;
  for (let i = eq; i < word.length; i++) {
    if (word[i] !== "=") return false;
  }
  return true;
}

function isStrictValue(word: string): boolean {
  if (word.length < 8) return false;
  if (!STRICT_VALUE_CHARS.test(word)) return false;
  if (!hasEqualsOnlyAtEnd(word)) return false;
  if (isPlaceholder(word)) return false;

  const hasDigit = /\d/.test(word);
  const hasLower = /[a-z]/.test(word);
  const hasUpper = /[A-Z]/.test(word);

  if (hasDigit && hasLower && hasUpper) return true;
  if (word.length >= 16 && STRICT_B64_CHARS.test(word) && hasDigit && (hasLower || hasUpper)) return true;
  return false;
}

/** A table column whose key is a password word: the five words, any case, `_`/`-` allowed between their parts. */
const PASSWORD_KEY = /^(?:pass(?:[_-]?(?:word|wd|phrase))?|pwd)$/i;
/** A password value of only letters and digits. */
const PASSWORD_PLAIN_VALUE = /^[A-Za-z0-9]{8,}$/;
/** An SQL type annotation such as `varchar255` or `string64`, not a literal. */
const PASSWORD_SQL_TYPE = /^(?:var)?char\d+$|^n?varchar\d+$|^string\d+$|^u?int\d+$|^float\d+$|^bytes?\d+$|^text\d+$/i;
/** A hash or key-derivation name such as `bcrypt12`, `sha256sum` or `argon2id`, which describes a password column. */
const PASSWORD_HASH_NAME = /^(?:bcrypt|scrypt|argon2(?:id|i|d)?|pbkdf2|sha\d*|md5|blake2[bs]?)[a-z0-9]*$/i;

function isPasswordKey(key: string): boolean {
  return PASSWORD_KEY.test(key);
}

/**
 * A short one-case password-cell value: at least eight characters of only `A-Za-z0-9` with at least one digit and
 * one letter, not an SQL type annotation. Only checked for password keys; every other column keeps `isStrictValue`.
 */
function isPasswordValue(v: string): boolean {
  return PASSWORD_PLAIN_VALUE.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v) && !PASSWORD_SQL_TYPE.test(v) && !PASSWORD_HASH_NAME.test(v);
}

/** A YAML list line: `-` then a space or the end of the line. */
const LIST_LINE = /^[ \t]*[-*]([ \t]|$)/;
/** A dash item glued to its value (`-value`): not a list line by itself, but an item of an open list. */
const GLUED_ITEM = /^[ \t]*-[^\s-]/;

/** Visual indent of a line, with a tab advancing to the next multiple of 4. */
function indentCols(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}
/** A plural `tokens` key, which is not a secret key by itself: its list counts only when the items look like secrets. */
const TOKENS_KEY = /(?:^|[_.-])tokens$/i;

function isTokenListValue(v: string): boolean {
  return isStrictValue(v) || (v.length >= 8 && hasTokenPrefixAt(v, 0));
}

/** Last word is pass/password/passwd/passphrase/pwd, optional plural `s` (`DB_PASSWORDS`, `userPassword`, `sshPass`). */
const PASSWORD_LIKE_KEY = /(?:pass[_-]?(?:word|wd|phrase)|pwd|(?:^|[_.-])pass)s?$/i;
const CAMEL_PASS_KEY = /[a-z0-9]Pass$/;
const SHORT_MIXED_LIST = /^[A-Za-z0-9!@#$%^&*+=~]+$/;

interface ListKeyInfo {
  kind: "secret" | "tokens";
  passwordLike: boolean;
  pwdPath: boolean;
}

function listKeyKind(ident: string): ListKeyInfo | null {
  const stripped = ident.replace(/^-+/, "");
  if (isSecretKey(ident)) {
    return {
      kind: "secret",
      passwordLike: PASSWORD_LIKE_KEY.test(stripped) || CAMEL_PASS_KEY.test(stripped),
      pwdPath: stripped.toLowerCase() === "pwd",
    };
  }
  if (TOKENS_KEY.test(ident)) return { kind: "tokens", passwordLike: false, pwdPath: false };
  return null;
}

/** Block `-` items use the item rule without the quoted-word and `pwd` path clauses. */
const BLOCK_ITEM: ListKeyInfo = { kind: "secret", passwordLike: false, pwdPath: false };

function isShortMixedListValue(v: string): boolean {
  if (v.length < 4 || !SHORT_MIXED_LIST.test(v)) return false;
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return false;
  return !isReference(v) && !PASSWORD_SQL_TYPE.test(v) && !PASSWORD_HASH_NAME.test(v);
}

function hideListItem(value: string, info: ListKeyInfo, quotedDirect: boolean): boolean {
  if (value === "" || isPlaceholder(value) || WHOLE_REDACTION_MARKER.test(value)) return false;
  if (info.pwdPath && /^[.~/]/.test(value)) return false;
  if (info.kind === "tokens") return isTokenListValue(value);
  if (quotedDirect && info.passwordLike && value.length >= 3 && !isNonLiteralQuotedSecret(value)) return true;
  if (isStrictValue(value) || (value.length >= 8 && hasTokenPrefixAt(value, 0))) return true;
  return isShortMixedListValue(value);
}

/** The left side of a `[`: a key with optional (also escaped) quotes, `:`, `=` or `:=`, at most one line break. */
const LIST_HEAD = /(?<![A-Za-z0-9_.-])((?:\\{0,32}["'`])?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\1[ \t]{0,3}(?::=|[:=])[ \t]{0,8}(?:(?:\r\n|\n|\r)[ \t]{0,8})?$/;
const LIST_MARKER = /\[redacted(?::[A-Za-z0-9_-]+)?\]/y;
/** A run without whitespace, quotes, commas and brackets; `:` and `=` end it, except `=` padding at its end. */
const LIST_BARE = /(?:[^\s"'`,[\]{}():=\\]+|(?<!\\)\\+(?=[^\s\\"'`,[\]{}():=nrt])|(?<!=)=+(?=[\s"'`,[\]{}()\\]|$))+/y;
/** Literal `\n`, `\r` and `\t` count as whitespace. */
const LIST_KEY_NEXT = /(?:[ \t]|\\+[nrt])*[:=]/y;
const LIST_ITEM_END = /(?:[ \t]|\\+[nrt])*(?=[,\]\r\n#]|\/[/*]|$)/y;
/** Blanks and whole comments, up to the next thing on a later line. */
const LIST_SKIP = /(?:\s|(?:#|\/\/)[^\r\n]*(?![^\r\n])|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*/y;
// The same without block comments, for text with no `*/` ahead: an unclosed one would be searched to the end each time.
const LIST_SKIP_LINE = /(?:\s|(?:#|\/\/)[^\r\n]*(?![^\r\n]))*/y;

function listHead(text: string, bracketAt: number): ListKeyInfo | null {
  let k = bracketAt;
  while (k > 0 && bracketAt - k < 20 && /\s/.test(text[k - 1]!)) k--;
  if (text[k - 1] !== ":" && text[k - 1] !== "=") return null;
  const m = LIST_HEAD.exec(text.slice(Math.max(0, bracketAt - 256), bracketAt));
  if (m === null) return null;
  // `\npasswords:` in a string: the `n` belongs to the escape, not to the key.
  const escape = m[1] === "" && text[bracketAt - m[0].length - 1] === "\\" && /^[nrt]/.test(m[2]!);
  return listKeyKind(escape ? m[2]!.slice(1) : m[2]!);
}

/** A quoted run whose quote carries `depth` backslashes; it closes at the same depth, on the same line. */
function listQuoteRun(text: string, from: number, quote: string, depth: number): { end: number; next: number; closed: boolean } {
  let j = from;
  for (; j < text.length && text[j] !== "\n" && text[j] !== "\r"; j++) {
    if (text[j] !== quote) continue;
    let b = 0;
    while (j - b > from && text[j - 1 - b] === "\\") b++;
    if (b % (2 * depth + 2) === depth) return { end: j - depth, next: j + 1, closed: true };
    // A quote of an enclosing level ends the run.
    if (b < depth) {
      j -= b;
      break;
    }
  }
  let end = j;
  while (end > from && text[end - 1] === "\\") end--;
  return { end, next: j, closed: false };
}

type Span = [start: number, end: number];

/** A bare member access names a value (`process.env.API_KEY_1`), as for a scalar. */
function isListReference(v: string): boolean {
  return /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(v) && !v.split(".").some(isRandomSegment);
}

/** `${NAME}` is one token. */
const LIST_VARIABLE = /\$\{[A-Za-z_][\w.]*\}/y;
/** The text before the quote of a subscript: `os.environ["`, `row["`. */
const LIST_SUBSCRIPT = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\[$/;

/** The block-list items under a secret key, read as `redactNextLine` reads them; only what the item rule accepts. */
function blockItemSpans(text: string): Span[] {
  const spans: Span[] = [];
  const head = /(?<![A-Za-z0-9_.-])(["']?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\1[ \t]*[:=][ \t]*(?:(""|'')[ \t]*)?(?=\r?\n)/g;
  let m: RegExpExecArray | null;
  while ((m = head.exec(text)) !== null) {
    const ident = m[2]!;
    const isSec = isSecretKey(ident);
    const tokensKey = !isSec && !/authorization$/i.test(ident) && TOKENS_KEY.test(ident) && /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, m.index - 80), m.index));
    if (!(isSec || tokensKey) || (m[3] !== undefined && !isSec)) continue;
    let pos = text.indexOf("\n", m.index + m[0].length) + 1;
    let indent = -1;
    while (pos > 0 && pos < text.length) {
      let end = pos;
      while (end < text.length && text[end] !== "\r" && text[end] !== "\n") end++;
      const line = text.slice(pos, end);
      if (indent < 0) {
        if (!LIST_LINE.test(line)) break;
        indent = indentCols(line);
      } else if (!(LIST_LINE.test(line) || GLUED_ITEM.test(line)) || indentCols(line) < indent) break;
      // An item that is itself a key with an empty value is left to the next head.
      if (/[:=][ \t]*(?:""|'')?[ \t]*$/.test(line) && LIST_LINE.test(line)) {
        head.lastIndex = pos;
        break;
      }
      head.lastIndex = end;
      // No item matches a line with U+2028 or U+2029; testing one would take quadratic time.
      const item = /[\u2028\u2029]/.test(line) ? null : /^([ \t]*[-*][ \t]+|[ \t]*-)(\S+)([ \t]*(?:#.*)?)$/.exec(line);
      if (item !== null) {
        const [, prefix, word] = item as unknown as [string, string, string];
        const quoted = word.length >= 2 && (word[0] === '"' || word[0] === "'") && word[word.length - 1] === word[0];
        const value = quoted ? word.slice(1, -1) : word;
        const glued = !/[ \t]$/.test(prefix);
        const hidden = tokensKey ? isTokenListValue(value) : hideListItem(value, BLOCK_ITEM, false) && (quoted || !isListReference(value));
        if (hidden && (!glued || (!quoted && !word.startsWith("-")))) {
          const start = pos + prefix.length + (quoted ? 1 : 0);
          spans.push([start, start + value.length]);
        }
      }
      pos = text[end] === "\r" ? end + 1 : end;
      if (text[pos] !== "\n") break;
      pos++;
    }
  }
  return spans;
}

/**
 * Flow lists and JSON arrays after a secret or `tokens` key, as a token scan that parses no language: every token
 * between the head and the end of its list is tested. One forward loop; only values are reported.
 */
function flowItemSpans(text: string, flattened: boolean): Span[] {
  const spans: Span[] = [];
  const stack: ListKeyInfo[] = [];
  let i = 0;
  // Quoted text being entered: where it closes, the length of its closer and the list depth outside it.
  let limit = -1;
  let closer = 0;
  let base = 0;
  // The comment being read: where it closes, the list depth and the `direct` state before it.
  let comment: "" | "line" | "block" = "";
  let commentEnd = Infinity;
  let commentBase = 0;
  let saved = false;
  let nextClose = -1;
  /** The token before is `[`, `,`, a tag or an anchor. */
  let direct = false;
  let ternary = false;
  /** The last character of the current line outside comments. */
  let tail = "";
  /** Where the last literal `\n`, `\r` or `\t` ended: a token may start there. */
  let escapeEnd = -1;
  // The last skip over blanks and comments: a line break inside it ends at the same place, so it is not read again.
  let skipFrom = 0;
  let skipTo = 0;
  const lastClose = text.lastIndexOf("*/");
  /** From here on a line comment has no end (flattened text, no literal line break ahead), so a `]` in it closes the list. */
  const endless = flattened && !/[\r\n]/.test(text) ? Math.max(text.lastIndexOf("\\n"), text.lastIndexOf("\\r"), text.lastIndexOf("\\t")) : Infinity;
  const goesOn = (nl: number): boolean => {
    if (nl < skipFrom || nl >= skipTo) {
      const skip = nl < lastClose ? LIST_SKIP : LIST_SKIP_LINE;
      at(skip, nl);
      skipFrom = nl;
      skipTo = skip.lastIndex;
    }
    return skipTo < text.length && "])},".includes(text[skipTo]!);
  };
  const at = (re: RegExp, pos: number): boolean => {
    re.lastIndex = pos;
    return re.test(text);
  };
  const endComment = (): void => {
    stack.length = Math.min(stack.length, commentBase);
    comment = "";
    commentEnd = Infinity;
    direct = saved;
  };
  const check = (start: number, end: number, after: number, quoted: boolean): void => {
    if (!ternary && at(LIST_KEY_NEXT, after)) return;
    const value = text.slice(start, end);
    if (!quoted && isListReference(value)) return;
    if (hideListItem(value, stack[stack.length - 1]!, quoted && direct && at(LIST_ITEM_END, after))) spans.push([start, end]);
  };

  while (i < text.length) {
    if (stack.length === 0) {
      i = text.indexOf("[", i);
      if (i < 0) break;
      limit = -1;
      comment = "";
      commentEnd = Infinity;
    }
    if (limit >= 0 && i >= limit) {
      stack.length = Math.min(stack.length, base);
      i = limit + closer;
      limit = -1;
      direct = false;
      continue;
    }
    if (i >= commentEnd) {
      i = commentEnd + 2;
      endComment();
      continue;
    }
    const c = text[i]!;
    if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) {
      // Entered quoted text never crosses a line: `limit` was handled above.
      if (comment === "line") endComment();
      if (comment === "" && tail !== "" && !",[{(:=+|".includes(tail) && !goesOn(i)) stack.length = 0;
      tail = "";
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    let slashes = 0;
    while (text[i + slashes] === "\\") slashes++;
    const next = text[i + slashes]!;
    if (slashes > 0 && (next === "n" || next === "r" || next === "t")) {
      if (comment === "line") endComment();
      i += slashes + 1;
      escapeEnd = i;
      continue;
    }
    const tokenStart = i === 0 || i === escapeEnd || /[\s[({,:=+>!]/.test(text[i - 1]!);
    if (comment === "" && limit < 0 && (i === 0 || i === escapeEnd || /[\s[,]/.test(text[i - 1]!))) {
      const slash = c === "/" ? text[i + 1] : "";
      // Cached, so the search stays linear; "no closer" becomes a position past the text.
      if (slash === "*" && nextClose < i + 2) nextClose = text.indexOf("*/", i + 2) >>> 0;
      if ((c === "#" && (i === 0 || i === escapeEnd || /\s/.test(text[i - 1]!))) || slash === "/" || (slash === "*" && nextClose < text.length)) {
        comment = slash === "*" ? "block" : "line";
        commentEnd = slash === "*" ? nextClose : Infinity;
        commentBase = stack.length;
        saved = direct;
        // `#` may start a value, so it stays part of the first token.
        if (c !== "#") {
          i += 2;
          continue;
        }
      }
    }
    let end = i + 1;
    if (at(LIST_MARKER, i)) {
      end = LIST_MARKER.lastIndex;
      direct = false;
    } else if (c === "$" && at(LIST_VARIABLE, i)) {
      end = LIST_VARIABLE.lastIndex;
      direct = false;
    } else if (c === "[") {
      const info = listHead(text, i) ?? stack[stack.length - 1];
      if (info) stack.push(info);
      direct = true;
    } else if (c === "]") {
      // A bracket inside quoted text or a comment does not close a list opened outside it.
      const closes = limit < 0 && comment === "line" && i > endless;
      if (stack.length > (limit >= 0 ? base : comment && !closes ? commentBase : 0)) stack.pop();
      // It closed a list from outside the comment, so the comment is over as well.
      if (closes && stack.length < commentBase) comment = "";
      direct = false;
    } else if ("{}(),".includes(c)) {
      direct = c === ",";
    } else if (tokenStart && slashes < 32 && (next === '"' || next === "'" || next === "`")) {
      const start = i + slashes + 1;
      const run = listQuoteRun(text, start, next, slashes);
      const value = text.slice(start, run.end);
      const info = stack[stack.length - 1]!;
      // A value with brackets is one token only as a direct password item (`"aB3(dE5)fG7"`).
      const whole =
        run.next <= Math.min(limit >= 0 ? limit : Infinity, commentEnd) &&
        !/\s|\\[nrt]/.test(value) &&
        (!/[[\](){}]/.test(value) || (direct && info.passwordLike && at(LIST_ITEM_END, run.next) && hideListItem(value, info, true)));
      if (whole) {
        // `os.environ["KEY1"]` names the value.
        if (!(text[run.next] === "]" && LIST_SUBSCRIPT.test(text.slice(Math.max(0, i - 100), i)))) check(start, run.end, run.next, true);
        end = run.next;
      } else {
        if (limit < 0) {
          limit = run.end;
          closer = run.closed ? run.next - run.end : 0;
          base = stack.length;
        }
        end = start;
      }
      direct = false;
    } else if (at(LIST_BARE, i)) {
      end = Math.min(LIST_BARE.lastIndex, commentEnd);
      // A YAML tag or anchor before a value keeps that value a direct item.
      if ((c === "!" || c === "&") && !at(LIST_ITEM_END, end)) direct = true;
      else {
        check(i, end, end, false);
        direct = false;
      }
    } else {
      end = i + Math.max(slashes, 1);
      direct = false;
    }
    ternary = text[end - 1] === "?";
    if (comment === "") tail = text[end - 1]!;
    i = end;
  }
  return spans;
}

/** What either list reader reports, in order and without overlaps. */
function listSpans(lines: string, flattened = false): Span[] {
  let end = 0;
  return [...blockItemSpans(lines), ...flowItemSpans(lines, flattened)]
    .sort((a, b) => a[0] - b[0])
    .filter(([from, to]) => from >= end && (end = to) > 0);
}

/** Replaces the spans, which are in order and do not overlap. */
function hideSpans(text: string, spans: Span[], st: State): string {
  let out = "";
  let from = 0;
  for (const [start, end] of spans) {
    out += text.slice(from, start) + ph("secret");
    from = end;
    st.count++;
  }
  return out + text.slice(from);
}

const MAX_UNALIGNED = 100;

/**
 * Flattening loses the line structure the readers need, so their spans in `lines` are carried by position into `flat`,
 * which is `collapseWs(lines)` after the rules: first through the collapse, then by aligning the literal pieces between
 * the markers of `flat` from left to right. A piece that does not align stays as the rules left it.
 */
function carriedSpans(lines: string, flat: string): Span[] {
  const spans = listSpans(lines);
  if (spans.length === 0) return [];
  const collapsed = collapseWs(lines);
  const gaps = lines.matchAll(/\s+/g);
  let gap = gaps.next();
  let removed = 0;
  const moved = spans.map(([start, end]): Span => {
    for (; !gap.done && gap.value.index < start; gap = gaps.next()) removed += gap.value[0].length - (gap.value.index === 0 ? 0 : 1);
    return [start - removed, end - removed];
  });

  const out: Span[] = [];
  const marker = new RegExp(LIST_MARKER.source, "g");
  let pieceAt = 0;
  let cursor = 0;
  let first = 0;
  // Each failed search reads to the end of the text, so their number is bounded.
  for (let unaligned = 0; pieceAt <= flat.length && unaligned < MAX_UNALIGNED; ) {
    const found = marker.exec(flat);
    const piece = flat.slice(pieceAt, found?.index ?? flat.length);
    const tail = collapsed.length - piece.length;
    const at = found === null && tail >= cursor && collapsed.endsWith(piece) ? tail : collapsed.indexOf(piece, cursor);
    if (piece !== "" && at >= 0) {
      cursor = at + piece.length;
      while (first < moved.length && moved[first]![1] <= at) first++;
      for (let k = first; k < moved.length && moved[k]![0] < cursor; k++) {
        out.push([pieceAt + Math.max(moved[k]![0], at) - at, pieceAt + Math.min(moved[k]![1], cursor) - at]);
      }
    } else if (piece !== "") unaligned++;
    if (found === null) break;
    pieceAt = marker.lastIndex;
  }
  return out;
}

/**
 * The list readers on finished text, so that they cannot take context away from a rule. When they change something,
 * `entry` (rules, then this step) runs on the result, until nothing changes; both only add redactions.
 * `done.broken` is the text with line breaks that `done.text` was flattened from.
 */
function redactFinishedLists(done: RedactResult & { broken?: string | undefined }, opts: RedactOptions, entry: (text: string, opts: RedactOptions) => RedactResult): RedactResult {
  const st: State = { count: 0 };
  let text = done.broken === undefined ? done.text : hideSpans(done.text, carriedSpans(done.broken, done.text), st);
  // `redactKeepBreaks` reads every line break as one, as its flattening does; the replacement is as long.
  text = hideSpans(text, listSpans(entry === redact ? text : normalizeBreaks(text), entry !== redact), st);
  if (text === done.text) return { text, count: done.count };
  const again = entry(text, opts);
  return { text: again.text, count: done.count + st.count + again.count };
}

function redactNextLine(text: string, st: State): string {
  // Every eligible line ends in its separator or a closing empty quote, plus optional horizontal whitespace.
  if (!text.includes("\n") || !/[:="'][ \t]*\r?\n/.test(text)) return text;
  const re = /(?<![A-Za-z0-9_.-])(["']?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\1([ \t]*[:=][ \t]*)(?:(""|'')[ \t]*)?(?=\r?\n)/gi;
  let out = "";
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const ident = m[2]!;
    const emptyQuotes = m[4];
    const isAuth = ident.toLowerCase() === "authorization" || ident.toLowerCase().endsWith("authorization");
    const isSec = isSecretKey(ident);
    // `tokens:` only when the key starts its line (a list after prose is not a secret list).
    const tokensKey = !isSec && !isAuth && TOKENS_KEY.test(ident) && /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, m.index - 80), m.index));
    if (!isAuth && !isSec && !tokensKey) {
      continue;
    }
    if (emptyQuotes !== undefined && !isSec) {
      continue;
    }
    const matchEnd = m.index + m[0].length;
    let nl = matchEnd;
    if (nl < text.length && text[nl] === "\r") nl++;
    if (nl >= text.length || text[nl] !== "\n") continue;
    const nextLineStart = nl + 1;
    if (nextLineStart >= text.length) break;

    let nextLineEnd = nextLineStart;
    while (nextLineEnd < text.length && text[nextLineEnd] !== "\r" && text[nextLineEnd] !== "\n") {
      nextLineEnd++;
    }
    const fullNextLine = text.slice(nextLineStart, nextLineEnd);
    const trimmed = fullNextLine.trim();
    if (trimmed === "") {
      re.lastIndex = nextLineStart;
      continue;
    }

    // List items, also under an empty value (`password: ""`, then `- value`): the empty quotes stay. Every consecutive
    // item at the same or a deeper indent is checked; a blank line, a de-indent or a non-list line ends the list.
    if (isSec || tokensKey) {
      if (LIST_LINE.test(fullNextLine)) {
        const baseIndent = indentCols(fullNextLine);
        let pos = nextLineStart;
        let end = nextLineEnd;
        let line = fullNextLine;
        for (;;) {
          const listMatch = /^([ \t]*[-*][ \t]+|[ \t]*-)(\S+)([ \t]*(?:#.*)?)$/.exec(line);
          // An item that is itself a key with an empty value is left to the outer rule.
          if (/[:=][ \t]*(?:""|'')?[ \t]*$/.test(line) && LIST_LINE.test(line)) {
            end = pos;
            break;
          }
          if (listMatch !== null) {
            const listPrefix = listMatch[1]!;
            const listWord = listMatch[2]!;
            const glued = !/[ \t]$/.test(listPrefix);
            // A quoted item `- "value"`: the inner value takes the list rule's test and is hidden alone, both quotes stay.
            const quote =
              listWord.length >= 2 && (listWord[0] === '"' || listWord[0] === "'") && listWord[listWord.length - 1] === listWord[0]
                ? listWord[0]!
                : null;
            const value = quote !== null ? listWord.slice(1, -1) : listWord;
            if ((tokensKey ? isTokenListValue(value) : isStrictValue(value)) && (!glued || (quote === null && !listWord.startsWith("-")))) {
              const replacedLine =
                (quote !== null ? `${listPrefix}${quote}${ph("secret")}${quote}` : `${listPrefix}${ph("secret")}`) + listMatch[3]!;
              out += text.slice(from, pos) + replacedLine;
              from = end;
              st.count++;
            }
          }
          let p = end;
          if (text[p] === "\r") p++;
          if (text[p] !== "\n") break;
          p++;
          if (p >= text.length) break;
          let e = p;
          while (e < text.length && text[e] !== "\r" && text[e] !== "\n") e++;
          const next = text.slice(p, e);
          if (!(LIST_LINE.test(next) || GLUED_ITEM.test(next)) || indentCols(next) < baseIndent) break;
          pos = p;
          end = e;
          line = next;
        }
        re.lastIndex = end;
        continue;
      }
      if (tokensKey) {
        re.lastIndex = nextLineStart;
        continue;
      }
    }

    if (emptyQuotes !== undefined) {
      if (/\s/.test(trimmed) || !isStrictValue(trimmed)) {
        re.lastIndex = nextLineStart;
        continue;
      }
      const indentLen = fullNextLine.length - fullNextLine.trimStart().length;
      const indent = fullNextLine.slice(0, indentLen);
      const replacedLine = `${indent}${ph("secret")}`;
      out += text.slice(from, nextLineStart) + replacedLine;
      from = nextLineEnd;
      st.count++;
      re.lastIndex = nextLineEnd;
      continue;
    }

    let schemePrefix = "";
    let token = trimmed;
    const schemeMatch = /^(Basic|Bearer)[ \t]+(\S+)$/i.exec(trimmed);
    if (schemeMatch !== null) {
      schemePrefix = trimmed.slice(0, trimmed.length - schemeMatch[2]!.length);
      token = schemeMatch[2]!;
    } else if (/\s/.test(trimmed)) {
      re.lastIndex = nextLineStart;
      continue;
    }

    // eslint-disable-next-line no-useless-escape -- `\[` and `\(` stay escaped so the classes are also correct with the `v` flag
    if (/^[=:{}\[\(<"'`]/.test(trimmed) || /^[=:{}\[\(<"'`]/.test(token)) {
      re.lastIndex = nextLineStart;
      continue;
    }
    if (trimmed.includes("~") || token.includes("~")) {
      re.lastIndex = nextLineStart;
      continue;
    }
    if (isPlaceholder(trimmed) || isPlaceholder(token)) {
      re.lastIndex = nextLineStart;
      continue;
    }
    if (token.length < 8) {
      re.lastIndex = nextLineStart;
      continue;
    }
    const hasDigit = /\d/.test(token);
    const hasUpperAndLower = /[A-Z]/.test(token) && /[a-z]/.test(token);
    if (!hasDigit && !hasUpperAndLower) {
      re.lastIndex = nextLineStart;
      continue;
    }

    const indentLen = fullNextLine.length - fullNextLine.trimStart().length;
    const indent = fullNextLine.slice(0, indentLen);
    const kind = isAuth ? "auth-header" : "secret";
    const replacedLine = `${indent}${schemePrefix}${ph(kind)}`;

    out += text.slice(from, nextLineStart) + replacedLine;
    from = nextLineEnd;
    st.count++;
    re.lastIndex = nextLineEnd;
  }
  return from === 0 ? text : out + text.slice(from);
}

const STRUCTURE_LINE = /^[ \t]*(?:#|```|~~~|---[ \t]*$|\.\.\.[ \t]*$|[}\]][ \t,]*$|-(?:[ \t]|$)|(?:-[ \t]+)*["']?[A-Za-z_][A-Za-z0-9_.-]*["']?[ \t]*:(?:[ \t]|$))/;
// eslint-disable-next-line no-useless-escape -- `\[` stays escaped so the class is also correct with the `v` flag
const YAML_COLLECTION_START = /^(?:[\[{]|-(?:[ \t]|$)|["']?[A-Za-z_][A-Za-z0-9_.-]*["']?[ \t]*:(?:[ \t]|$))/;
const PLAIN_SCALAR_KEY = /^([ \t]*(?:-[ \t]+)*)(["']?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\2[ \t]*:[ \t]*(?:#[^\r\n]*)?\r?\n/gm;

/** YAML folds deeper-indented plain scalar rows into the value of the preceding key. */
function redactPlainScalars(text: string, st: State): string {
  if (!text.includes("\n") || !text.includes(":")) return text;
  PLAIN_SCALAR_KEY.lastIndex = 0;
  let out = "";
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = PLAIN_SCALAR_KEY.exec(text)) !== null) {
    if (!isSecretKey(m[3]!)) continue;
    const keyIndent = indentCols(m[1]!.replace(/-/g, " "));
    let pos = PLAIN_SCALAR_KEY.lastIndex;
    let scalarStarted = false;
    while (pos < text.length) {
      let end = pos;
      while (end < text.length && text[end] !== "\r" && text[end] !== "\n") end++;
      const line = text.slice(pos, end);
      const trimmed = line.trim();
      if (trimmed !== "" && !trimmed.startsWith("#")) {
        const marker = WHOLE_REDACTION_MARKER.test(trimmed);
        if (indentCols(line) <= keyIndent) break;
        // The first value row can introduce a collection. Once a scalar starts, deeper rows
        // may resemble YAML structure or display fences and still contain parts of the value.
        if (!scalarStarted && !marker && YAML_COLLECTION_START.test(trimmed)) break;
        scalarStarted = true;
        if (!marker) {
          const indent = line.slice(0, line.length - line.trimStart().length);
          out += text.slice(from, pos) + indent + ph("secret");
          from = end;
          st.count++;
        }
      }
      pos = end + (text[end] === "\r" && text[end + 1] === "\n" ? 2 : 1);
    }
    PLAIN_SCALAR_KEY.lastIndex = pos;
  }
  return from === 0 ? text : out + text.slice(from);
}

/**
 * A secret key with a YAML block scalar (`password: |`, `>-`, `|2+`, optional comment): every following line that is
 * indented deeper than the key is secret text. The key starts its line (optional `- `); blank lines stay as they are
 * and are not counted; the block ends at the first non-blank line that is not deeper. The walk is linear, so there
 * is no length cap. Indent and line ends (CRLF) are kept; placeholder lines are skipped. Display layers strip line
 * indents (excerpts), so when the first content line is not deeper than the key the block is read leniently: every
 * following line is content until a blank line, a `key:` line, a list item, a comment, a code fence, `---`, `...`
 * or a line that is only `}` or `]`.
 */
const BLOCK_KEY = /^([ \t]*(?:-[ \t]+)*)(["']?)(-{0,2}[A-Za-z_][A-Za-z0-9_.-]{0,60})\2[ \t]*:[ \t]*(?:[!&]\S*[ \t]+){0,2}[|>](?:[+-][1-9]?|[1-9][+-]?)?[ \t]*(?:#[^\r\n]*)?(?=\r?\n)/gm;

function redactBlockScalars(text: string, st: State): string {
  if (!text.includes("\n") || !text.includes(":") || (!text.includes("|") && !text.includes(">"))) return text;
  let out = "";
  let from = 0;
  BLOCK_KEY.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BLOCK_KEY.exec(text)) !== null) {
    if (!isSecretKey(m[3]!)) continue;
    let keyCol = 0;
    for (const ch of m[1]!) keyCol = ch === "\t" ? keyCol + 4 - (keyCol % 4) : keyCol + 1;
    let pos = m.index + m[0].length;
    let end = pos;
    let lenient = false;
    let first = true;
    for (;;) {
      if (text[pos] === "\r") pos++;
      if (text[pos] !== "\n") break;
      pos++;
      if (pos >= text.length) break;
      let e = pos;
      while (e < text.length && text[e] !== "\r" && text[e] !== "\n") e++;
      const line = text.slice(pos, e);
      const trimmed = line.trim();
      if (trimmed === "" && lenient && !first) break;
      if (trimmed !== "") {
        if (indentCols(line) <= keyCol) {
          if ((first && !STRUCTURE_LINE.test(line)) || (!first && lenient && !STRUCTURE_LINE.test(line))) lenient = true;
          else break;
        }
        first = false;
        if (!isPlaceholder(trimmed)) {
          out += text.slice(from, pos) + line.slice(0, line.length - line.trimStart().length) + ph("secret");
          from = e;
          st.count++;
        }
      }
      end = e;
      pos = e;
    }
    BLOCK_KEY.lastIndex = Math.max(end, m.index + m[0].length);
  }
  return from === 0 ? text : out + text.slice(from);
}

function isTableRow(trimmed: string): boolean {
  return trimmed.length >= 2 && trimmed.startsWith("|") && trimmed.endsWith("|");
}

function isSeparatorRow(trimmed: string): boolean {
  return isTableRow(trimmed) && /^[:|\-\s]+$/.test(trimmed) && trimmed.includes("-");
}

function redactSecretTableCells(text: string, st: State): string {
  if (!text.includes("|")) return text;

  const lines = text.split("\n");
  let tableActive = false;
  const secretColumns = new Set<number>();
  /** Columns whose key is a password word; their short one-case values are also hidden (A7). */
  const passwordColumns = new Set<number>();
  let expectingSeparator = false;
  let changed = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx]!;
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();

    if (!isTableRow(trimmed)) {
      tableActive = false;
      secretColumns.clear();
      passwordColumns.clear();
      expectingSeparator = false;
      continue;
    }

    const nextIsSeparator =
      idx + 1 < lines.length &&
      isSeparatorRow((lines[idx + 1]!.endsWith("\r") ? lines[idx + 1]!.slice(0, -1) : lines[idx + 1]!).trim());

    if (!tableActive || nextIsSeparator) {
      tableActive = true;
      secretColumns.clear();
      passwordColumns.clear();

      const parts = line.split("|");
      for (let c = 1; c < parts.length - 1; c++) {
        if (isPasswordKey(parts[c]!.trim())) passwordColumns.add(c);
        if (isSecretKey(parts[c]!.trim())) {
          secretColumns.add(c);
        }
      }
      expectingSeparator = secretColumns.size > 0;

      let rowChanged = false;
      for (let c = 1; c < parts.length - 2; c++) {
        if (isSecretKey(parts[c]!.trim())) {
          const nextRaw = parts[c + 1]!;
          const nextTrimmed = nextRaw.trim();
          if (isStrictValue(nextTrimmed) || (isPasswordKey(parts[c]!.trim()) && isPasswordValue(nextTrimmed))) {
            const start = nextRaw.length - nextRaw.trimStart().length;
            const end = nextRaw.trimEnd().length;
            parts[c + 1] = nextRaw.slice(0, start) + ph("secret") + nextRaw.slice(end);
            st.count++;
            rowChanged = true;
          }
        }
      }
      if (rowChanged) {
        lines[idx] = parts.join("|") + (hasCr ? "\r" : "");
        changed = true;
      }
      continue;
    }

    if (expectingSeparator) {
      expectingSeparator = false;
      if (isSeparatorRow(trimmed)) {
        continue;
      }
    }

    const parts = line.split("|");
    let rowChanged = false;

    if (secretColumns.size > 0) {
      for (const col of secretColumns) {
        if (col < parts.length - 1) {
          const rawCell = parts[col]!;
          const cellTrimmed = rawCell.trim();
          if (isStrictValue(cellTrimmed) || (passwordColumns.has(col) && isPasswordValue(cellTrimmed))) {
            const start = rawCell.length - rawCell.trimStart().length;
            const end = rawCell.trimEnd().length;
            parts[col] = rawCell.slice(0, start) + ph("secret") + rawCell.slice(end);
            st.count++;
            rowChanged = true;
          }
        }
      }
    }

    for (let c = 1; c < parts.length - 2; c++) {
      if (isSecretKey(parts[c]!.trim())) {
        const nextRaw = parts[c + 1]!;
        const nextTrimmed = nextRaw.trim();
        if (isStrictValue(nextTrimmed) || (isPasswordKey(parts[c]!.trim()) && isPasswordValue(nextTrimmed))) {
          const start = nextRaw.length - nextRaw.trimStart().length;
          const end = nextRaw.trimEnd().length;
          parts[c + 1] = nextRaw.slice(0, start) + ph("secret") + nextRaw.slice(end);
          st.count++;
          rowChanged = true;
        }
      }
    }

    if (rowChanged) {
      lines[idx] = parts.join("|") + (hasCr ? "\r" : "");
      changed = true;
    }
  }

  return changed ? lines.join("\n") : text;
}

/** `--password hunter2xyz` style flags (space separated). */
// eslint-disable-next-line no-useless-escape -- `\[` stays escaped so the class is also correct with the `v` flag
const CLI_FLAG = /(?<![A-Za-z0-9-])(--?[A-Za-z][A-Za-z-]{0,30}[ \t]+)(?:"([^"\r\n]{4,300})"|'([^'\r\n]{4,300})'|([^\s"'\-/.~<(\[{][^\s"']{3,200}))/g;

function redactFlag(g: Groups): string | null {
  const flag = (g[1] as string).trim();
  if (!isSecretKey(flag.replace(/^-+/, ""))) return null;
  const v = g[2] ?? g[3] ?? (g[4] as string);
  if (isNonLiteral(v, g[4] === undefined, true)) return null;
  const q = g[2] !== undefined ? '"' : g[3] !== undefined ? "'" : "";
  return `${g[1]}${q}${ph("secret")}${q}`;
}

/** `mysql -u root -phunter2xyz` style attached password flag (case-sensitive flag `-p`). */
const MYSQL_ATTACHED_P =
  /(?<![A-Za-z0-9_.-])([mM][yY][sS][qQ][lL](?:[dD][uU][mM][pP])?|[mM][aA][rR][iI][aA][dD][bB])(?:\.exe)?\b([^\r\n;|&]{0,500}?[ \t]+-p)(?:\\"([^"\r\n]{1,300})\\"|\\'([^'\r\n]{1,300})\\'|"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|([^\s"'-][^\s"';&|]{0,300}))/g;

function redactMysql(text: string, st: State): string {
  const hay = text.toLowerCase();
  if (!text.includes("-p") || (!hay.includes("mysql") && !hay.includes("mariadb"))) return text;
  return pass(text, st, MYSQL_ATTACHED_P, ["-p"], false, (g) => {
    const v = (g[3] ?? g[4] ?? g[5] ?? g[6] ?? g[7]) as string;
    if (isPlaceholder(v) || isNonLiteral(v, g[7] === undefined, true)) return null;
    const q = g[3] !== undefined ? '\\"' : g[4] !== undefined ? "\\'" : g[5] !== undefined ? '"' : g[6] !== undefined ? "'" : "";
    return `${g[1]}${g[2]}${q}${ph("secret")}${q}`;
  });
}

/** `sshpass -p hunter2xyz` style password flag. */
const SSHPASS =
  /(?<![A-Za-z0-9_.-])sshpass(?:\.exe)?\b((?:(?!\b(?:ssh|scp|sftp|rsync)\b)[^\r\n;|&]){0,500}?[ \t]+-p[ \t]*)(?:\\"([^"\r\n]{1,300})\\"|\\'([^'\r\n]{1,300})\\'|"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|([^\s"'-][^\s"';&|]{0,300}))/gi;

function redactSshpass(text: string, st: State): string {
  if (!text.toLowerCase().includes("sshpass")) return text;
  return pass(text, st, SSHPASS, ["sshpass"], true, (g) => {
    const prefix = g[1] as string;
    if (/-[efd]\b/.test(prefix)) return null;
    const v = (g[2] ?? g[3] ?? g[4] ?? g[5] ?? g[6]) as string;
    if (isPlaceholder(v) || isNonLiteral(v, g[6] === undefined, true)) return null;
    const q = g[2] !== undefined ? '\\"' : g[3] !== undefined ? "\\'" : g[4] !== undefined ? '"' : g[5] !== undefined ? "'" : "";
    return `sshpass${prefix}${q}${ph("secret")}${q}`;
  });
}

// ---------------------------------------------------------------- tool password flags, .netrc, XML, `=>`, env defaults

/** `docker login -u u -p <v>` (also podman, nerdctl): `-p` is the password only after `login`. */
const DOCKER_LOGIN_P =
  /(?<![A-Za-z0-9_.-])((?:docker|podman|nerdctl)(?:\.exe)?[ \t]+(?:[a-z-]+[ \t]+)?login\b[^\r\n;|&]{0,500}?[ \t]+-p[ \t]+)(?:"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|([^\s"'-][^\s"';&|]{0,300}))/g;
/** `redis-cli -a <v>` (also valkey-cli): `-a` is the password; `-p` is the port and stays. */
const REDIS_A =
  /(?<![A-Za-z0-9_.-])((?:redis|valkey)-cli(?:\.exe)?\b[^\r\n;|&]{0,500}?[ \t]+-a[ \t]+)(?:"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|([^\s"'-][^\s"';&|]{0,300}))/g;

function redactToolFlag(text: string, st: State, re: RegExp, gate: string): string {
  return pass(text, st, re, [gate], true, (g) => {
    const v = (g[2] ?? g[3] ?? g[4]) as string;
    if (v.length < 3 || isPlaceholder(v) || isNonLiteral(v, g[4] === undefined, true)) return null;
    const q = g[2] !== undefined ? '"' : g[3] !== undefined ? "'" : "";
    return `${g[1]}${q}${ph("secret")}${q}`;
  });
}

/**
 * `.netrc`: `machine h login u password <v>` or `default login u password <v>`, also one keyword per line. A `login`
 * entry is required, so prose such as "machine password policy" is not touched.
 */
const NETRC =
  /(?<![A-Za-z0-9_.-])((?:machine[ \t]+\S{1,255}|default)[ \t\r\n]+login[ \t]+\S{1,255}(?:[ \t\r\n]+(?:account|port)[ \t]+\S{1,255}){0,2}?[ \t\r\n]+password[ \t]+)(?:"([^"\r\n]{1,300})"|([^\s"']{3,300}))/g;

function redactNetrc(text: string, st: State): string {
  return pass(text, st, NETRC, ["machine", "default"], false, (g) => {
    const v = (g[2] ?? g[3]) as string;
    if (v.length < 3 || isPlaceholder(v) || isNonLiteral(v, g[3] === undefined, true)) return null;
    const q = g[2] !== undefined ? '"' : "";
    return `${g[1]}${q}${ph("secret")}${q}`;
  });
}

// ---------------------------------------------------------------- ldap, htpasswd, .pgpass, docker config auth, URL `key=`

/** A command's own text: up to 500 pieces, a quoted piece may hold `;`, `|`, `&`; a lone quote ends the segment. */
const CMD_BODY = String.raw`(?:[^\r\n;|&"']|"[^"\r\n]*"|'[^'\r\n]*'){0,500}`;
const LDAP_CMD = new RegExp(String.raw`(?<![A-Za-z0-9_.-])ldap(?:search|modify|add|delete|whoami|compare|passwd|modrdn)(?:\.exe)?\b${CMD_BODY}`, "gi");
const LDAP_FLAG = /(?<=[ \t])-([xZvnctkzuCMOPRUYQAB]*)([wsa])([ \t]*)(?:"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|((?<=[wsa])-[^\s"';&|]{1,300}|[^\s"'-][^\s"';&|]{0,300}))/g;

/** `ldapsearch -w pw` (all ldap tools), `ldappasswd -s new -a old`; `-W` (prompt) and `-y file` stay, `grep -w` is not touched. */
function redactLdap(text: string, st: State): string {
  if (!text.toLowerCase().includes("ldap")) return text;
  return text.replace(LDAP_CMD, (seg: string) => {
    const passwd = seg.toLowerCase().startsWith("ldappasswd");
    return seg.replace(LDAP_FLAG, (m: string, bundle: string, flag: string, sp: string, dq?: string, sq?: string, bare?: string) => {
      if (flag !== "w" && !passwd) return m;
      const v = (dq ?? sq ?? bare) as string;
      if (isPlaceholder(v) || isNonLiteral(v, bare === undefined, true)) return m;
      const q = dq !== undefined ? '"' : sq !== undefined ? "'" : "";
      st.count++;
      return `-${bundle}${flag}${sp}${q}${ph("secret")}${q}`;
    });
  });
}

const HTPASSWD_CMD = new RegExp(String.raw`(?<![A-Za-z0-9_.-])htpasswd(?:\.exe)?\b${CMD_BODY}`, "gi");
const SHELL_WORD = /(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'])+/g;

/** `htpasswd -b [file] user pw`: the password is the last operand of `-b`; `-n` has no file; `-i` reads stdin; `-C <cost>` takes an argument. */
function redactHtpasswd(text: string, st: State): string {
  if (!text.toLowerCase().includes("htpasswd")) return text;
  return text.replace(HTPASSWD_CMD, (seg: string) => {
    const base = /^htpasswd(?:\.exe)?/i.exec(seg)![0].length;
    const words = [...seg.slice(base).matchAll(SHELL_WORD)].map((w) => ({ s: w[0], at: base + (w.index as number) }));
    let letters = "";
    let endOpts = false;
    const operands: typeof words = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      const need = letters.includes("n") ? 2 : 3;
      const flag = !endOpts && operands.length < need - 1 ? /^-([A-Za-z]+)(\d*)$/.exec(w.s) : null;
      if (!endOpts && w.s === "--") endOpts = true;
      else if (flag !== null) {
        letters += flag[1];
        if (flag[1]!.endsWith("C") && flag[2] === "") i++;
      } else operands.push(w);
    }
    if (!letters.includes("b") || letters.includes("i")) return seg;
    const target = operands[letters.includes("n") ? 1 : 2];
    if (target === undefined) return seg;
    const quote = target.s.length >= 2 && (target.s[0] === '"' || target.s[0] === "'") && target.s.endsWith(target.s[0]!) ? target.s[0]! : "";
    const v = quote ? target.s.slice(1, -1) : target.s;
    if (v === "" || isPlaceholder(v) || isNonLiteral(v, quote !== "", true)) return seg;
    st.count++;
    return seg.slice(0, target.at) + quote + ph("secret") + quote + seg.slice(target.at + target.s.length);
  });
}

/**
 * `.pgpass` line `host:port:database:user:password` (to the end of a line, after any prefix such as `note 1: `). Host is a name, address or `*`; port is `*` or
 * 1..65535 without leading zeros; fields 1-4 may hold `\:`; the password is the rest of the line. Source locations
 * (`file.ts:42:5:err:msg`), MAC and IPv6 addresses and timestamps are not pgpass lines.
 */
const PGPASS = /^([ \t]*(?:#[ \t]*)?(?:[A-Za-z0-9 \t]{1,20}:[ \t]+)?(?:echo[ \t]+)?["'`]?)((?:(?:[A-Za-z0-9_.*-]|\\.)+:(?:\*|[1-9][0-9]{0,4}):(?:[^:\\\s]|\\.)+:(?:[^:\\\s]|\\.)+:))([^\r\n]{3,})$/gm;
const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|php|cs|cpp|hpp|cc|h|c|md|json|ya?ml|toml|txt|log|sh|css|s?html?|vue|svelte|swift|lua|sql)$/i;
const BUILD_FILE = /^(?:Makefile|GNUmakefile|Dockerfile|Rakefile|Jenkinsfile|Gemfile|Vagrantfile|Procfile)$/i;

/** A password with spaces is a secret only when some word looks like one; "loaded fine" or "passed in 3ms" is a log line. */
function looksSecretWord(w: string): boolean {
  if (w.length < 6) return false;
  const digit = /[0-9]/.test(w);
  const lower = /[a-z]/.test(w);
  const upper = /[A-Z]/.test(w);
  return (digit && (lower || upper)) || (lower && upper) || /[^A-Za-z0-9]/.test(w);
}

function redactPgpass(text: string, st: State): string {
  if (!text.includes(":")) return text;
  return text.replace(PGPASS, (m: string, prefix: string, head: string, pw: string) => {
    const fields = head.replace(/\\./g, "x").split(":");
    const host = fields[0]!;
    if (CODE_EXT.test(host) || BUILD_FILE.test(host)) return m;
    if (/^\d{4}-\d{2}-\d{2}[T ]?\d{0,2}$/.test(host)) return m;
    if (fields[1] !== "*" && Number(fields[1]) > 65535) return m;
    if (/^\d+$/.test(fields[2]!)) return m;
    if ((head + pw).trim().split(":").every((f) => /^[0-9a-f]{1,4}$/i.test(f))) return m;
    const v = pw.trim();
    if (isPlaceholder(v) || /^[*x\u2022.]+$/i.test(v) || isReference(v)) return m;
    if (/\s/.test(v) && !v.split(/\s+/).some(looksSecretWord)) return m;
    st.count++;
    return prefix + head + ph("secret");
  });
}

/** Docker `config.json`: `"auth": "<base64 of user:password>"`, also inside an escaped JSON string. */
const DOCKER_AUTH = /(\\?"auth\\?"[ \t]*:[ \t]*\\?")([A-Za-z0-9+/]{8,}={0,2})(?=\\?")/g;

function redactDockerAuth(text: string, st: State): string {
  return pass(text, st, DOCKER_AUTH, ["auth"], true, (g) => {
    const v = g[2] as string;
    if (v.length < 12 || v.length % 4 !== 0) return null;
    let decoded: string;
    try {
      decoded = atob(v);
    } catch {
      return null;
    }
    return decoded.includes(":") ? `${g[1]}${ph("docker-auth")}` : null;
  });
}

/** URL query `?key=V` / `&key=V` (also `&amp;key=`, `\u0026key=`); other names (`sig`, `code`) are a documented gap. Runs after the token rules. */
// eslint-disable-next-line no-useless-escape -- `\[` stays escaped so the class is also correct with the `v` flag
const URL_KEY = /((?:[?&]|&amp;|\\u0026)key=)([^\s"'&#<>\\\[\](){},;|]{8,})/gi;

function redactUrlKey(text: string, st: State): string {
  return pass(text, st, URL_KEY, ["key="], true, (g) => {
    const v = g[2] as string;
    return isPlaceholder(v) || isReference(v) ? null : `${g[1]}${ph("secret")}`;
  });
}

/** Text that documents a value instead of holding one: `your-api-key`, `CHANGE_ME`, `YOUR_PASSWORD`, `changeme`. */
const DOC_PLACEHOLDER = /^(?:(?:your|my|insert|enter|put|replace|change|example|dummy|sample)(?:[-_ .][a-z]+)+|changeme|[A-Z]+(?:[ _-][A-Z]+)+)$/;

/** XML element names: the secret word must end the name (`password`, `dbPassword`, `client_secret`, `apiKey`), not lead it (`passwordPolicy`, `tokenType`). */
const XML_SECRET_END = /(?:password|passwd|passphrase|pwd|pass|secret|token|apikey|accesskey|authkey|privatekey|signingkey|webhookkey|stripekey|credentials?)$/;

function isSecretXmlTag(tag: string): boolean {
  return isSecretKey(tag) && XML_SECRET_END.test(tag.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

/**
 * `<password>v</password>`: inner text of an element whose name ends in a secret word (same-case closing tag, or CDATA).
 * The text may run over lines and has no length cap: it ends at the next angle bracket, so the scan is linear, and a
 * long value is redacted rather than left (fail closed).
 */
const XML_SECRET =
  /(<([A-Za-z_][A-Za-z0-9_.:-]{0,60})(?:[ \t][^<>\r\n]{0,200})?>)(?:<!\[CDATA\[([^\]]+)\]\]>|([^<>]+))(<\/\2[ \t]*>)/g;

function redactXml(text: string, st: State): string {
  return pass(text, st, XML_SECRET, ["</"], false, (g) => {
    if (!isSecretXmlTag(g[2] as string)) return null;
    const cdata = g[3] !== undefined;
    const raw = (g[3] ?? g[4]) as string;
    const v = raw.trim();
    if (v.length < 3 || isPlaceholder(v) || isNonLiteral(v, false, true) || DOC_PLACEHOLDER.test(v)) return null;
    // Whitespace around the value stays, so the line count does not change.
    const lead = /^\s*/.exec(raw)![0];
    const trail = raw.slice(lead.length + v.length);
    return cdata ? `${g[1]}<![CDATA[${lead}${ph("secret")}${trail}]]>${g[5]}` : `${g[1]}${lead}${ph("secret")}${trail}${g[5]}`;
  });
}

/**
 * `'password' => 'v'` (PHP, Perl), `:token => "v"` (Ruby). A bare or quoted key takes a string literal; an
 * unquoted value is taken only after a quoted or symbol key, so `token => token.value` is untouched. A key with a
 * dot is a message key (`'password.required' => 'The password is required'`), so its prose stays.
 */
const FAT_ARROW =
  /(?<![A-Za-z0-9_.-])(["':]?)([A-Za-z_][A-Za-z0-9_.-]{0,60})\1?([ \t]*=>[ \t]*)(?:"((?:[^"\\\r\n]|\\.){1,500})"|'((?:[^'\\\r\n]|\\.){1,500})'|([^\s"',;)}\]]{3,300}))/g;

/** A message, not a passphrase: at least two words made of letters (and `:name` placeholders), starting with a capital or ending in a full stop. */
function readsAsProse(v: string): boolean {
  const words = v.trim().split(/\s+/);
  if (words.length < 2 || !words.every((w) => /^(?::[a-z_]+|[A-Za-z][A-Za-z'’-]*)[.,!?:;]?$/.test(w))) return false;
  return /^[A-Z]/.test(words[0]!) || /[.!?]$/.test(words[words.length - 1]!);
}

function redactFatArrow(text: string, st: State): string {
  return pass(text, st, FAT_ARROW, ["=>"], false, (g) => {
    const key = g[2] as string;
    if (!isSecretKey(key)) return null;
    const q = g[4] !== undefined ? '"' : g[5] !== undefined ? "'" : "";
    const v = (g[4] ?? g[5] ?? g[6]) as string;
    if (q === "" && g[1] === "") return null;
    if (v.length < 3 || isPlaceholder(v) || isNonLiteral(v, q !== "", true)) return null;
    if (q !== "" && /\s/.test(v) && (key.includes(".") || readsAsProse(v))) return null;
    return `${g[1]}${key}${g[1] === ":" ? "" : g[1]}${g[3]}${q}${ph("secret")}${q}`;
  });
}

/** Literal default of a secret-named variable: `process.env.X || "v"`, `ENV['X'] ?? 'v'`, `os.environ.get("X", "v")`, `getenv("X", "v")`. */
const ENV_DEFAULT_OP =
  /((?:process\.env|import\.meta\.env|\bENV|os\.environ|\$_ENV|\$_SERVER)(?:\.([A-Za-z_]\w*)|\[[ \t]*["']([A-Za-z_]\w*)["'][ \t]*\])[ \t]*(?:\|\||\?\?|\bor\b)[ \t]*)(?:"([^"\r\n]{3,300})"|'([^'\r\n]{3,300})')/g;
const ENV_DEFAULT_CALL =
  /((?<![A-Za-z0-9_$])(?:getenv|environ\.get|environ\.setdefault|ENV\.fetch|env)\([ \t]*["']([A-Za-z_]\w*)["'][ \t]*,[ \t]*)(?:"([^"\r\n]{3,300})"|'([^'\r\n]{3,300})')/g;

function redactEnvDefaults(text: string, st: State): string {
  let t = pass(text, st, ENV_DEFAULT_OP, ["env", "||", "??", " or "], false, (g) => {
    const name = (g[2] ?? g[3]) as string;
    const v = (g[4] ?? g[5]) as string;
    if (!isSecretKey(name) || isPlaceholder(v) || isNonLiteral(v, true, true)) return null;
    const q = g[4] !== undefined ? '"' : "'";
    return `${g[1]}${q}${ph("secret")}${q}`;
  });
  t = pass(t, st, ENV_DEFAULT_CALL, ["env"], true, (g) => {
    const v = (g[3] ?? g[4]) as string;
    if (!isSecretKey(g[2] as string) || isPlaceholder(v) || isNonLiteral(v, true, true)) return null;
    const q = g[3] !== undefined ? '"' : "'";
    return `${g[1]}${q}${ph("secret")}${q}`;
  });
  return t;
}

/** `curl -u user:password` and `wget --user=user:password` flags. */
const CURL_USER =
  /(?<![A-Za-z0-9_.-])(curl|wget)(?:\.exe)?\b([^\r\n;|&]{0,500}?[ \t]+(?:-[A-Za-z0-9]*u[ \t]*|--user[ \t]+|--user=))(?:\\"(.*?):(.*?)\\"|"([^":\r\n]{0,100}):([^"\r\n]{1,300})"|'([^':\r\n]{0,100}):([^'\r\n]{1,300})'|(?:\\"([^":\r\n]{0,100})\\"|"([^":\r\n]{0,100})"|'([^':\r\n]{0,100})'|([^\s"':;&|]{0,100})):(?:\\"([^"\r\n]{1,300})\\"|"([^"\r\n]{1,300})"|'([^'\r\n]{1,300})'|([^\s"';&|]{1,300})))/gi;

function redactCurl(text: string, st: State): string {
  const hay = text.toLowerCase();
  if (!hay.includes("curl") && !hay.includes("wget")) return text;
  return pass(text, st, CURL_USER, ["curl", "wget"], true, (g) => {
    const cmd = g[1] as string;
    const flag = g[2] as string;
    if (g[4] !== undefined) {
      if (isPlaceholder(g[4])) return null;
      return `${cmd}${flag}\\"${g[3]}:${ph("secret")}\\"`;
    }
    if (g[6] !== undefined) {
      if (isPlaceholder(g[6])) return null;
      return `${cmd}${flag}"${g[5]}:${ph("secret")}"`;
    }
    if (g[8] !== undefined) {
      if (isPlaceholder(g[8])) return null;
      return `${cmd}${flag}'${g[7]}:${ph("secret")}'`;
    }
    const uStr = g[9] !== undefined ? `\\"${g[9]}\\"` : g[10] !== undefined ? `"${g[10]}"` : g[11] !== undefined ? `'${g[11]}'` : (g[12] ?? "");
    const passVal = (g[13] ?? g[14] ?? g[15] ?? g[16]) as string;
    if (isPlaceholder(passVal) || isNonLiteral(passVal, g[16] === undefined, true)) return null;
    const pStr = g[13] !== undefined ? `\\"${ph("secret")}\\"` : g[14] !== undefined ? `"${ph("secret")}"` : g[15] !== undefined ? `'${ph("secret")}'` : ph("secret");
    return `${cmd}${flag}${uStr}:${pStr}`;
  });
}

/** `KEY=value` lines of an `.env` file (also diff lines starting with `+`, `-` or a space). */
const ENV_LINE = /^([+\- ]?[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_.]{0,100}[ \t]*=[ \t]*)(?!\[redacted)[^\r\n]*[^\s][^\r\n]*$/gm;
const ENV_MARK = "[redacted:env-value]";

function countOccurrences(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Plain string replacement (no per-match callback); the count is the growth in placeholders. */
function redactEnvLines(text: string, st: State): string {
  if (!text.includes("=")) return text;
  const before = countOccurrences(text, ENV_MARK);
  const out = text.replace(ENV_LINE, `$1${ENV_MARK}`);
  st.count += countOccurrences(out, ENV_MARK) - before;
  return out;
}

// ---------------------------------------------------------------- e-mail

const EMAIL = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})@((?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24})(?![A-Za-z0-9-])/g;

function redactEmail(g: Groups): string | null {
  if ((g[1] as string).toLowerCase() === "git") return null;
  const labels = (g[2] as string).split(".");
  if (labels.slice(0, -1).every((l) => /^[0-9]+$/.test(l))) return null;
  return ph("email");
}

// ---------------------------------------------------------------- paths and user names

const HOME_UNIX = /(?<![A-Za-z0-9_.~-])\/(?:home|Users)\/[^\s/"'`<>:;,)\]\\|]{1,64}/g;
const HOME_WIN = /(?<![A-Za-z0-9_])[A-Za-z]:[\\/]Users[\\/][^\s\\/"'`<>:;,)\]|]{1,64}/g;
const HOME_ROOT = /(?<![A-Za-z0-9_.~-])\/root(?=\/|[\s"'`)\]:;,]|$)/g;

const GENERIC_NAMES = new Set(["root", "user", "admin", "redacted", "email", "repo"]);
const isWordChar = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/** Whole-word, case-sensitive replacement of `word` (manual scan, linear). */
function replaceWord(text: string, word: string, repl: string, st: State): string {
  let pos = 0;
  let from = 0;
  let out = "";
  for (;;) {
    const i = text.indexOf(word, pos);
    if (i < 0) break;
    const e = i + word.length;
    pos = i + 1;
    if (i > 0 && isWordChar(text.charCodeAt(i - 1))) continue;
    if (e < text.length && isWordChar(text.charCodeAt(e))) continue;
    out += text.slice(from, i) + repl;
    st.count++;
    from = e;
    pos = e;
  }
  return from === 0 ? text : out + text.slice(from);
}

function replaceRepoDir(text: string, dirIn: string, st: State): string {
  const dir = dirIn.length > 1 ? dirIn.replace(/[\\/]+$/, "") : dirIn;
  if (dir.length < 2 || dir === "." || !text.includes(dir)) return text;
  const pathChar = (c: number): boolean => isWordChar(c) || c === 46 || c === 45; // [A-Za-z0-9_.-]
  let pos = 0;
  let from = 0;
  let out = "";
  for (;;) {
    const i = text.indexOf(dir, pos);
    if (i < 0) break;
    const e = i + dir.length;
    pos = i + 1;
    if (i > 0 && (pathChar(text.charCodeAt(i - 1)) || text.charCodeAt(i - 1) === 126)) continue;
    if (e < text.length && pathChar(text.charCodeAt(e))) continue;
    out += text.slice(from, i) + "<repo>";
    st.count++;
    from = e;
    pos = e;
  }
  return from === 0 ? text : out + text.slice(from);
}

// ---------------------------------------------------------------- entropy tokenizer

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-fA-F]+$/;
/** The known secret words, plus `<name> key` (CTX_KEY_NAME). */
const CTX_WORDS_PART =
  "token|secret|passw(?:or)?d|api[ _-]?key|access[ _-]?key|credentials?|private[ _-]?key|bearer|authorization";
/** Words whose `key` is prose (`the key`, `primary key`), so `<name> key` must not open the secret context. */
const CTX_KEY_NAME_BLOCKED =
  "(?:a|an|the|this|that|my|your|our|their|its|his|her|primary|foreign|index|unique|composite|sort|partition|hash|cache|lookup|map|dict|object|registry|hot|shortcut|keyboard|press)";
/**
 * `<name> key` for any name word: one word of letters, digits, `_` or `-`, then a space, `_` or `-`, then `key`
 * (case-insensitive; the separators after it are the ones CONTEXT already accepts). The name must not be one of
 * CTX_KEY_NAME_BLOCKED: with such a word, `key` alone does not open the context. The lookahead tests the whole
 * name word (a blocked word directly followed by the separator and `key`), so `x-the key` has the unblocked name
 * `the-x` and opens, while `sort-key` has the blocked name `sort` and stays closed.
 */
const CTX_KEY_NAME = `(?<![A-Za-z0-9_-])(?!${CTX_KEY_NAME_BLOCKED}(?=[ _-]key))[A-Za-z0-9_-]+[ _-]key`;
const CTX_WORDS = `(?:(?:${CTX_WORDS_PART})|${CTX_KEY_NAME})`;
/** Tail after a context word: an ident-ish bridge, quotes, the separators CONTEXT accepts, the optional connective
 * `is` / `was` / `=>`, and the value-opening quotes. Ends at the candidate token. */
const CTX_TAIL = `[A-Za-z0-9_.-]{0,20}["']?[ \\t:=]{0,6}(?:(?:is|was|=>)[ \\t:]{1,3})?["'\`(<]{0,2}$`;
/**
 * The context rule: the CTX_WORDS above, plus bare `key` as one more opener. The word `key` alone (case-insensitive;
 * not preceded by a letter, digit, `_` or `-`, so `monkey is ...` stays), followed by the word `is` (also `was`)
 * opens the context like the other words. `key:` and `key =` do not: in code and config they name ordinary
 * fields (`{ key: someVariableName1 }`, React keys), so `key <token>` and `key: <token>` stay closed. An article or possessive before `key` (`the key is ...`) does not stop the bare-`key` opener, but
 * a technical name does (CTX_KEY_TECH_NAMES: `primary key: ...`, `sort key: ...` stay). The bare branch uses no
 * ident bridge, so `key.` or `key-value` stay closed.
 */
const CTX_KEY_TECH_NAMES =
  "(?:primary|foreign|unique|composite|sort|partition|hash|cache|lookup|map|dict|object|registry|hot|shortcut|keyboard|press|index)";
const CONTEXT = new RegExp(
  `${CTX_WORDS}${CTX_TAIL}|(?<![A-Za-z0-9_-])(?<!(?<![A-Za-z0-9_-])${CTX_KEY_TECH_NAMES}[ _-])key[ \\t]{1,3}(?:is|was)[ \\t:]{1,3}["'\`(<]{0,2}$`,
  "i",
);
const ENT_MIN_CTX = 16;
const ENT_MIN_FREE = 40;
/**
 * A line that ends in a named key (`<name> key`, the CTX_KEY_NAME rule: one name word outside
 * CTX_KEY_NAME_BLOCKED, then a space, `_` or `-`, then `key`), with or without a trailing `:` or `=`; a blocked
 * name (`the`, `sort`, ...) does not open it. A line that is just `key`, `key:` or `key=` opens nothing.
 * It is tested against a whole (trimmed) line; the value they take is the next line, see redactKeyNextLine.
 */
const KEY_NEXT_NAME = new RegExp(
  "(?<![A-Za-z0-9_-])(?!" + CTX_KEY_NAME_BLOCKED + "(?=[ _-]key(?:[ \t]*[:=][ \t]*)?$))[A-Za-z0-9_-]+[ _-]key(?:[ \t]*[:=][ \t]*)?$",
  "i",
);
/**
 * Phase 2 of redact-bare-key: a line ending in a named key (<name> key, with or without `:` / `=`) takes the next line as its value when that line, trimmed, is one word that
 * passes `isStrictValue` and is at least `ENT_MIN_CTX` (16) characters long. Only that word is hidden and only
 * the next line is rewritten; the opener line and the indent stay byte for byte (`redactNextLine` handles the
 * secret-named and authorization keys above).
 */
function redactKeyNextLine(text: string, st: State): string {
  if (!/[\r\n]/.test(text) || !/key/i.test(text)) return text;
  const n = text.length;
  let out = "";
  let from = 0;
  let start = 0;
  for (;;) {
    let lineEnd = start;
    while (lineEnd < n && text[lineEnd] !== "\r" && text[lineEnd] !== "\n") lineEnd++;
    const line = text.slice(start, lineEnd).trim();
    if (line !== "" && KEY_NEXT_NAME.test(line)) {
      if (lineEnd >= n) break; // the opener is the last line: no next line to take
      let after = lineEnd;
      if (text[after] === "\r") after++;
      if (text[after] === "\n") after++;
      const valueStart = after;
      if (valueStart < n) {
        let valueEnd = valueStart;
        while (valueEnd < n && text[valueEnd] !== "\r" && text[valueEnd] !== "\n") valueEnd++;
        const raw = text.slice(valueStart, valueEnd);
        const trimmed = raw.trim();
        if (
          !/\s/.test(trimmed) && // one word
          !isPlaceholder(trimmed) &&
          trimmed.length >= ENT_MIN_CTX &&
          isStrictValue(trimmed)
        ) {
          const indent = raw.slice(0, raw.length - raw.trimStart().length);
          out += text.slice(from, valueStart) + indent + ph("secret");
          from = valueEnd;
          st.count++;
        }
      }
    }
    if (lineEnd >= n) break;
    // next line: after \r\n, \n or a lone \r
    let next = lineEnd;
    if (text[next] === "\r") next++;
    if (next < n && text[next] === "\n") next++;
    if (next >= n) break;
    start = next;
  }
  return from === 0 ? text : out + text.slice(from);
}

/** Characters of a candidate token: base64 / base64url alphabet; `=` only as trailing padding. */
function isTokenChar(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 95 || c === 45;
}

function charClass(c: number): number {
  if (c >= 97 && c <= 122) return 0;
  if (c >= 65 && c <= 90) return 1;
  if (c >= 48 && c <= 57) return 2;
  return 3;
}

function shannon(s: string): number {
  const freq = new Map<number, number>();
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    freq.set(c, (freq.get(c) ?? 0) + 1);
  }
  let h = 0;
  for (const f of freq.values()) {
    const p = f / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function hasSecretContext(text: string, start: number): boolean {
  let before = text.slice(Math.max(0, start - 64), start);
  const nl = before.lastIndexOf("\n");
  if (nl >= 0) before = before.slice(nl + 1);
  return CONTEXT.test(before);
}

/** Looks like `a/b/c`: several lowercase-ish segments. */
function isPathLike(token: string): boolean {
  if (!token.includes("/")) return false;
  if (token.startsWith("/") || token.includes("//")) return true;
  const segs = token.split("/").filter((s) => s !== "");
  if (segs.length < 3) return false;
  const words = segs.filter((s) => /^[A-Za-z][a-z0-9_-]*$/.test(s)).length;
  return words * 2 >= segs.length;
}

/** Returns the redaction kind for a run `text[start, end)` or null. `end` excludes padding, `padEnd` includes it. */
function classifyRun(text: string, start: number, end: number): string | null {
  const len = end - start;
  if (len < ENT_MIN_CTX) return null;
  const prev = start > 0 ? text.charCodeAt(start - 1) : 0;
  if (prev === 46 || prev === 126 || prev === 37 || prev === 36) return null; // . ~ % $
  if (end < text.length && text.charCodeAt(end) === 46 && end + 1 < text.length && isWordChar(text.charCodeAt(end + 1))) return null;
  const token = text.slice(start, end);
  if (UUID.test(token)) return null;
  if (/^sha(?:1|256|384|512)-/i.test(token)) return null;
  if (prev === 44 || prev === 58) {
    // data:<mime>;base64,<payload>
    let b = start - 1;
    while (b > 0 && start - b < 200 && !/[\s"'`()<>]/.test(text[b - 1] as string)) b--;
    if (/^data:/i.test(text.slice(b, start))) return null;
  }
  if (isPathLike(token)) return null;
  const ctx = hasSecretContext(text, start);
  if (HEX.test(token)) return ctx && len >= 32 ? "secret" : null;
  let letters = 0;
  let digits = 0;
  let upper = 0;
  let lower = 0;
  let trans = 0;
  let last = -1;
  for (let i = 0; i < token.length; i++) {
    const cls = charClass(token.charCodeAt(i));
    if (cls === 0) {
      lower++;
      letters++;
    } else if (cls === 1) {
      upper++;
      letters++;
    } else if (cls === 2) digits++;
    if (last >= 0 && cls !== last) trans++;
    last = cls;
  }
  const h = shannon(token);
  if (ctx) {
    return h >= 3.0 && (digits > 0 || (upper > 0 && lower > 0)) ? "secret" : null;
  }
  if (len < ENT_MIN_FREE || h < 4.0 || letters === 0 || digits === 0) return null;
  if (trans < 0.45 * len) return null;
  return "high-entropy";
}

function redactEntropy(text: string, st: State): string {
  const n = text.length;
  let out = "";
  let from = 0;
  let i = 0;
  while (i < n) {
    if (!isTokenChar(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && isTokenChar(text.charCodeAt(j))) j++;
    let padEnd = j;
    while (padEnd < n && padEnd - j < 2 && text.charCodeAt(padEnd) === 61) padEnd++;
    if (padEnd < n && padEnd > j && isTokenChar(text.charCodeAt(padEnd))) padEnd = j;
    if (j - i >= ENT_MIN_CTX) {
      const kind = classifyRun(text, i, j);
      if (kind !== null) {
        out += text.slice(from, i) + ph(kind);
        from = padEnd;
        st.count++;
      }
    }
    i = padEnd;
  }
  return from === 0 ? text : out + text.slice(from);
}

// ---------------------------------------------------------------- entry point

/**
 * JSON escaping hides secrets from every rule (`\"`, `\\`, `\u0022`, `\u005f`). Decodes those printable-ASCII JSON
 * escapes in one linear pass; control escapes such as `\n` and `\r` stay so line structure is preserved. Used only on
 * a copy: `redact` keeps the original spelling of every line whose escapes hid nothing and rewrites the lines that
 * did hide a secret.
 */
const JSON_PRINTABLE_ESCAPE = /\\(?:u00([2-7][0-9a-f])|(["/\\]))/gi;

function normalizeJsonEscapes(text: string): string {
  if (!text.includes("\\")) return text;
  return text.replace(JSON_PRINTABLE_ESCAPE, (m, hex: string | undefined, chr: string | undefined) => {
    if (hex === undefined) return chr as string;
    const code = parseInt(hex, 16);
    return code <= 0x7e ? String.fromCharCode(code) : m;
  });
}

const PLACEHOLDER_RE = /\[redacted(?::[A-Za-z0-9_-]+)?\]/g;
const UNION_MIN_VALUE = 4;
const UNION_MAX_VALUES = 2_000;
const UNION_MAX_EATEN = 3;

/** The text of `before` that `after` (a redaction of it) replaced by placeholders, found by aligning the text between placeholders. */
function redactedValues(before: string, after: string): string[] {
  const pieces = after.split(PLACEHOLDER_RE);
  const values = new Set<string>();
  const head = pieces[0] as string;
  if (!before.startsWith(head)) return [];
  let pos = head.length;
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i] as string;
    const last = i === pieces.length - 1;
    let at: number;
    if (last) at = before.length - piece.length;
    else at = piece === "" ? pos : before.indexOf(piece, pos);
    if (at < pos || !before.startsWith(piece, at)) {
      // Misaligned (a rule rewrote text beside a secret): give up on the rest; the primary result stands.
      break;
    }
    const v = before.slice(pos, at);
    if (v.length >= UNION_MIN_VALUE && values.size < UNION_MAX_VALUES) values.add(v);
    pos = at + piece.length;
  }
  return [...values];
}

export function redact(input: string, opts: RedactOptions = {}): RedactResult {
  return redactFinishedLists(redactRules(input, opts), opts, redact);
}

/** Every rule except the list scan. Exported for the differential test. */
export function redactRules(input: string, opts: RedactOptions = {}): RedactResult {
  if (!input.includes("\x1b")) return redactCore(input, opts);
  // Terminal escape sequences are removed first: their residue (`[31m`, `]8;;url`) would break the word-boundary
  // lookbehind of the token rules, and a CSI in the middle of a token would split it.
  const primary = redactCore(stripAnsi(input), opts);
  // Fail closed: stripping a truncated or ambiguous sequence can glue its tail to the following token and hide it
  // (`ESC [ AKIA...` reads as CSI `A` plus `KIA...`). The text with only the controls removed (how the text was
  // redacted before ANSI stripping existed) is redacted too, and every value it redacted is redacted in the primary result.
  const legacyInput = input.replace(DROPPED_CONTROL_CHARS_RE, "");
  const legacy = redactCore(legacyInput, opts);
  if (legacy.count === 0) return primary;
  let { text, count } = primary;
  for (const value of redactedValues(legacyInput, legacy.text)) {
    // Stripping may have eaten the first characters of the value (the "final byte" of the sequence), so shorter tails are looked up too.
    for (let k = 0; k <= UNION_MAX_EATEN && value.length - k >= UNION_MIN_VALUE; k++) {
      const v = value.slice(k);
      if (!text.includes(v)) continue;
      const parts = text.split(v);
      count += parts.length - 1;
      text = parts.join(ph("secret"));
      break;
    }
  }
  return { text, count };
}

function redactCore(input: string, opts: RedactOptions): RedactResult {
  // A later rule can create the context an earlier one needs (e.g. `<user>` becoming a flag value), so the
  // pipeline is repeated until the text is stable; this is what makes the function idempotent. The normal case is
  // one productive round plus one that finds nothing.
  const plain = redactStable(input, opts);
  // Escaped text (`{\"password\": \"x\"}`) is redacted in decoded form, but only when decoding reveals a secret the
  // escaped spelling hid; otherwise code such as `"say \"hi\""` keeps its backslashes.
  // Each decode removes one level of escaping, so nested levels take one round each.
  const whole = decodeLoop(plain, opts);
  // With no secret found under decoding, the result is the plain one, as before: no extra work is done.
  if (whole.count === plain.count) return whole;
  // A redaction under decoding rewrites the line that held the secret; it must not rewrite the other lines. Redo
  // the loop line by line so the lines where decoding reveals nothing keep their spelling, and fall back to the
  // whole-text result when the reconstruction redacts or hides less than the whole-text result did.
  const scoped = redactDecodedLines(plain, opts);
  if (
    scoped === null ||
    scoped.count < whole.count ||
    countOccurrences(scoped.text, "[redacted") < countOccurrences(whole.text, "[redacted")
  ) {
    return whole;
  }
  return scoped;
}

const HAS_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/;
/** Line breaks other than `\n` and `\r`: pass 1 reads them as `\n`, because its next-line rules look for `\n` only. */
const EXOTIC_BREAKS = /[\v\f\u0085\u2028\u2029]/g;
const normalizeBreaks = (s: string): string => s.replace(EXOTIC_BREAKS, "\n");

/** Every whitespace run becomes one space, ends trimmed. It does not redact. */
export function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Flatten after redaction. Pass 1 (`redact` on the raw string) runs only when the input has a line break;
 * pass 2 is always `redact(collapseWs(...))`. Counts of both passes are summed. Pass 2 is idempotent on
 * placeholders (`count: 0`).
 */
export function redactThenFlat(input: string, opts: RedactOptions = {}): RedactResult {
  let count = 0;
  let text = input;
  let broken: string | undefined;
  if (HAS_BREAK.test(input)) {
    const first = redactRules(normalizeBreaks(input), opts);
    count += first.count;
    text = broken = first.text;
  }
  const second = redactRules(collapseWs(text), opts);
  return redactFinishedLists({ text: second.text, count: count + second.count, broken }, opts, redactThenFlat);
}

/** Flattened text for a later cut. Both passes when the input has a line break; otherwise collapse only. */
export function flatRedacted(input: string, opts: RedactOptions = {}): string {
  if (HAS_BREAK.test(input)) return redactThenFlat(input, opts).text;
  return collapseWs(input);
}

/**
 * Keep line breaks unless flattening finds more secrets (fail closed).
 * `--json` and other newline-preserving outputs use this so a heredoc stays a heredoc, while
 * `"password":\n"V"` still redacts.
 */
export function redactKeepBreaks(input: string, opts: RedactOptions = {}): RedactResult {
  const kept = redactRules(input, opts);
  if (!HAS_BREAK.test(input)) return redactFinishedLists(kept, opts, redactKeepBreaks);
  // Pass 1 is `kept` (or its line-break-normalised twin); only pass 2 (flat) is new work.
  const normalized = normalizeBreaks(input);
  const first = normalized === input ? kept : redactRules(normalized, opts);
  const second = redactRules(collapseWs(first.text), opts);
  const total = first.count + second.count;
  return redactFinishedLists(total > kept.count ? { text: second.text, count: total, broken: first.text } : kept, opts, redactKeepBreaks);
}

/** Escaping is removed one level at a time; a level whose redaction finds nothing still drives the next level. */
function decodeLoop(plain: RedactResult, opts: RedactOptions): RedactResult {
  let best = plain;
  let work = plain.text;
  for (let level = 0; level < MAX_DECODE_LEVELS; level++) {
    const decoded = normalizeJsonEscapes(work);
    if (decoded === work) break;
    const again = redactStable(decoded, opts);
    work = again.text;
    if (again.count > 0) best = { text: again.text, count: best.count + again.count };
  }
  return best;
}

/**
 * The decode loop above, run one line at a time over the plainly redacted text. Decoding never introduces a line
 * break, so a secret a decode level reveals lies on a single line and the line-by-line result is the whole-text
 * result with each untouched line back to its own spelling. `null` when the text is a single line, where nothing
 * can be kept back: the line-by-line result would be the whole-text result.
 */
function redactDecodedLines(plain: RedactResult, opts: RedactOptions): RedactResult | null {
  const text = plain.text;
  if (!text.includes("\n")) return null;
  let out = "";
  let count = 0;
  for (let from = 0; ; ) {
    const nl = text.indexOf("\n", from);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(from, end);
    // The same loop; escaping can no longer reach across lines, so one loop per line finds the same secrets.
    const decoded = decodedLine(line, opts);
    out += decoded.count > 0 ? decoded.text : line;
    count += decoded.count;
    if (nl < 0) break;
    out += "\n";
    from = nl + 1;
  }
  return { text: out, count: plain.count + count };
}

function decodedLine(line: string, opts: RedactOptions): RedactResult {
  let best: RedactResult = { text: line, count: 0 };
  let work = line;
  for (let level = 0; level < MAX_DECODE_LEVELS; level++) {
    const decoded = normalizeJsonEscapes(work);
    if (decoded === work) break;
    const again = redactStable(decoded, opts);
    work = again.text;
    if (again.count > 0) best = { text: again.text, count: best.count + again.count };
  }
  return best;
}

const MAX_DECODE_LEVELS = 4;

function redactStable(input: string, opts: RedactOptions): RedactResult {
  const st: State = { count: 0 };
  let t = input;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const next = redactOnce(t, opts, st);
    if (next === t) break;
    t = next;
  }
  return { text: t, count: st.count };
}

const MAX_ROUNDS = 6;

/** A URL password that is a template (`%VAR%`, `${VAR}`, `$VAR`, `$(cmd)`, `{{var}}`), not a literal. `%21Xk...` and `$uper$ecret` are literals. */
function isUrlTemplate(pw: string): boolean {
  return /^(?:%[A-Z_][A-Z0-9_]*%|\$\{[^{}]*\}|\$\([^()]*\)|\$[A-Za-z_][A-Za-z0-9_]*|\{\{[^{}]*\}\}|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(pw);
}

function redactOnce(input: string, opts: RedactOptions, st: State): string {
  let t = input;

  t = redactPem(t, st);

  t = pass(t, st, URL_CREDS, ["://"], false, (g) => (isPlaceholder(g[2] as string) || isUrlTemplate(g[3] as string) ? null : `${g[1]}${ph("url-credentials")}@`));

  if (ANY_TOKEN_GATE.test(t)) {
    for (const p of TOKEN_PATTERNS) {
      t = pass(t, st, p.re, p.gate, false, (g) => (p.guard && !p.guard(g[0] as string) ? null : ph(p.kind)));
    }
  }

  t = redactUrlKey(t, st);

  t = pass(t, st, AUTH_HEADER, ["authorization"], true, redactAuthHeader);
  t = pass(t, st, BEARER, ["bearer"], true, (g) => (/\d/.test(g[2] as string) ? `${g[1]}${ph("bearer")}` : null));
  t = pass(t, st, AZURE_KEY, ["accountkey", "sharedaccesskey"], true, (g) => `${g[1]}${ph("azure-key")}`);

  t = redactCookieHeaders(t, st);

  if (opts.envFile) {
    t = redactEnvLines(t, st);
  }

  t = redactBlockScalars(t, st);
  if (opts.yamlPlainScalars !== false) t = redactPlainScalars(t, st);
  t = redactAssignRegions(t, st);
  t = redactNextLine(t, st);
  t = redactKeyNextLine(t, st);
  t = redactSecretTableCells(t, st);
  t = pass(t, st, CLI_FLAG, ["--", " -"], false, redactFlag);
  t = redactMysql(t, st);
  t = redactSshpass(t, st);
  t = redactCurl(t, st);
  t = redactToolFlag(t, st, DOCKER_LOGIN_P, "login");
  t = redactToolFlag(t, st, REDIS_A, "-cli");
  t = redactNetrc(t, st);
  t = redactLdap(t, st);
  t = redactHtpasswd(t, st);
  t = redactPgpass(t, st);
  t = redactDockerAuth(t, st);
  t = redactXml(t, st);
  t = redactFatArrow(t, st);
  t = redactEnvDefaults(t, st);

  t = pass(t, st, EMAIL, ["@"], false, redactEmail);

  if (opts.repoDir || opts.repoDirs?.length) {
    const dirs = [...new Set([opts.repoDir, ...(opts.repoDirs ?? [])].filter((d): d is string => !!d))].sort((a, b) => b.length - a.length);
    for (const d of dirs) t = replaceRepoDir(t, d, st);
  }
  t = pass(t, st, HOME_UNIX, ["/home/", "/users/"], true, () => "~");
  t = pass(t, st, HOME_WIN, [":\\users", ":/users"], true, () => "~");
  t = pass(t, st, HOME_ROOT, ["/root"], false, () => "~");

  const names = [...new Set((opts.usernames ?? []).filter((u) => u.length >= 3 && !GENERIC_NAMES.has(u.toLowerCase())))].sort();
  for (const name of names) t = replaceWord(t, name, "<user>", st);

  return redactEntropy(t, st);
}
