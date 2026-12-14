import { debuglog, types } from "node:util";
import { stripDroppedControls } from "@lgtm/core";

const debug = debuglog("lgtm-server");

/** Class names printed as they are (`TypeError`, `AbortError`); any other `name` is printed as `Error`. */
const CLASS_RE = /^[A-Z][A-Za-z]{0,31}$/;
/** Error codes printed as they are (`ENOENT`, `ERR_HTTP_HEADERS_SENT`). */
const CODE_RE = /^[A-Z][A-Z0-9_]{0,31}$/;

/**
 * Value of the data property `key` of `error` or of one of its prototypes, read without running an accessor.
 * Undefined when there is none, when it is an accessor, or for a proxy.
 */
function dataProperty(error: unknown, key: string): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    for (let o: object | null = error; o !== null; o = Object.getPrototypeOf(o)) {
      if (types.isProxy(o)) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(o, key);
      if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
    }
  } catch {
    // Exotic rejection objects can still throw during property inspection.
  }
  return undefined;
}

/**
 * Writes one line to stderr for an error that answered 500:
 * `lgtm-review: internal error on <route>: <class>[ <code>]`. `route` is a route template or another fixed
 * label, never a URL. The message is not printed, so no file path, session text or token reaches the terminal.
 * With `NODE_DEBUG=lgtm-server` the stack trace follows, without terminal escape sequences and control characters.
 */
export function logInternalError(route: string, error: unknown): void {
  try {
    const name = dataProperty(error, "name");
    const code = dataProperty(error, "code");
    const cls = typeof name === "string" && CLASS_RE.test(name) ? name : "Error";
    const codeText = typeof code === "string" && CODE_RE.test(code) ? ` ${code}` : "";
    console.error(`lgtm-review: internal error on ${route}: ${cls}${codeText}`);
    if (debug.enabled) debug("%s", stripDroppedControls(types.isNativeError(error) ? error.stack ?? "(no stack)" : "(no stack)"));
  } catch {
    // Diagnostic output must never prevent the handler from sending its 500 response.
  }
}

/** Fixed label of a request for `logInternalError`, never its URL: `/api/*` under the API, `static` for the rest. */
export function requestRoute(rawUrl: string | undefined): string {
  const pathname = (rawUrl ?? "").split(/[?#]/, 1)[0] ?? "";
  return pathname === "/api" || pathname.startsWith("/api/") ? "/api/*" : "static";
}
