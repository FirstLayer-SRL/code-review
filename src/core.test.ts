import { execFile as execFileWithCallback } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { describe, expect, test, vi } from "vitest";

import {
  aggregateCycleFindings,
  aggregateFindings,
  aggregateRereviews,
  assertValidFixSummaryOutput,
  assertValidFindingsOutput,
  assertValidPullRequestDescriptionOutput,
  buildCachedPnpmInstallCommand,
  buildCheckedSetupScript,
  buildCyclePromptContext,
  buildCodexPrintCommand,
  buildGitWritableProbeCommand,
  buildPullRequestBaseBranch,
  buildWritableGitMountPlan,
  createReviewWorktreeName,
  createSidecarBranchName,
  decidePullRequestPublication,
  decideReviewFinalization,
  DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
  extractMarkdownFindings,
  extractTaggedJson,
  findWorktreePathForBranch,
  isBranchCheckedOutInWorktrees,
  isPathInsideDirectory,
  isReviewBranch,
  isReviewRuntimeWorktreePathForWorkspace,
  parseGitWorktrees,
  resolveParentGitDir,
  validateFixerCommitContract,
  withSidecarSandbox,
  validateVerifierVerdicts,
} from "./core.mjs";

const execFile = promisify(execFileWithCallback);

const candidateFindings = {
  findings: [
    {
      fingerprint: "src/alpha.ts:10:first",
      severity: "P2",
      confidence: 0.8,
      title: "First finding",
      evidence: "First finding evidence",
      affectedFiles: ["src/alpha.ts"],
      suggestedFix: "Fix the first issue",
    },
    {
      fingerprint: "src/beta.ts:20:second",
      severity: "P3",
      confidence: 0.7,
      title: "Second finding",
      evidence: "Second finding evidence",
      affectedFiles: ["src/beta.ts"],
      suggestedFix: "Fix the second issue",
    },
  ],
};

describe("validateVerifierVerdicts", () => {
  test("accepts exactly one verdict for each candidate finding and extracts valid fingerprints", () => {
    const result = validateVerifierVerdicts(candidateFindings, {
      verdicts: [
        {
          fingerprint: "src/alpha.ts:10:first",
          verdict: "valid",
        },
        {
          fingerprint: "src/beta.ts:20:second",
          verdict: "false_positive",
        },
      ],
    });

    expect(result.errors).toEqual([]);
    expect([...result.validFingerprints]).toEqual(["src/alpha.ts:10:first"]);
  });

  test("blocks malformed verifier entries without dereferencing them", () => {
    const result = validateVerifierVerdicts(
      {
        findings: [
          {
            fingerprint: "src/example.ts:12:null-verdict",
            severity: "P2",
            confidence: 0.9,
            title: "Malformed verdict coverage",
            evidence: "Malformed verdict evidence",
            affectedFiles: ["src/example.ts"],
            suggestedFix: "Reject malformed verdicts",
          },
        ],
      },
      {
        verdicts: [null],
      },
    );

    expect(result.errors).toContain("Verifier verdict entry must be an object.");
    expect(result.errors).toContain("Verifier omitted fingerprint: src/example.ts:12:null-verdict");
    expect([...result.validFingerprints]).toEqual([]);
  });

  test.each([
    {
      name: "non-array verdicts",
      verdicts: {},
      expectedErrors: [
        "Verifier output must include a verdicts array.",
        "Verifier omitted fingerprint: src/alpha.ts:10:first",
        "Verifier omitted fingerprint: src/beta.ts:20:second",
      ],
    },
    {
      name: "unknown fingerprint",
      verdicts: [
        { fingerprint: "src/alpha.ts:10:first", verdict: "valid" },
        { fingerprint: "src/beta.ts:20:second", verdict: "already_fixed" },
        { fingerprint: "src/gamma.ts:30:unknown", verdict: "valid" },
      ],
      expectedErrors: ["Verifier returned unknown fingerprint: src/gamma.ts:30:unknown"],
    },
    {
      name: "duplicate fingerprint",
      verdicts: [
        { fingerprint: "src/alpha.ts:10:first", verdict: "valid" },
        { fingerprint: "src/alpha.ts:10:first", verdict: "false_positive" },
        { fingerprint: "src/beta.ts:20:second", verdict: "already_fixed" },
      ],
      expectedErrors: ["Verifier returned duplicate fingerprint: src/alpha.ts:10:first"],
    },
    {
      name: "invalid verdict",
      verdicts: [
        { fingerprint: "src/alpha.ts:10:first", verdict: "maybe" },
        { fingerprint: "src/beta.ts:20:second", verdict: "valid" },
      ],
      expectedErrors: ["Verifier returned invalid verdict for src/alpha.ts:10:first: maybe"],
    },
    {
      name: "omitted fingerprint",
      verdicts: [{ fingerprint: "src/alpha.ts:10:first", verdict: "valid" }],
      expectedErrors: ["Verifier omitted fingerprint: src/beta.ts:20:second"],
    },
  ])("blocks $name", ({ verdicts, expectedErrors }) => {
    const result = validateVerifierVerdicts(candidateFindings, { verdicts });

    for (const error of expectedErrors) {
      expect(result.errors).toContain(error);
    }
  });
});

