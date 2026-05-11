# Sandcastle Review Standards

These rules apply to reviewer, verifier, fixer, and re-review phases.

## Finding Bar

- Report one finding per root cause. Do not emit multiple findings for the same bug with different line numbers, symptoms, or test gaps.
- A finding must be directly supported by changed code in the branch.
- A blocking finding needs a concrete failure path: a reproducible command, an input/output failure, an exploit path, or code evidence showing deterministic breakage.
- If a concern depends on product policy, release process, team preference, or unavailable external context, treat it as non-blocking.

## Scope Discipline

- First infer the branch intent from the handoff, commits, and diff stat.
- Findings should match that intent unless the diff introduces a severe security, data loss, or automation failure.
- Scope drift can be noted only when unrelated changes materially increase risk or leave requested behavior incomplete.

## Duplicates

- Keep the clearest finding for a root cause.
- Duplicates should be rejected by the verifier as `false_positive`, with the duplicate relationship named in the rationale.

## Tests

- Missing tests are blocking only when they protect a concrete bug, regression, or safety contract introduced by this diff.
- Do not report generic coverage gaps.
- Suggested tests should cover observable behavior through the closest public interface, not implementation shape.

## Hardening And Architecture

- Defense-in-depth, hardening, and operational preferences are blocking only when the diff creates a concrete exploit path, data loss risk, unsafe publication path, broken automation, or unbounded operational cost.
- Architecture findings need behavior impact. If the issue is only "this would be cleaner", suppress it.

## Confidence

- `valid` requires high confidence from code evidence.
- Medium-confidence findings should be treated as advisory, not fixer input.
- Speculation is not a finding unless the severity would be P0 and the evidence chain is explicit.

## Re-review Scope

- Re-review verifies the original valid findings first.
- New findings are allowed only for concrete regressions introduced by the fix.
- Do not expand re-review into broad hardening, generic test coverage, or wishlist refactors.
