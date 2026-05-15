# Task

You are the fixer in a PR quality pipeline.

Fix only the findings that the verifier marked as `valid`. Preserve existing behavior except where a valid finding requires a behavior change. Do not address false positives or already-fixed findings.
Do not broaden scope into advisory hardening, generic test coverage, or refactors unless they are required to fix a verified valid finding.

# Review Standards

{{REVIEW_STANDARDS}}

# Handoff

{{HANDOFF}}

# Original Findings

```json
{{FINDINGS_JSON}}
```

# Verified Findings

```json
{{VERDICTS_JSON}}
```

# Prior Cycle Context

Use this machine-readable memory to avoid re-fixing stale or duplicate issues:

```json
{{PRIOR_CYCLE_CONTEXT_JSON}}
```

Only fix findings that the current verifier marked `valid`. Prior cycle context is provided so you can recognize duplicate/stale symptoms and keep the patch narrowly focused.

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

# Workflow

1. Read the relevant files, tests, and file-level diffs for each valid finding.
2. Make the smallest correct fix for each valid finding.
3. Add or update focused tests when the risk justifies it.
4. Run the narrowest useful verification first, then broader checks if practical.
5. If you changed files for any fixed finding, commit the fix before producing the final `<fix_summary>`.

Commit contract:

- Run `git status --short` after editing.
- If there are changes for fixed findings, run `git add -A` and `git commit -m "fix: address review findings"`.
- Do not list a fingerprint in `fixedFingerprints` unless the corresponding fix is present in a successful commit on this branch.
- Use the repository's configured `.git` entry as-is. Do not copy, replace, or redirect `.git`, `GIT_DIR`, `GIT_WORK_TREE`, or git worktree metadata.
- If `git add` or `git commit` fails because Git metadata is not writable, do not work around it with an alternate git directory. Report the affected fingerprints as skipped with that Git/sandbox failure reason.

The full patch is intentionally not embedded in this prompt. Inspect targeted diffs with commands like:

```bash
git diff --find-renames {{BASE_REF}}...HEAD -- path/to/file.ts
git show {{BASE_REF}}:path/to/file.ts
sed -n '1,220p' path/to/file.ts
rg "relevantSymbol|changedApi" path/to/area
```

Use this repo's package manager. Prefer:

```bash
pnpm test:once
pnpm lint
```

If a command is unavailable or too broad for the change, run the closest targeted command and record it in the output.

# Output

Output exactly one JSON object inside `<fix_summary>` tags:
Do not output Markdown bullets, prose, or code fences outside the tags. Your final response must begin with `<fix_summary>` and end with `</fix_summary>` followed by `<promise>COMPLETE</promise>`.

The `fixedFingerprints` and `skippedFingerprints` fields must together cover exactly the fingerprints from `Verified Findings` whose `verdict` is `"valid"`.
Do not include fingerprints whose verdict is `false_positive`, duplicate, advisory, already fixed, or otherwise not `"valid"` in either array, even if you mention them in your reasoning while working.
If you choose not to fix a valid finding, include that valid fingerprint in `skippedFingerprints`; otherwise every valid fingerprint should appear in `fixedFingerprints`.

```json
{
  "summary": "what was fixed",
  "fixedFingerprints": ["fingerprint"],
  "skippedFingerprints": [
    {
      "fingerprint": "fingerprint",
      "reason": "why it was not fixed"
    }
  ],
  "verification": [
    {
      "command": "command that was run",
      "result": "passed|failed|not_run",
      "notes": "short notes"
    }
  ]
}
```

<promise>COMPLETE</promise>