describe("aggregateFindings", () => {
  test("deduplicates reviewer findings and preserves contributing profiles", () => {
    const result = aggregateFindings([
      {
        profile: "security",
        output: {
          summary: "Security pass",
          findings: [
            {
              fingerprint: "src/auth.ts:20:token-leak",
              severity: "P1",
              confidence: 0.72,
              title: "Token leaks",
              evidence: "Security evidence",
              affectedFiles: ["src/auth.ts"],
              suggestedFix: "Keep tokens out of logs",
            },
          ],
        },
      },
      {
        profile: "correctness",
        output: {
          summary: "Correctness pass",
          findings: [
            {
              fingerprint: "src/auth.ts:20:token-leak",
              severity: "P1",
              confidence: 0.91,
              title: "Token leaks",
              evidence: "Correctness evidence",
              affectedFiles: ["src/auth.ts"],
              suggestedFix: "Keep tokens out of logs",
            },
          ],
        },
      },
    ]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings![0]).toMatchObject({
      fingerprint: "src/auth.ts:20:token-leak",
      confidence: 0.91,
      sourceProfiles: ["security", "correctness"],
    });
    expect(result.summary).toContain("1 unique finding");
  });

  test("rejects reviewer output with a missing findings array", () => {
    expect(() =>
      aggregateFindings([
        {
          profile: "correctness",
          output: {} as never,
        },
      ]),
    ).toThrow("correctness reviewer output.findings must be an array.");
  });

  test("rejects malformed reviewer finding entries instead of dropping them", () => {
    expect(() =>
      assertValidFindingsOutput(
        {
          findings: [
            {
              title: "Missing fingerprint",
            },
          ],
        },
        "security reviewer output",
      ),
    ).toThrow("security reviewer output.findings[0].fingerprint must be a non-empty string.");
  });

  test("rejects reviewer findings that omit required contract fields", () => {
    expect(() =>
      assertValidFindingsOutput(
        {
          findings: [
            {
              fingerprint: "src/example.ts:1:missing-fields",
            },
          ],
        },
        "tests reviewer output",
      ),
    ).toThrow("tests reviewer output.findings[0].severity must be one of P0, P1, P2, P3.");
  });

  test.each([
    {
      name: "invalid severity",
      finding: {
        fingerprint: "src/example.ts:1:bad-severity",
        severity: "P4",
        confidence: 0.5,
        title: "Bad severity",
        evidence: "Evidence",
        affectedFiles: ["src/example.ts"],
        suggestedFix: "Use a valid severity",
      },
      expected: "strict reviewer output.findings[0].severity must be one of P0, P1, P2, P3.",
    },
    {
      name: "confidence below range",
      finding: {
        fingerprint: "src/example.ts:1:bad-confidence",
        severity: "P2",
        confidence: -0.1,
        title: "Bad confidence",
        evidence: "Evidence",
        affectedFiles: ["src/example.ts"],
        suggestedFix: "Use a valid confidence",
      },
      expected: "strict reviewer output.findings[0].confidence must be a number between 0 and 1.",
    },
    {
      name: "empty affected files",
      finding: {
        fingerprint: "src/example.ts:1:no-files",
        severity: "P2",
        confidence: 0.5,
        title: "Missing files",
        evidence: "Evidence",
        affectedFiles: [],
        suggestedFix: "Include affected files",
      },
      expected:
        "strict reviewer output.findings[0].affectedFiles must be a non-empty array of non-empty strings.",
    },
  ])("rejects $name", ({ finding, expected }) => {
    expect(() =>
      assertValidFindingsOutput(
        {
          findings: [finding],
        },
        "strict reviewer output",
      ),
    ).toThrow(expected);
  });
});

describe("aggregateCycleFindings", () => {
  test("carries remaining final-gate findings into the next cycle", () => {
    const result = aggregateCycleFindings(
      [
        {
          profile: "security",
          output: {
            summary: "No fresh findings",
            findings: [],
          },
        },
      ],
      [
        {
          fingerprint: "src/fix.ts:10:still-present",
          severity: "P1",
          confidence: 0.92,
          title: "Remaining issue",
          evidence: "The previous final gate found this still present.",
          affectedFiles: ["src/fix.ts"],
          suggestedFix: "Fix the remaining issue",
        },
      ],
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings?.[0]).toMatchObject({
      fingerprint: "src/fix.ts:10:still-present",
      sourceProfiles: ["prior-rereview"],
    });
  });
});

