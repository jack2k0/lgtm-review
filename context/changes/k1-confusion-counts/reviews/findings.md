reviewers: claude-opus-5-5

findings: none

Independent Medium review of b76f739..70acb6e by claude-opus-5-5 (author gpt-6.1-sol). Checked that each observation lands in exactly one matrix cell only when both reference and prediction are resolved, that unresolved and missing margins overlap only through their explicit cross counters, that assigned checked partitions into true, confirmed false and unconfirmed (unresolved reference or extra), that B pools A and C row by row, that duplicate keys are rejected across both arrays and layers, and that every validation failure surfaces as the constant error without echoing input. Output holds only aggregate counts; no ratios, estimators or decisions.
