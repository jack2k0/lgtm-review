# Capture a synthetic browser failure

On 53a6f86 Chromium runs with zero retries and records only the first retry. A failed keyboard walk therefore loses its trace before anyone can inspect focus. Retain the failing attempt and upload only its synthetic trace in the e2e job.
