# Baseline `pnpm audit` on e75f5de (before overrides)

Recorded before lockfile regeneration. Both commands exit 1.

## `pnpm audit`

4 vulnerabilities found
Severity: 2 moderate | 1 high | 1 critical

- critical: vite (`>=4.0.0 <6.4.6`, patched `>=6.4.6`) GHSA-p4f5-76q4-ffq7
- high: parse5 (`>=7.0.0 <8.1.1`, patched `>=8.1.1`) GHSA-wp8c-jm64-5g84
- moderate: node-semver ReDoS in range parsing, semver 7 (`>=7.0.0 <7.8.6`, patched `>=7.8.6`) GHSA-rfgr-cjwv-66j6
- moderate: node-semver ReDoS, semver 6 (`>=6.0.0 <6.3.2`, patched `>=6.3.2`) GHSA-rfgr-cjwv-66j6

## `pnpm audit --audit-level=high`

Same four findings summarized as: 4 vulnerabilities found, Severity: 2 moderate | 1 high | 1 critical. Exit 1.
