# K8 browser accessibility — phase brief

One phase, based on S-58 `1c1b186866c20a51fee88fa93821cf7967a0fbda`, fixes the browser fixture's physical path, long repository path wrapping and immediate keyboard focus restoration, adds a real accessible render error boundary with retry, and verifies the actual browser flow and populated Git view with axe. Add only pinned `axe-core` as a web dev dependency. Preserve route behavior and S-58 Play loading/error Escape behavior; no schema, golden or CI changes. Run targeted regressions against the base, browser and project checks, plus both main-relative and isolated gates.

Use the shared project-directory helper, test empty and populated long paths, and exercise delayed focus without stealing it. Verify the actual React root omits thrown values in console and page error output and preserves the refreshed token during retry. Evaluate local axe source without weakening CSP.