describe("aggregateRereviews", () => {
  test("keeps the final gate blocked when any independent re-review finds a remaining issue", () => {
    const result = aggregateRereviews([
      {
        profile: "resolution",
        output: {
          summary: "Original findings resolved",
          allValidFindingsResolved: true,
          remainingFindings: [],
          stopReason: "clean",
        },
      },
      {
        profile: "edge-cases",
        output: {
          summary: "Malformed input regression remains",
          allValidFindingsResolved: true,
          remainingFindings: [
            {
              fingerprint: "src/verifier.ts:44:null-verdict",
              severity: "P2",
              confidence: 0.88,
              title: "Malformed verdict crashes",
              evidence: "The validator records an error and then reads the raw null verdict.",
              affectedFiles: ["src/verifier.ts"],
              suggestedFix: "Build valid fingerprints only from typed verdict entries.",
            },
          ],
          stopReason: "remaining_findings",
        },
      },
    ]);

    expect(result.stopReason).toBe("remaining_findings");
    expect(result.remainingFindings).toHaveLength(1);
    expect(result.remainingFindings![0]).toMatchObject({
      fingerprint: "src/verifier.ts:44:null-verdict",
      sourceProfiles: ["edge-cases"],
    });
  });

  test("blocks disallowed human-intervention stop reasons", () => {
    const result = aggregateRereviews([
      {
        profile: "resolution",
        output: {
          summary: "Cannot decide without a person",
          allValidFindingsResolved: true,
          remainingFindings: [],
          stopReason: "needs_human",
        },
      },
    ]);

    expect(result.stopReason).toBe("verification_blocked");
    expect(result.summary).toContain("malformed re-review");
  });

  test("blocks incomplete re-review output instead of treating it as clean", () => {
    const result = aggregateRereviews([
      {
        profile: "resolution",
        output: {
          summary: "Incomplete",
          stopReason: "remaining_findings",
        },
      } as never,
    ]);

    expect(result.stopReason).toBe("verification_blocked");
    expect(result.summary).toContain("allValidFindingsResolved must be a boolean");
    expect(result.summary).toContain("remainingFindings must be an array");
  });

  test("blocks stop reasons that conflict with the remaining findings payload", () => {
    const result = aggregateRereviews([
      {
        profile: "edge-cases",
        output: {
          summary: "Conflicting",
          allValidFindingsResolved: true,
          remainingFindings: [
            {
              fingerprint: "src/problem.ts:1:still-present",
              severity: "P2",
              confidence: 0.8,
              title: "Still present",
              evidence: "This is still present.",
              affectedFiles: ["src/problem.ts"],
              suggestedFix: "Fix it",
            },
          ],
          stopReason: "clean",
        },
      },
    ]);

    expect(result.stopReason).toBe("verification_blocked");
    expect(result.summary).toContain("clean conflicts with non-empty remainingFindings");
  });
});

describe("assertValidFixSummaryOutput", () => {
  const validFingerprints = new Set(["src/alpha.ts:10:first", "src/beta.ts:20:second"]);

  test("accepts exact fixed and skipped coverage of valid fingerprints", () => {
    expect(
      assertValidFixSummaryOutput(
        {
          summary: "Fixed one and skipped one.",
          fixedFingerprints: ["src/alpha.ts:10:first"],
          skippedFingerprints: [
            {
              fingerprint: "src/beta.ts:20:second",
              reason: "No code path remains after verifier update.",
            },
          ],
          verification: [
            {
              command: "pnpm vitest run src/core.test.ts",
              result: "passed",
              notes: "Focused tests passed.",
            },
          ],
        },
        validFingerprints,
      ),
    ).toMatchObject({
      fixedFingerprints: ["src/alpha.ts:10:first"],
    });
  });

  test("rejects null fix summaries", () => {
    expect(() => assertValidFixSummaryOutput(null, validFingerprints)).toThrow(
      "Fix summary must be an object.",
    );
  });

  test("rejects missing fixed fingerprint arrays", () => {
    expect(() =>
      assertValidFixSummaryOutput(
        {
          summary: "Incomplete",
          skippedFingerprints: [],
          verification: [],
        },
        validFingerprints,
      ),
    ).toThrow("Fix summary.fixedFingerprints must be an array.");
  });

  test("rejects invalid verification result values", () => {
    expect(() =>
      assertValidFixSummaryOutput(
        {
          summary: "Bad verification",
          fixedFingerprints: ["src/alpha.ts:10:first", "src/beta.ts:20:second"],
          skippedFingerprints: [],
          verification: [
            {
              command: "pnpm test",
              result: "ok",
              notes: "Invalid result value.",
            },
          ],
        },
        validFingerprints,
      ),
    ).toThrow("Fix summary.verification[0].result must be one of passed, failed, not_run.");
  });

  test("rejects uncovered valid fingerprints", () => {
    expect(() =>
      assertValidFixSummaryOutput(
        {
          summary: "Incomplete coverage",
          fixedFingerprints: ["src/alpha.ts:10:first"],
          skippedFingerprints: [],
          verification: [],
        },
        validFingerprints,
      ),
    ).toThrow("Fix summary omitted valid fingerprint: src/beta.ts:20:second");
  });
});

describe("validateFixerCommitContract", () => {
  test("rejects fixed findings when the fixer produced no commits", () => {
    expect(
      validateFixerCommitContract(
        {
          summary: "Fixed one finding.",
          fixedFingerprints: ["src/alpha.ts:10:first"],
          skippedFingerprints: [],
          verification: [],
        },
        [],
      ),
    ).toEqual(["Fixer marked 1 finding(s) fixed but produced no commits."]);
  });

  test("accepts skipped-only summaries without commits", () => {
    expect(
      validateFixerCommitContract(
        {
          summary: "Skipped the valid finding.",
          fixedFingerprints: [],
          skippedFingerprints: [
            {
              fingerprint: "src/alpha.ts:10:first",
              reason: "Could not reproduce.",
            },
          ],
          verification: [],
        },
        [],
      ),
    ).toEqual([]);
  });
});

