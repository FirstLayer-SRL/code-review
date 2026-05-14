# Task

You are the first reviewer in a PR quality pipeline.

Review the current branch against `{{BASE_REF}}` using the handoff below. Find concrete, actionable issues in the diff. Do not edit files, do not commit, and do not fix anything in this phase.

# Review Profile

You are the `{{REVIEW_PROFILE}}` reviewer in a parallel review ensemble.

- `security`: prioritize secrets, auth, injection, data exposure, untrusted code execution, and unsafe external I/O.
- `correctness`: prioritize behavioral regressions, control flow bugs, state corruption, and incorrect edge handling.
- `tests`: prioritize missing or insufficient tests for changed behavior, especially regressions that can recur.
- `architecture`: prioritize maintainability, API contracts, operational reliability, and brittle orchestration.

Stay within your profile, but still report any severe issue you discover.

# Review Standards

{{REVIEW_STANDARDS}}

# Handoff

{{HANDOFF}}

# Prior Cycle Context

Use this machine-readable memory to reduce duplicate review noise across cycles:

```json
{{PRIOR_CYCLE_CONTEXT_JSON}}
```

If a prior cycle already lists a finding as `resolvedFingerprints`, `alreadyFixedFingerprints`, or `falsePositiveFingerprints`, do not report it again unless you can point to a concrete regression in the current branch state. If a prior cycle lists `remainingFindings`, focus on whether those exact issues still remain before expanding into new territory.

# Current Branch Context

## Status

!`git status --short`

## Commits Under Review

!`git log --oneline {{BASE_REF}}..HEAD`

## Diff Stat

!`git diff --stat {{BASE_REF}}...HEAD`

## Changed Files

!`git diff --name-status --find-renames {{BASE_REF}}...HEAD`

## Largest File Deltas

!`git diff --numstat {{BASE_REF}}...HEAD | sort -nr | head -n 80`

# Diff Inspection Workflow

The full patch is intentionally not embedded in this prompt. Inspect the diff incrementally from inside the sandbox.

Use commands like:

```bash
git diff --find-renames {{BASE_REF}}...HEAD -- path/to/file.ts
git diff --find-renames {{BASE_REF}}...HEAD -- path/to/directory
git show {{BASE_REF}}:path/to/file.ts
sed -n '1,220p' path/to/file.ts
rg "relevantSymbol|changedApi" path/to/area
```

Review enough file-level diffs to substantiate every finding you return. Do not report a finding from the stat/name list alone.

# Scope Check

Before reporting findings, infer the intended scope from the handoff, commits, and diff stat. Use that scope to suppress advisory findings and unrelated hardening. Report scope drift only when it creates a concrete risk or leaves requested behavior incomplete.

# Noise Control

Prefer fewer, higher-confidence findings over broad issue lists. Group one root cause into one finding even if it affects multiple files. Do not split duplicates by reviewer profile, line movement, or symptom wording.

# Review Criteria

Look for correctness bugs, regressions, unsafe assumptions, security issues, data loss risks, and maintainability problems that materially affect the change.

Avoid style-only findings unless they hide a real bug or make the code meaningfully harder to maintain.
Return all actionable findings you can substantiate in this pass. Do not stop after the first issue.

# Output

Output exactly one JSON object inside `<findings>` tags:
Do not output Markdown bullets, prose, or code fences outside the tags. Your final response must begin with `<findings>` and end with `</findings>` followed by `<promise>COMPLETE</promise>`.

```json
{
  "summary": "short review summary",
  "findings": [
    {
      "fingerprint": "path:line:category",
      "severity": "P0|P1|P2|P3",
      "confidence": 0,
      "title": "short title",
      "evidence": "specific evidence from the diff or code",
      "affectedFiles": ["path/to/file.ts"],
      "reproductionCommand": "optional command, or empty string",
      "expectedFailure": "optional expected failure, or empty string",
      "suggestedFix": "concrete fix"
    }
  ]
}
```

Use an empty `findings` array if there are no actionable findings.

<promise>COMPLETE</promise>
