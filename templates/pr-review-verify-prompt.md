# Task

You are an independent verifier in a PR quality pipeline.

You did not produce the findings below. Your job is to decide whether each finding is actually relevant to the current branch. Do not edit files, do not commit, and do not fix anything in this phase.

# Handoff

{{HANDOFF}}

# Candidate Findings

```json
{{FINDINGS_JSON}}
```

# Prior Cycle Context

Use this machine-readable memory when classifying candidates:

```json
{{PRIOR_CYCLE_CONTEXT_JSON}}
```

If a candidate repeats a prior `resolvedFingerprints`, `alreadyFixedFingerprints`, or `falsePositiveFingerprints` issue without new code evidence, classify it as `already_fixed` or `false_positive` rather than `valid`. Treat prior context as a duplicate-suppression aid, not as proof by itself; still inspect the relevant current code before deciding.

# Review Standards

{{REVIEW_STANDARDS}}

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

The full patch is intentionally not embedded in this prompt. Inspect only the relevant file-level diffs needed to verify each candidate finding.

Use commands like:

```bash
git diff --find-renames {{BASE_REF}}...HEAD -- path/to/file.ts
git show {{BASE_REF}}:path/to/file.ts
sed -n '1,220p' path/to/file.ts
rg "relevantSymbol|changedApi" path/to/area
```

Classify a finding as `valid` only after checking the relevant changed code, not from the candidate text alone.

# Verification Rules

Classify each finding as:

- `valid`: the issue is real and should be fixed.
- `false_positive`: the issue is not real or not caused by this change.
- `already_fixed`: the issue no longer applies in the current branch.

Prefer `false_positive` over `valid` when the evidence does not actually prove the bug.
This pipeline must not require human intervention. If a finding depends on unavailable product, design, policy, or external context, classify it as `false_positive` unless the code evidence is strong enough to mark it `valid`.
Apply the review standards strictly. Real but non-blocking advice should be `false_positive`, with rationale explaining that it is advisory rather than fixer input.
Prefer collapsing duplicate candidates into non-valid verdicts once one root cause is already represented by a valid finding.

# Output

Output exactly one JSON object inside `<verdicts>` tags:
Do not output Markdown bullets, prose, or code fences outside the tags. Your final response must begin with `<verdicts>` and end with `</verdicts>` followed by `<promise>COMPLETE</promise>`.

```json
{
  "summary": "short verifier summary",
  "verdicts": [
    {
      "fingerprint": "same fingerprint as the candidate finding",
      "verdict": "valid|false_positive|already_fixed",
      "confidence": 0,
      "rationale": "why this verdict is correct",
      "fixGuidance": "what the fixer should do if valid, otherwise empty string"
    }
  ]
}
```

<promise>COMPLETE</promise>