describe("buildCyclePromptContext", () => {
  test("summarizes prior cycle state for prompt context", () => {
    const result = buildCyclePromptContext({
      cycle: 2,
      findings: candidateFindings,
      verdicts: {
        verdicts: [
          {
            fingerprint: "src/alpha.ts:10:first",
            verdict: "valid",
          },
          {
            fingerprint: "src/beta.ts:20:second",
            verdict: "already_fixed",
          },
        ],
      },
      fixSummary: {
        summary: "Fixed alpha.",
        fixedFingerprints: ["src/alpha.ts:10:first"],
        skippedFingerprints: [],
        verification: [],
      },
      rereview: {
        summary: "Clean.",
        allValidFindingsResolved: true,
        remainingFindings: [],
        stopReason: "clean",
      },
    });

    expect(result).toMatchObject({
      cycle: 2,
      validFindings: [
        {
          fingerprint: "src/alpha.ts:10:first",
          title: "First finding",
          affectedFiles: ["src/alpha.ts"],
        },
      ],
      fixedFingerprints: ["src/alpha.ts:10:first"],
      resolvedFingerprints: ["src/alpha.ts:10:first"],
      alreadyFixedFingerprints: ["src/beta.ts:20:second"],
      falsePositiveFingerprints: [],
      remainingFindings: [],
    });
  });
});

describe("extractTaggedJson", () => {
  test("parses valid tagged JSON", () => {
    expect(extractTaggedJson("<verdicts>{\"verdicts\":[]}</verdicts>", "verdicts")).toEqual({
      verdicts: [],
    });
  });

  test("parses fenced tagged JSON", () => {
    expect(
      extractTaggedJson("<findings>```json\n{\"findings\":[]}\n```</findings>", "findings"),
    ).toEqual({
      findings: [],
    });
  });

  test("throws for missing non-findings tags", () => {
    expect(() => extractTaggedJson("{}", "rereview")).toThrow("Missing <rereview> JSON output");
  });

  test("throws for malformed tagged JSON", () => {
    expect(() => extractTaggedJson("<findings>{not json}</findings>", "findings")).toThrow();
  });

  test("recovers simple Markdown findings when findings tags are missing", () => {
    const result = extractTaggedJson(
      "- **P2** [app.ts](/home/agent/workspace/app.ts:3) has a real issue. Fix it.",
      "findings",
    );

    expect(result).toMatchObject({
      findings: [
        {
          fingerprint: "app.ts:1:markdown-review",
          severity: "P2",
          affectedFiles: ["app.ts"],
        },
      ],
    });
  });
});

describe("extractMarkdownFindings", () => {
  test("returns an empty findings array when Markdown is not parseable as findings", () => {
    expect(extractMarkdownFindings("plain prose")).toMatchObject({
      findings: [],
    });
  });
});

describe("buildCodexPrintCommand", () => {
  test("builds the required Codex command contract without leaking auth in argv", () => {
    const result = buildCodexPrintCommand({
      prompt: "Review the diff",
      authPayload: "base64-secret-auth",
      model: "gpt-5.5",
      effort: "xhigh",
      sandboxMode: "read-only",
      serviceTier: "fast",
      envExcludes: DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
    });

    expect(result.command).toContain("codex --ask-for-approval never --sandbox");
    expect(result.command).toContain("read-only");
    expect(result.command).toContain("exec --ephemeral --ignore-user-config --json");
    expect(result.command).toContain("-m");
    expect(result.command).toContain("gpt-5.5");
    expect(result.command).toContain("service_tier");
    expect(result.command).toContain("fast");
    expect(result.command).toContain("shell_environment_policy.exclude");
    expect(result.command).toContain("CODEX_AUTH");
    expect(result.command).toContain("OPENAI_*");
    expect(result.command).toContain("CODEX_HOME=\"$codex_home\"");
    expect(result.command).toContain("base64 -d > \"$codex_home/auth.json\"");
    expect(result.command).toContain("chmod 600 \"$codex_home/auth.json\"");
    expect(result.command).not.toMatch(/(^|[;\s])HOME="\$codex_home"/);
    expect(result.command).not.toContain("mkfifo");
    expect(result.command).not.toContain("auth_writer_pid");
    expect(result.command).not.toContain("&;");
    expect(result.command).not.toContain("base64-secret-auth");
    expect(result.stdin).toBe("base64-secret-auth\nReview the diff");
  });

  test("builds a shell command that parses after writing auth to a temporary file", async () => {
    const result = buildCodexPrintCommand({
      prompt: "Review the diff",
      authPayload: "base64-secret-auth",
      model: "gpt-5.5",
      effort: "xhigh",
      sandboxMode: "read-only",
      envExcludes: DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
    });

    await expect(execFile("sh", ["-n", "-c", result.command])).resolves.toMatchObject({});
  });

  test("uses phase sandbox modes in the generated command", () => {
    const command = buildCodexPrintCommand({
      prompt: "",
      authPayload: "auth",
      model: "gpt-5.5",
      effort: "high",
      sandboxMode: "workspace-write",
    }).command;

    expect(command).toContain("--sandbox");
    expect(command).toContain("workspace-write");
  });
});

