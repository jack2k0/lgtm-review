# Reduce repeated scans of escaped log lines

On b76f739, macOS CI job 150635339198 took 575.94 ms in the existing one-megabyte escaped-lines regression at redact.perf.test.ts:216. The ceiling remains 500 ms. Preserve redaction results, including the number of replacements, on arbitrary input.
