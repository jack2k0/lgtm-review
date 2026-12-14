# Security policy

## Scope

This policy covers the code on the default branch (`main`) during prerelease development. There is no released version yet; older commits, tags and forks are not covered.

## Reporting a vulnerability

Please keep the details out of anything public.

1. Go to the repository's [Security page](https://github.com/jack2k0/lgtm-review/security) and choose **Report a vulnerability** when GitHub offers it there.
2. If the private form is not offered, use an existing private maintainer contact if available. Otherwise, omit the topic and open an [Issue](https://github.com/jack2k0/lgtm-review/issues/new) that only asks for a private contact channel. Keep the title neutral, for example `Request for a private contact channel`.

Until a private channel is confirmed, the title and the body of an issue must omit:

- the finding itself,
- reproduction details,
- sample inputs,
- logs,
- credentials,
- personal data.

Session logs, exports and command output can contain all of these. Do not attach them to an issue.

Once the private channel is confirmed, please send the affected commit or version and a minimal report, with secrets, personal paths and session content removed.

Reference: [GitHub's guidance on private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).