describe("writable sandbox git mounts", () => {
  test("derives review worktree names for the runtime worktree provider", () => {
    expect(createReviewWorktreeName("review/run/run-1")).toBe(
      "review-run-run-1",
    );
    expect(
      createReviewWorktreeName("review/sidecar/run-1/review-1-tests"),
    ).toBe("review-sidecar-run-1-review-1-tests");
  });

  test("resolves the parent git directory from a worktree gitdir file", () => {
    expect(
      resolveParentGitDir({
        gitEntryPath: "/repo/worktree/.git",
        gitEntryType: "file",
        gitEntryContent: "gitdir: /repo/.git/worktrees/review-run-run\n",
      }),
    ).toBe("/repo/.git");
  });

  test("builds mounts that keep git writes inside the sandbox workspace", () => {
    const plan = buildWritableGitMountPlan({
      gitEntryPath: "/repo/worktree/.git",
      gitEntryType: "file",
      gitEntryContent: "gitdir: /repo/.git/worktrees/conakry\n",
      sandboxGitFileHostPath: "/repo/worktree/.context/review-runs/run/sandbox.git",
      worktreeName: "review-run-run",
    });

    expect(plan.gitFileContent).toBe(
      "gitdir: /home/agent/workspace/.context/review/sandbox-git/worktrees/review-run-run\n",
    );
    expect(plan.mounts).toEqual([
      {
        hostPath: "/repo/.git",
        sandboxPath: "/home/agent/workspace/.context/review/sandbox-git",
      },
      {
        hostPath: "/repo/worktree/.context/review-runs/run/sandbox.git",
        sandboxPath: "/home/agent/workspace/.git",
        readonly: true,
      },
    ]);
  });

  test("uses a main repository .git directory directly", () => {
    const plan = buildWritableGitMountPlan({
      gitEntryPath: "/repo/.git",
      gitEntryType: "directory",
      sandboxGitFileHostPath: "/repo/.context/review-runs/run/sandbox.git",
      worktreeName: "review-run-run",
    });

    expect(plan.mounts[0]).toEqual({
      hostPath: "/repo/.git",
      sandboxPath: "/home/agent/workspace/.context/review/sandbox-git",
    });
  });

  test("rejects unrecognized .git file contents", () => {
    expect(() =>
      buildWritableGitMountPlan({
        gitEntryPath: "/repo/worktree/.git",
        gitEntryType: "file",
        gitEntryContent: "not a gitdir",
        sandboxGitFileHostPath: "/repo/worktree/.context/review-runs/run/sandbox.git",
        worktreeName: "review-run-run",
      }),
    ).toThrow("Cannot build writable git mounts");
  });
});

