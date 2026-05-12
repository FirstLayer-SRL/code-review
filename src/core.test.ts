import { execFile as execFileWithCallback } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

import { describe, expect, test, vi } from "vitest";

import {
  aggregateCycleFindings,
  aggregateFindings,
  aggregateRereviews,
  assertValidFixSummaryOutput,
  assertValidFindingsOutput,
  buildCheckedSetupScript,
  buildCodexPrintCommand,
  buildWritableGitMountPlan,
  createReviewPullRequest,
  createSandcastleWorktreeName,
  createSidecarBranchName,
  decideReviewFinalization,
  DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
  evaluateFixDiffPolicy,
  extractMarkdownFindings,
  extractTaggedJson,
  findWorktreePathForBranch,
  isBranchCheckedOutInWorktrees,
  isPathInsideDirectory,
  isSandcastleReviewBranch,
  isSandcastleWorktreePathForWorkspace,
  parseGitWorktrees,
  resolveParentGitDir,
  verifyRemoteBaseContainsSha,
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
  test("derives Sandcastle worktree names the same way as Sandcastle 0.5.10", () => {
    expect(createSandcastleWorktreeName("sandcastle/pr-review/run-1")).toBe(
      "sandcastle-pr-review-run-1",
    );
    expect(
      createSandcastleWorktreeName("sandcastle/pr-review-sidecar/run-1/review-1-tests"),
    ).toBe("sandcastle-pr-review-sidecar-run-1-review-1-tests");
  });

  test("resolves the parent git directory from a worktree gitdir file", () => {
    expect(
      resolveParentGitDir({
        gitEntryPath: "/repo/worktree/.git",
        gitEntryType: "file",
        gitEntryContent: "gitdir: /repo/.git/worktrees/sandcastle-pr-review-run\n",
      }),
    ).toBe("/repo/.git");
  });

  test("builds mounts that keep git writes inside the sandbox workspace", () => {
    const plan = buildWritableGitMountPlan({
      gitEntryPath: "/repo/worktree/.git",
      gitEntryType: "file",
      gitEntryContent: "gitdir: /repo/.git/worktrees/conakry\n",
      sandboxGitFileHostPath: "/repo/worktree/.context/review-runs/run/sandbox.git",
      worktreeName: "sandcastle-pr-review-run",
    });

    expect(plan.gitFileContent).toBe(
      "gitdir: /home/agent/workspace/.sandcastle/sandbox-git/worktrees/sandcastle-pr-review-run\n",
    );
    expect(plan.mounts).toEqual([
      {
        hostPath: "/repo/.git",
        sandboxPath: "/home/agent/workspace/.sandcastle/sandbox-git",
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
      worktreeName: "sandcastle-pr-review-run",
    });

    expect(plan.mounts[0]).toEqual({
      hostPath: "/repo/.git",
      sandboxPath: "/home/agent/workspace/.sandcastle/sandbox-git",
    });
  });

  test("rejects unrecognized .git file contents", () => {
    expect(() =>
      buildWritableGitMountPlan({
        gitEntryPath: "/repo/worktree/.git",
        gitEntryType: "file",
        gitEntryContent: "not a gitdir",
        sandboxGitFileHostPath: "/repo/worktree/.context/review-runs/run/sandbox.git",
        worktreeName: "sandcastle-pr-review-run",
      }),
    ).toThrow("Cannot build writable git mounts");
  });
});

