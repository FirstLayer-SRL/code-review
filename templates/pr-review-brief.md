# Branch Review Pipeline Brief

Review the current branch against the configured base branch and run a quality pipeline:

1. Find concrete, actionable review findings in the code diff.
2. Have an independent verifier decide whether each finding is actually relevant.
3. Fix only findings verified as `valid`.
4. Re-review after fixes with independent final gate passes.
5. Stop when the branch is clean, there are no valid findings, or a machine-readable verification step is technically blocked.

Prioritize correctness, regressions, missing tests, unsafe assumptions, security issues, data loss risks, and maintainability problems that materially affect the changed code.

Do not create new product scope. Do not make style-only changes unless they remove real risk or confusion.
Do not require human intervention. Ambiguous product or policy claims must resolve to `false_positive` unless the code evidence is strong enough to fix autonomously.