describe("withSidecarSandbox", () => {
  test("parses git worktree porcelain output for cleanup decisions", () => {
    const worktrees = parseGitWorktrees(
      [
        "worktree /repo",
        "HEAD abc",
        "branch refs/heads/main",
        "",
        "worktree /repo/.sandcastle/worktrees/review",
        "HEAD def",
        "branch refs/heads/review/run/run",
        "",
        "worktree /repo/.sandcastle/worktrees/detached",
        "HEAD ghi",
        "detached",
      ].join("\n"),
    );

    expect(worktrees).toEqual([
      { path: "/repo", branch: "main" },
      { path: "/repo/.sandcastle/worktrees/review", branch: "review/run/run" },
      { path: "/repo/.sandcastle/worktrees/detached" },
    ]);
    expect(isBranchCheckedOutInWorktrees(worktrees, "review/run/run")).toBe(true);
    expect(isBranchCheckedOutInWorktrees(worktrees, "review/run/missing")).toBe(false);
  });

  test("matches paths inside the current workspace without matching sibling prefixes", () => {
    expect(isPathInsideDirectory("/repo/workspace/.sandcastle/worktrees/a", "/repo/workspace")).toBe(
      true,
    );
    expect(
      isPathInsideDirectory("/repo/workspace-other/.sandcastle/worktrees/a", "/repo/workspace"),
    ).toBe(false);
    expect(
      isReviewRuntimeWorktreePathForWorkspace(
        "/repo/workspace/.sandcastle/worktrees/a",
        "/repo/workspace",
      ),
    ).toBe(true);
    expect(
      isReviewRuntimeWorktreePathForWorkspace(
        "/repo/other/.sandcastle/worktrees/a",
        "/repo/workspace",
      ),
    ).toBe(false);
  });

  test("finds the registered worktree for a branch from porcelain output", () => {
    expect(
      findWorktreePathForBranch(
        [
          "worktree /repo",
          "HEAD abc",
          "branch refs/heads/main",
          "",
          "worktree /repo/.sandcastle/worktrees/sidecar",
          "HEAD def",
          "branch refs/heads/review/sidecar/run/review-1-tests",
        ].join("\n"),
        "review/sidecar/run/review-1-tests",
      ),
    ).toBe("/repo/.sandcastle/worktrees/sidecar");
  });

  test("creates a unique profile branch from the source ref and deletes it after success", async () => {
    const branch = createSidecarBranchName({
      runId: "run",
      cycle: 2,
      phase: "review",
      profile: "security",
    });
    const sandbox = { close: vi.fn().mockResolvedValue(undefined), value: 42 };
    const execFile = vi.fn().mockResolvedValue({});

    await expect(
      withSidecarSandbox({
        sourceRef: "review-branch",
        sidecarBranch: branch,
        deps: {
          execFile,
          createSandbox: vi.fn().mockResolvedValue(sandbox),
        },
        run: async (handle: typeof sandbox) => handle.value,
      }),
    ).resolves.toBe(42);
    expect(branch).toBe("review/sidecar/run/review-2-security");
    expect(execFile).toHaveBeenNthCalledWith(1, "git", ["branch", branch, "review-branch"]);
    expect(sandbox.close).toHaveBeenCalledOnce();
    expect(execFile).toHaveBeenCalledWith("git", ["worktree", "list", "--porcelain"]);
    expect(execFile).toHaveBeenCalledWith("git", ["branch", "-D", branch]);
  });

  test("closes and deletes the sidecar branch when the run throws", async () => {
    const sandbox = { close: vi.fn().mockResolvedValue(undefined) };
    const execFile = vi.fn().mockResolvedValue({});

    await expect(
      withSidecarSandbox({
        sourceRef: "source",
        sidecarBranch: "sidecar",
        deps: {
          execFile,
          createSandbox: vi.fn().mockResolvedValue(sandbox),
        },
        run: async () => {
          throw new Error("run failed");
        },
      }),
    ).rejects.toThrow("run failed");
    expect(sandbox.close).toHaveBeenCalledOnce();
    expect(execFile).toHaveBeenCalledWith("git", ["worktree", "list", "--porcelain"]);
    expect(execFile).toHaveBeenCalledWith("git", ["branch", "-D", "sidecar"]);
  });

  test("still attempts branch deletion when sandbox close fails", async () => {
    const cleanupErrors: string[] = [];
    const execFile = vi.fn().mockResolvedValue({});

    await expect(
      withSidecarSandbox({
        sourceRef: "source",
        sidecarBranch: "sidecar",
        deps: {
          execFile,
          createSandbox: vi.fn().mockResolvedValue({
            close: vi.fn().mockRejectedValue(new Error("close failed")),
          }),
          onCleanupError: (message) => cleanupErrors.push(message),
        },
        run: async () => "ok",
      }),
    ).resolves.toBe("ok");
    expect(cleanupErrors[0]).toContain("close failed");
    expect(execFile).toHaveBeenCalledWith("git", ["worktree", "list", "--porcelain"]);
    expect(execFile).toHaveBeenCalledWith("git", ["branch", "-D", "sidecar"]);
  });

  test("removes a registered sidecar worktree before deleting the branch", async () => {
    const branch = "review/sidecar/run/review-1-tests";
    const sandbox = { close: vi.fn().mockResolvedValue(undefined) };
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        stdout: [
          "worktree /repo",
          "HEAD abc",
          "branch refs/heads/main",
          "",
          "worktree /repo/.sandcastle/worktrees/sidecar",
          "HEAD def",
          `branch refs/heads/${branch}`,
        ].join("\n"),
      })
      .mockResolvedValue({});

    await expect(
      withSidecarSandbox({
        sourceRef: "source",
        sidecarBranch: branch,
        deps: {
          execFile,
          createSandbox: vi.fn().mockResolvedValue(sandbox),
        },
        run: async () => "ok",
      }),
    ).resolves.toBe("ok");

    expect(execFile).toHaveBeenCalledWith("git", [
      "worktree",
      "remove",
      "--force",
      "/repo/.sandcastle/worktrees/sidecar",
    ]);
    expect(execFile).toHaveBeenCalledWith("git", ["branch", "-D", branch]);
  });
});

describe("buildCheckedSetupScript", () => {
  test("does not emit the completion signal after a failing setup command", async () => {
    await expect(execFile("sh", ["-lc", buildCheckedSetupScript("false")])).rejects.toMatchObject({
      code: 1,
      stdout: "",
    });
  });

  test("emits the completion signal after a successful setup command", async () => {
    await expect(execFile("sh", ["-lc", buildCheckedSetupScript("true")])).resolves.toMatchObject({
      stdout: "<promise>COMPLETE</promise>\n",
    });
  });
});

const createProbeTestRepo = async () => {
  const repo = await mkdtemp(path.join(tmpdir(), "review-git-probe-"));
  await execFile("git", ["init"], { cwd: repo });
  await writeFile(path.join(repo, "README.md"), "probe repo\n");
  await execFile("git", ["add", "README.md"], { cwd: repo });
  await execFile(
    "git",
    ["-c", "user.name=Review Test", "-c", "user.email=review@example.com", "commit", "-m", "init"],
    { cwd: repo },
  );

  return repo;
};