describe("remote publish helpers", () => {
  test("skips publication when the remote base branch is missing", async () => {
    const execFile = vi.fn().mockRejectedValue(new Error("missing"));

    await expect(
      verifyRemoteBaseContainsSha({
        branchName: "feature",
        requiredSha: "abc123",
        execFile,
      }),
    ).resolves.toContain("does not exist");
    expect(execFile).toHaveBeenCalledWith("git", [
      "ls-remote",
      "--exit-code",
      "--heads",
      "origin",
      "feature",
    ]);
  });

  test("skips publication when the remote base does not contain the starting sha", async () => {
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("not ancestor"));

    await expect(
      verifyRemoteBaseContainsSha({
        branchName: "main",
        requiredSha: "abc123",
        execFile,
      }),
    ).resolves.toContain("does not contain starting commit abc123");
    expect(execFile).toHaveBeenCalledWith("git", [
      "fetch",
      "origin",
      "main:refs/remotes/origin/main",
    ]);
    expect(execFile).toHaveBeenCalledWith("git", [
      "merge-base",
      "--is-ancestor",
      "abc123",
      "origin/main",
    ]);
  });

  test("creates a pull request after preflight and push", async () => {
    const preflightGitHubCli = vi.fn().mockResolvedValue(undefined);
    const execFile = vi.fn().mockResolvedValue({});
    const execTrimmed = vi.fn().mockResolvedValue("https://github.com/org/repo/pull/1");

    await expect(
      createReviewPullRequest({
        baseBranch: "main",
        headBranch: "sandcastle/pr-review/run",
        deps: {
          execFile,
          execTrimmed,
          preflightGitHubCli,
          hostGitHubCliEnv: { GH_TOKEN: "token" },
          runDir: ".context/review-runs/run",
        },
      }),
    ).resolves.toBe("https://github.com/org/repo/pull/1");
    expect(preflightGitHubCli).toHaveBeenCalledOnce();
    expect(execFile).toHaveBeenCalledWith("gh", ["auth", "setup-git", "--hostname", "github.com"], {
      env: { GH_TOKEN: "token" },
    });
    expect(execFile).toHaveBeenCalledWith("git", [
      "push",
      "-u",
      "origin",
      "sandcastle/pr-review/run:sandcastle/pr-review/run",
    ], { env: { GH_TOKEN: "token" } });
    expect(execTrimmed).toHaveBeenCalledWith(
      "gh",
      expect.arrayContaining(["pr", "create", "--base", "main"]),
      { env: { GH_TOKEN: "token" } },
    );
  });

  test("returns an existing pull request URL when gh create reports one already exists", async () => {
    const error = new Error("already exists") as Error & { stderr: string };
    error.stderr = "a pull request for branch already exists";
    const execTrimmed = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce("https://github.com/org/repo/pull/2");

    await expect(
      createReviewPullRequest({
        baseBranch: "main",
        headBranch: "review",
        deps: {
          execFile: vi.fn().mockResolvedValue({}),
          execTrimmed,
          preflightGitHubCli: vi.fn().mockResolvedValue(undefined),
          hostGitHubCliEnv: {},
          runDir: "run",
        },
      }),
    ).resolves.toBe("https://github.com/org/repo/pull/2");
    expect(execTrimmed).toHaveBeenLastCalledWith(
      "gh",
      expect.arrayContaining(["pr", "list", "--head", "review", "--base", "main"]),
      { env: {} },
    );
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
        "branch refs/heads/sandcastle/pr-review/run",
        "",
        "worktree /repo/.sandcastle/worktrees/detached",
        "HEAD ghi",
        "detached",
      ].join("\n"),
    );

    expect(worktrees).toEqual([
      { path: "/repo", branch: "main" },
      { path: "/repo/.sandcastle/worktrees/review", branch: "sandcastle/pr-review/run" },
      { path: "/repo/.sandcastle/worktrees/detached" },
    ]);
    expect(isBranchCheckedOutInWorktrees(worktrees, "sandcastle/pr-review/run")).toBe(true);
    expect(isBranchCheckedOutInWorktrees(worktrees, "sandcastle/pr-review/missing")).toBe(false);
  });

  test("matches paths inside the current workspace without matching sibling prefixes", () => {
    expect(isPathInsideDirectory("/repo/workspace/.sandcastle/worktrees/a", "/repo/workspace")).toBe(
      true,
    );
    expect(
      isPathInsideDirectory("/repo/workspace-other/.sandcastle/worktrees/a", "/repo/workspace"),
    ).toBe(false);
    expect(
      isSandcastleWorktreePathForWorkspace(
        "/repo/workspace/.sandcastle/worktrees/a",
        "/repo/workspace",
      ),
    ).toBe(true);
    expect(
      isSandcastleWorktreePathForWorkspace(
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
          "branch refs/heads/sandcastle/pr-review-sidecar/run/review-1-tests",
        ].join("\n"),
        "sandcastle/pr-review-sidecar/run/review-1-tests",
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
    expect(branch).toBe("sandcastle/pr-review-sidecar/run/review-2-security");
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
    const branch = "sandcastle/pr-review-sidecar/run/review-1-tests";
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

describe("evaluateFixDiffPolicy", () => {
  const findings = {
    findings: [
      {
        fingerprint: ".sandcastle/pr-review.mts:1:runner",
        severity: "P1",
        confidence: 0.9,
        title: "Runner issue",
        evidence: "Runner evidence",
        affectedFiles: [".sandcastle/pr-review.mts"],
        suggestedFix: "Fix runner",
      },
      {
        fingerprint: "src/app.ts:2:logic",
        severity: "P2",
        confidence: 0.8,
        title: "Logic issue",
        evidence: "Logic evidence",
        affectedFiles: ["src/app.ts"],
        suggestedFix: "Fix logic",
      },
    ],
  };

  test("allows changes tied to verifier-valid affected files, including sensitive runner files", () => {
    expect(
      evaluateFixDiffPolicy({
        changedFiles: [".sandcastle/pr-review.mts", "src/app.ts"],
        findings,
        validFingerprints: new Set([
          ".sandcastle/pr-review.mts:1:runner",
          "src/app.ts:2:logic",
        ]),
      }),
    ).toMatchObject({
      allowed: true,
      errors: [],
      sensitiveChangedFiles: [".sandcastle/pr-review.mts"],
    });
  });

  test("blocks unexpected fixer changes outside verifier-valid affected files", () => {
    const result = evaluateFixDiffPolicy({
      changedFiles: ["src/app.ts", ".github/workflows/ci.yml"],
      findings,
      validFingerprints: new Set(["src/app.ts:2:logic"]),
    });

    expect(result.allowed).toBe(false);
    expect(result.errors).toContain(
      "Unexpected fixer change outside verifier-valid affected files: .github/workflows/ci.yml",
    );
  });

  test("blocks sensitive changes that are only indirectly listed on another finding", () => {
    const result = evaluateFixDiffPolicy({
      changedFiles: ["package.json"],
      findings: {
        findings: [
          {
            fingerprint: "src/app.ts:2:logic",
            severity: "P2",
            confidence: 0.8,
            title: "Logic issue",
            evidence: "Logic evidence",
            affectedFiles: ["src/app.ts", "package.json"],
            suggestedFix: "Fix logic",
          },
        ],
      },
      validFingerprints: new Set(["src/app.ts:2:logic"]),
    });

    expect(result.allowed).toBe(false);
    expect(result.sensitiveChangedFiles).toEqual(["package.json"]);
    expect(result.errors).toContain(
      "Sensitive fixer change requires a verifier-valid finding fingerprint on that exact path: package.json",
    );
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
    expect(prompt).toContain("cat {{REVIEW_STANDARDS_PATH}}");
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

describe("isSandcastleReviewBranch", () => {
  test.each([
    "sandcastle/pr-review/2026-05-10T21-39-41-431Z-b55d1b",
    "sandcastle/pr-review-sidecar/2026-05-10T21-39-41-431Z-b55d1b/review-1-tests",
  ])("detects generated review branch %s", (branchName) => {
    expect(isSandcastleReviewBranch(branchName)).toBe(true);
  });

  test.each(["staging", "feature/sandcastle-ui", "sandcastle-setup-step-labels"])(
    "does not flag product branch %s",
    (branchName) => {
      expect(isSandcastleReviewBranch(branchName)).toBe(false);
    },
  );
});

describe("decideReviewFinalization", () => {
  test("deletes temporary branches when no fixer commits were produced", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 0,
        shouldCreatePr: true,
        finalStopReason: "no_findings",
      }),
    ).toMatchObject({
      deleteBranch: true,
      preserveBranch: false,
      createPullRequest: false,
    });
  });

  test("publishes only publishable stop reasons with fixer commits", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
        shouldCreatePr: true,
        finalStopReason: "clean",
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: true,
    });
  });

  test("preserves but does not publish blocked states", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
        shouldCreatePr: true,
        finalStopReason: "verification_blocked",
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
      pullRequestSkipped: "Not publishing unresolved review branch with stop reason verification_blocked",
    });
  });

  test("preserves but does not publish dirty preserved worktrees", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
        shouldCreatePr: true,
        finalStopReason: "clean",
        preservedWorktreePath: ".sandcastle/worktrees/review",
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
      pullRequestSkipped:
        "Not publishing review branch because the sandbox preserved a dirty worktree at .sandcastle/worktrees/review",
    });
  });

  test("preserves without publishing when PR creation is disabled", () => {
    expect(
      decideReviewFinalization({
        branchCreated: true,
        fixerCommitCount: 1,
        shouldCreatePr: false,
        finalStopReason: "clean",
      }),
    ).toMatchObject({
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
    });
  });
});