describe("buildGitWritableProbeCommand", () => {
  test("checks both index and ref writeability", async () => {
    const command = buildGitWritableProbeCommand({ branchSlug: "review-run-test" });

    expect(command).toContain('git add -f -- "$probe_path"');
    expect(command).toContain('git reset -q -- "$probe_path"');
    expect(command).toContain('git update-ref "$probe_ref" HEAD');
    expect(command).toContain('git update-ref -d "$probe_ref"');
    await expect(execFile("sh", ["-n", "-c", command])).resolves.toMatchObject({});
  });

  test("leaves no staged file, worktree file, or probe ref after success", async () => {
    const repo = await createProbeTestRepo();
    const command = buildGitWritableProbeCommand({ branchSlug: "review-run-clean" });

    await expect(
      execFile("sh", ["-lc", buildCheckedSetupScript(command)], { cwd: repo }),
    ).resolves.toMatchObject({
      stdout: "<promise>COMPLETE</promise>\n",
    });

    await expect(execFile("git", ["status", "--short"], { cwd: repo })).resolves.toMatchObject({
      stdout: "",
    });
    await expect(
      execFile("git", ["show-ref", "--verify", "--quiet", "refs/review-sandbox-write-probe/review-run-clean"], {
        cwd: repo,
      }),
    ).rejects.toMatchObject({
      code: 1,
    });
  });

  test("fails before the completion signal when git add cannot write the index", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "review-git-probe-fail-"));
    const binDir = path.join(tempRoot, "bin");
    await execFile("mkdir", ["-p", binDir]);
    await writeFile(
      path.join(binDir, "git"),
      [
        "#!/bin/sh",
        "if [ \"$1\" = \"add\" ]; then",
        "  printf 'fatal: Unable to create index.lock\\n' >&2",
        "  exit 128",
        "fi",
        "exit 0",
      ].join("\n"),
    );
    await chmod(path.join(binDir, "git"), 0o755);

    await expect(
      execFile(
        "sh",
        ["-lc", buildCheckedSetupScript(buildGitWritableProbeCommand({ branchSlug: "locked-index" }))],
        {
          cwd: tempRoot,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
          },
        },
      ),
    ).rejects.toMatchObject({
      stdout: "",
    });
  });
});

describe("buildCachedPnpmInstallCommand", () => {
  test("warms a shared pnpm package store and links each workspace locally", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "review-pnpm-cache-"));
    const binDir = path.join(tempRoot, "bin");
    const storeDir = path.join(tempRoot, "store");
    const pnpmLog = path.join(tempRoot, "pnpm.log");
    const workspaceA = path.join(tempRoot, "workspace-a");
    const workspaceB = path.join(tempRoot, "workspace-b");
    await execFile("mkdir", ["-p", binDir, storeDir, workspaceA, workspaceB]);
    await writeFile(
      path.join(binDir, "pnpm"),
      [
        "#!/bin/sh",
        "if [ \"$1\" = \"--version\" ]; then printf '10.33.0\\n'; exit 0; fi",
        "printf '%s\\n' \"$(/bin/pwd):$*\" >> \"$PNPM_LOG\"",
        "if [ \"$1\" = \"install\" ]; then mkdir -p node_modules/.pnpm; fi",
      ].join("\n"),
    );
    await chmod(path.join(binDir, "pnpm"), 0o755);

    for (const workspace of [workspaceA, workspaceB]) {
      await writeFile(
        path.join(workspace, "package.json"),
        '{"dependencies":{"left-pad":"1.3.0"}}\n',
      );
      await writeFile(path.join(workspace, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    }

    const command = buildCachedPnpmInstallCommand({
      storePath: storeDir,
    });
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      PNPM_LOG: pnpmLog,
    };

    await execFile("sh", ["-lc", command], { cwd: workspaceA, env });
    await execFile("sh", ["-lc", command], { cwd: workspaceB, env });

    const log = await readFile(pnpmLog, "utf8");
    const fetchCalls = log.split("\n").filter((line) => line.includes(":fetch "));
    const installCalls = log.split("\n").filter((line) => line.includes(":install "));
    expect(fetchCalls).toHaveLength(2);
    expect(installCalls).toHaveLength(2);
    expect(log).toContain("--offline");
    expect(log).not.toContain("--virtual-store-dir");
    expect(log).toContain(`--store-dir ${storeDir}`);
  });

  test("shell-escapes the shared store path", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "review-pnpm-cache-"));
    const binDir = path.join(tempRoot, "bin");
    const storeDir = path.join(tempRoot, "store with 'quote");
    const pnpmLog = path.join(tempRoot, "pnpm.log");
    const workspace = path.join(tempRoot, "workspace");
    await execFile("mkdir", ["-p", binDir, workspace]);
    await writeFile(
      path.join(binDir, "pnpm"),
      [
        "#!/bin/sh",
        "if [ \"$1\" = \"--version\" ]; then printf '10.33.0\\n'; exit 0; fi",
        "printf '%s\\n' \"$*\" >> \"$PNPM_LOG\"",
      ].join("\n"),
    );
    await chmod(path.join(binDir, "pnpm"), 0o755);
    await writeFile(
      path.join(workspace, "package.json"),
      '{"dependencies":{"left-pad":"1.3.0"}}\n',
    );
    await writeFile(path.join(workspace, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      PNPM_LOG: pnpmLog,
    };

    await execFile(
      "sh",
      [
        "-lc",
        buildCachedPnpmInstallCommand({
          storePath: storeDir,
        }),
      ],
      { cwd: workspace, env },
    );

    const log = await readFile(pnpmLog, "utf8");
    expect(log).toContain(`--store-dir ${storeDir}`);
  });
});

describe("review prompt diff context", () => {
  const promptFiles = [
    "templates/pr-review-findings-prompt.md",
    "templates/pr-review-verify-prompt.md",
    "templates/pr-review-fix-prompt.md",
    "templates/pr-review-rereview-prompt.md",
  ];

  test.each(promptFiles)("%s does not pre-expand the full branch patch", (promptFile) => {
    const prompt = readFileSync(promptFile, "utf8");

    expect(prompt).not.toMatch(/^!`git diff --find-renames \{\{BASE_REF\}\}\.\.\.HEAD`$/m);
    expect(prompt).not.toContain("cat .sandcastle/REVIEW_STANDARDS.md");
    expect(prompt).toContain("{{REVIEW_STANDARDS}}");
    expect(prompt).toContain("git diff --name-status --find-renames {{BASE_REF}}...HEAD");
    expect(prompt).toContain("git diff --numstat {{BASE_REF}}...HEAD | sort -nr | head -n 80");
    expect(prompt).toContain("git diff --find-renames {{BASE_REF}}...HEAD -- path/to/file.ts");
  });

  test("fix prompt limits summary coverage to verifier-valid fingerprints", () => {
    const prompt = readFileSync("templates/pr-review-fix-prompt.md", "utf8");

    expect(prompt).toContain(
      'cover exactly the fingerprints from `Verified Findings` whose `verdict` is `"valid"`',
    );
    expect(prompt).toContain("Do not include fingerprints whose verdict is `false_positive`");
  });
});

describe("isReviewBranch", () => {
  test.each([
    "review/run/2026-05-10T21-39-41-431Z-b55d1b",
    "review/sidecar/2026-05-10T21-39-41-431Z-b55d1b/review-1-tests",
  ])("detects generated review branch %s", (branchName) => {
    expect(isReviewBranch(branchName)).toBe(true);
  });

  test.each(["staging", "feature/review-ui", "review-setup-step-labels"])(
    "does not flag product branch %s",
    (branchName) => {
      expect(isReviewBranch(branchName)).toBe(false);
    },
  );
});

describe("decideReviewFinalization", () => {
  test("deletes temporary branches when no fixer commits were produced", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 0,
      }),
    ).toMatchObject({
      deleteBranch: true,
      preserveBranch: false,
    });
  });

  test("preserves local review branches when fixer commits were produced", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
    });
  });

  test("preserves dirty preserved worktrees", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
        preservedWorktreePath: ".sandcastle/worktrees/review",
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
    });
  });
});

describe("buildPullRequestBaseBranch", () => {
  test.each([
    ["origin/staging", "staging"],
    ["refs/remotes/origin/release/2026-05", "release/2026-05"],
    ["refs/heads/main", "main"],
    ["feature/keep-local-prefix", "feature/keep-local-prefix"],
  ])("converts %s to GitHub base branch %s", (baseRef, expected) => {
    expect(buildPullRequestBaseBranch(baseRef)).toBe(expected);
  });
});

describe("decidePullRequestPublication", () => {
  test("publishes preserved fixer commits after a loop opt-out", () => {
    expect(
      decidePullRequestPublication({
        preserveBranch: true,
        fixerCommitCount: 2,
        finalStopReason: "no_valid_findings",
      }),
    ).toMatchObject({
      publish: true,
    });
  });

  test("publishes preserved fixer commits when cycles end with remaining findings", () => {
    expect(
      decidePullRequestPublication({
        preserveBranch: true,
        fixerCommitCount: 1,
        finalStopReason: "remaining_findings",
      }),
    ).toMatchObject({
      publish: true,
    });
  });

  test("does not publish when there are no fixer commits or verification is blocked", () => {
    expect(
      decidePullRequestPublication({
        preserveBranch: false,
        fixerCommitCount: 0,
        finalStopReason: "no_findings",
      }),
    ).toMatchObject({
      publish: false,
    });
    expect(
      decidePullRequestPublication({
        preserveBranch: true,
        fixerCommitCount: 1,
        finalStopReason: "verification_blocked",
      }),
    ).toMatchObject({
      publish: false,
    });
  });
});

describe("assertValidPullRequestDescriptionOutput", () => {
  test("accepts a concrete PR title and body", () => {
    expect(
      assertValidPullRequestDescriptionOutput({
        title: "Fix review findings",
        body: "Summarizes the changes and verification.",
      }),
    ).toEqual({
      title: "Fix review findings",
      body: "Summarizes the changes and verification.",
    });
  });

  test("rejects missing or empty PR description fields", () => {
    expect(() =>
      assertValidPullRequestDescriptionOutput({
        title: "",
        body: "Body",
      }),
    ).toThrow("pull_request.title must be a non-empty string.");
    expect(() =>
      assertValidPullRequestDescriptionOutput({
        title: "Title",
        body: "",
      }),
    ).toThrow("pull_request.body must be a non-empty string.");
  });
});
