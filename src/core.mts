import * as path from "node:path";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type Finding = {
  fingerprint: string;
  severity: string;
  confidence: number;
  title: string;
  evidence: string;
  affectedFiles: string[];
  reproductionCommand?: string;
  expectedFailure?: string;
  suggestedFix: string;
  sourceProfiles?: string[];
};

export type FindingsOutput = {
  summary?: string;
  findings?: Finding[];
};

export type Verdict = {
  fingerprint: string;
  verdict: string;
  confidence?: number;
  rationale?: string;
  fixGuidance?: string;
};

export type VerdictsOutput = {
  summary?: string;
  verdicts?: unknown;
};

export type RereviewOutput = {
  summary?: string;
  allValidFindingsResolved?: boolean;
  remainingFindings?: Finding[];
  stopReason?: string;
};

export type FixSummary = {
  summary: string;
  fixedFingerprints: string[];
  skippedFingerprints: {
    fingerprint: string;
    reason: string;
  }[];
  verification: {
    command: string;
    result: string;
    notes: string;
  }[];
};

export type ProfiledOutput<T> = {
  profile: string;
  branch?: string;
  output: T;
};

export type FinalizationInput = {
  branchCreated: boolean;
  fixerCommitCount: number;
  shouldCreatePr: boolean;
  finalStopReason: string;
  preservedWorktreePath?: string;
  publishableStopReasons?: ReadonlySet<string>;
};

export type FinalizationDecision = {
  deleteBranch: boolean;
  preserveBranch: boolean;
  createPullRequest: boolean;
  pullRequestSkipped?: string;
};

export type CodexEffort = "low" | "medium" | "high" | "xhigh";
export type CodexSandboxMode = "read-only" | "workspace-write";

export type CodexPrintCommandInput = {
  prompt: string;
  authPayload: string;
  model: string;
  effort: CodexEffort;
  sandboxMode: CodexSandboxMode;
  serviceTier?: string;
  envExcludes?: readonly string[];
};

export type SandboxMount = {
  hostPath: string;
  sandboxPath: string;
  readonly?: boolean;
};

export type WritableGitMountPlanInput = {
  gitEntryPath: string;
  gitEntryType: "directory" | "file";
  gitEntryContent?: string;
  sandboxGitFileHostPath: string;
  worktreeName: string;
  sandboxRepoDir?: string;
  sandboxGitDir?: string;
};

export type WritableGitMountPlan = {
  gitFileContent: string;
  mounts: SandboxMount[];
};

export type ExecFileLike = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => Promise<unknown>;

export type ExecTrimmedLike = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => Promise<string>;

export type RemotePublishDeps = {
  execFile: ExecFileLike;
  execTrimmed: ExecTrimmedLike;
  preflightGitHubCli: () => Promise<void>;
  hostGitHubCliEnv: NodeJS.ProcessEnv;
  runDir: string;
};

export type SidecarSandboxHandle = {
  close(): Promise<unknown>;
};

export type SidecarLifecycleDeps<TSandbox extends SidecarSandboxHandle> = {
  execFile: ExecFileLike;
  createSandbox: (branch: string) => Promise<TSandbox>;
  onCleanupError?: (message: string) => void;
};

export type GitWorktreeEntry = {
  path: string;
  branch?: string;
};

export type FixDiffPolicyInput = {
  changedFiles: string[];
  findings: FindingsOutput;
  validFingerprints: ReadonlySet<string>;
};

export type FixDiffPolicyResult = {
  allowed: boolean;
  errors: string[];
  changedFiles: string[];
  sensitiveChangedFiles: string[];
};

const ALLOWED_VERDICTS = new Set(["valid", "false_positive", "already_fixed"]);
const ALLOWED_REREVIEW_STOP_REASONS = new Set([
  "clean",
  "remaining_findings",
  "verification_blocked",
]);
const ALLOWED_FIX_VERIFICATION_RESULTS = new Set(["passed", "failed", "not_run"]);
const DEFAULT_PUBLISHABLE_STOP_REASONS = new Set(["clean", "no_findings", "no_valid_findings"]);
export const SANDBOX_REPO_DIR = "/home/agent/workspace";
export const SANDBOX_WRITABLE_GIT_DIR = `${SANDBOX_REPO_DIR}/.sandcastle/sandbox-git`;
export const DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES = [
  "*KEY*",
  "*SECRET*",
  "*TOKEN*",
  "OPENAI_*",
  "GH_*",
  "CODEX_AUTH*",
  "CODEX_HOME",
] as const;
const SEVERITY_RANK: Record<string, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const getSeverityRank = (severity: string | undefined) =>
  severity && severity in SEVERITY_RANK ? SEVERITY_RANK[severity] : Number.POSITIVE_INFINITY;

export const shellEscape = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

export const createSandcastleWorktreeName = (branchName: string) =>
  branchName.replace(/\//g, "-");

export const resolveParentGitDir = ({
  gitEntryPath,
  gitEntryType,
  gitEntryContent,
}: {
  gitEntryPath: string;
  gitEntryType: "directory" | "file";
  gitEntryContent?: string;
}) => {
  if (gitEntryType === "directory") {
    return gitEntryPath;
  }

  const match = gitEntryContent?.trim().match(/^gitdir:\s*(.+)$/);

  if (!match) {
    throw new Error(`Cannot build writable git mounts: ${gitEntryPath} is not a gitdir file.`);
  }

  const gitdirPath = path.isAbsolute(match[1])
    ? match[1]
    : path.resolve(path.dirname(gitEntryPath), match[1]);

  return path.resolve(gitdirPath, "..", "..");
};

export const buildWritableGitMountPlan = ({
  gitEntryPath,
  gitEntryType,
  gitEntryContent,
  sandboxGitFileHostPath,
  worktreeName,
  sandboxRepoDir = SANDBOX_REPO_DIR,
  sandboxGitDir = SANDBOX_WRITABLE_GIT_DIR,
}: WritableGitMountPlanInput): WritableGitMountPlan => {
  const parentGitDir = resolveParentGitDir({
    gitEntryPath,
    gitEntryType,
    gitEntryContent,
  });

  return {
    gitFileContent: `gitdir: ${sandboxGitDir}/worktrees/${worktreeName}\n`,
    mounts: [
      {
        hostPath: parentGitDir,
        sandboxPath: sandboxGitDir,
      },
      {
        hostPath: sandboxGitFileHostPath,
        sandboxPath: `${sandboxRepoDir}/.git`,
        readonly: true,
      },
    ],
  };
};

export const buildCheckedSetupScript = (command: string) =>
  `set -e\n${command}\nprintf '<promise>COMPLETE</promise>\\n'`;

export const buildCodexPrintCommand = ({
  prompt,
  authPayload,
  model,
  effort,
  sandboxMode,
  serviceTier,
  envExcludes = DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
}: CodexPrintCommandInput) => {
  const configFlags = [
    `model_reasoning_effort="${effort}"`,
    'shell_environment_policy.inherit="core"',
    "shell_environment_policy.ignore_default_excludes=false",
    `shell_environment_policy.exclude=${JSON.stringify(envExcludes)}`,
    serviceTier ? `service_tier="${serviceTier}"` : undefined,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => ` -c ${shellEscape(value)}`)
    .join("");
  const codexCommand =
    `codex --ask-for-approval never --sandbox ${shellEscape(sandboxMode)} ` +
    "exec --ephemeral --ignore-user-config --json " +
    `-m ${shellEscape(model)} ` +
    configFlags.trimStart();
  const setupAndRun = [
    "IFS= read -r codex_auth_b64",
    "if [ -z \"$codex_auth_b64\" ]; then echo 'Missing host Codex auth; run codex login on the host before Sandcastle review.' >&2; exit 1; fi",
    "codex_home=$(mktemp -d /tmp/sandcastle-codex-home.XXXXXX)",
    "cleanup() { rm -rf \"$codex_home\"; }",
    "trap cleanup EXIT HUP INT TERM",
    "printf %s \"$codex_auth_b64\" | base64 -d > \"$codex_home/auth.json\"",
    "chmod 600 \"$codex_home/auth.json\"",
    "unset codex_auth_b64",
    `CODEX_HOME="$codex_home" ${codexCommand}`,
    "status=$?",
    "cleanup",
    "exit \"$status\"",
  ].join("\n");

  return {
    command: `sh -lc ${shellEscape(setupAndRun)}`,
    stdin: `${authPayload}\n${prompt}`,
  };
};

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const getExecStdout = (result: unknown) =>
  typeof result === "object" &&
  result !== null &&
  "stdout" in result &&
  typeof result.stdout === "string"
    ? result.stdout
    : "";

const normalizePathForPrefix = (value: string) => value.replace(/\/+$/, "");

export const parseGitWorktrees = (porcelain: string): GitWorktreeEntry[] => {
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | undefined;

  for (const line of porcelain.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice("worktree ".length) };
      entries.push(current);
      continue;
    }

    if (current && line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length);
    }
  }

  return entries;
};

export const isPathInsideDirectory = (candidatePath: string, parentPath: string) => {
  const normalizedCandidate = normalizePathForPrefix(candidatePath);
  const normalizedParent = normalizePathForPrefix(parentPath);

  return (
    normalizedCandidate === normalizedParent ||
    normalizedCandidate.startsWith(`${normalizedParent}/`)
  );
};

export const isSandcastleWorktreePathForWorkspace = (
  candidatePath: string,
  workspaceRoot: string,
) =>
  isPathInsideDirectory(
    candidatePath,
    `${normalizePathForPrefix(workspaceRoot)}/.sandcastle/worktrees`,
  );

export const isBranchCheckedOutInWorktrees = (
  worktrees: readonly GitWorktreeEntry[],
  branchName: string,
) => worktrees.some((worktree) => worktree.branch === branchName);

export const findWorktreePathForBranch = (porcelain: string, branchName: string) =>
  parseGitWorktrees(porcelain).find((worktree) => worktree.branch === branchName)?.path;

export const isSandcastleReviewBranch = (branchName: string) =>
  branchName.startsWith("sandcastle/pr-review/") ||
  branchName.startsWith("sandcastle/pr-review-sidecar/");

const preferFinding = (current: Finding, next: Finding) => {
  const currentRank = getSeverityRank(current.severity);
  const nextRank = getSeverityRank(next.severity);

  if (nextRank < currentRank) {
    return next;
  }

  if (nextRank === currentRank && (next.confidence ?? 0) > (current.confidence ?? 0)) {
    return next;
  }

  return current;
};

const mergeFinding = (current: Finding | undefined, next: Finding, profile: string): Finding => {
  if (!current) {
    return {
      ...next,
      sourceProfiles: [profile],
    };
  }

  const preferred = preferFinding(current, next);
  const sourceProfiles = [...new Set([...(current.sourceProfiles ?? []), profile])];
  const affectedFiles = [...new Set([...(current.affectedFiles ?? []), ...(next.affectedFiles ?? [])])];

  return {
    ...current,
    ...preferred,
    affectedFiles,
    sourceProfiles,
    confidence: Math.max(current.confidence ?? 0, next.confidence ?? 0),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown) =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isRequiredNonEmptyStringArray = (value: unknown) =>
  Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);

const validateFindingEntry = (value: unknown, path: string) => {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return [`${path} must be an object.`];
  }

  if (!isNonEmptyString(value.fingerprint)) {
    errors.push(`${path}.fingerprint must be a non-empty string.`);
  }

  if (!isNonEmptyString(value.severity) || !(value.severity in SEVERITY_RANK)) {
    errors.push(`${path}.severity must be one of P0, P1, P2, P3.`);
  }

  if (
    typeof value.confidence !== "number" ||
    !Number.isFinite(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    errors.push(`${path}.confidence must be a number between 0 and 1.`);
  }

  for (const key of ["title", "evidence", "suggestedFix"]) {
    if (!isNonEmptyString(value[key])) {
      errors.push(`${path}.${key} must be a non-empty string.`);
    }
  }

  for (const key of ["reproductionCommand", "expectedFailure"]) {
    if (value[key] !== undefined && typeof value[key] !== "string") {
      errors.push(`${path}.${key} must be a string when present.`);
    }
  }

  if (!isRequiredNonEmptyStringArray(value.affectedFiles)) {
    errors.push(`${path}.affectedFiles must be a non-empty array of non-empty strings.`);
  }

  if (value.sourceProfiles !== undefined && !isStringArray(value.sourceProfiles)) {
    errors.push(`${path}.sourceProfiles must be an array of strings when present.`);
  }

  return errors;
};

export const validateFindingsOutput = (output: unknown, label = "Reviewer output") => {
  const errors: string[] = [];

  if (!isRecord(output)) {
    return [`${label} must be an object.`];
  }

  if (output.summary !== undefined && typeof output.summary !== "string") {
    errors.push(`${label}.summary must be a string when present.`);
  }

  if (!Array.isArray(output.findings)) {
    errors.push(`${label}.findings must be an array.`);
    return errors;
  }

  output.findings.forEach((finding, index) => {
    errors.push(...validateFindingEntry(finding, `${label}.findings[${index}]`));
  });

  return errors;
};

export const assertValidFindingsOutput = (
  output: unknown,
  label = "Reviewer output",
): FindingsOutput => {
  const errors = validateFindingsOutput(output, label);

  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }

  return output as FindingsOutput;
};

export const aggregateFindings = (reviews: ProfiledOutput<FindingsOutput>[]): FindingsOutput => {
  const findingsByFingerprint = new Map<string, Finding>();

  for (const review of reviews) {
    assertValidFindingsOutput(review.output, `${review.profile} reviewer output`);

    for (const finding of review.output.findings ?? []) {
      findingsByFingerprint.set(
        finding.fingerprint,
        mergeFinding(findingsByFingerprint.get(finding.fingerprint), finding, review.profile),
      );
    }
  }

  const findings = [...findingsByFingerprint.values()].sort((left, right) =>
    left.fingerprint.localeCompare(right.fingerprint),
  );

  return {
    summary: `${findings.length} unique finding(s) from ${reviews.length} reviewer(s).`,
    findings,
  };
};

export const aggregateCycleFindings = (
  reviews: ProfiledOutput<FindingsOutput>[],
  carriedFindings: Finding[] = [],
): FindingsOutput => {
  if (carriedFindings.length === 0) {
    return aggregateFindings(reviews);
  }

  return aggregateFindings([
    ...reviews,
    {
      profile: "prior-rereview",
      output: {
        summary: "Remaining findings carried forward from the previous final gate.",
        findings: carriedFindings,
      },
    },
  ]);
};

export const validateVerifierVerdicts = (findings: FindingsOutput, verdicts: VerdictsOutput) => {
  const errors: string[] = [];
  const expectedFingerprints = new Set<string>();

  for (const finding of findings.findings ?? []) {
    if (expectedFingerprints.has(finding.fingerprint)) {
      errors.push(`Duplicate candidate finding fingerprint: ${finding.fingerprint}`);
    }

    expectedFingerprints.add(finding.fingerprint);
  }

  if (!isRecord(verdicts)) {
    return {
      errors: ["Verifier output must be an object."],
      validFingerprints: new Set<string>(),
    };
  }

  const rawVerdicts = verdicts.verdicts;
  const verifierVerdicts = Array.isArray(rawVerdicts) ? rawVerdicts : [];

  if (!Array.isArray(rawVerdicts)) {
    errors.push("Verifier output must include a verdicts array.");
  }

  const seenFingerprints = new Set<string>();
  const validFingerprints = new Set<string>();

  for (const verdict of verifierVerdicts) {
    if (!isRecord(verdict)) {
      errors.push("Verifier verdict entry must be an object.");
      continue;
    }

    if (typeof verdict.fingerprint !== "string") {
      errors.push("Verifier verdict entry is missing a string fingerprint.");
      continue;
    }

    if (!expectedFingerprints.has(verdict.fingerprint)) {
      errors.push(`Verifier returned unknown fingerprint: ${verdict.fingerprint}`);
    }

    if (seenFingerprints.has(verdict.fingerprint)) {
      errors.push(`Verifier returned duplicate fingerprint: ${verdict.fingerprint}`);
    }

    seenFingerprints.add(verdict.fingerprint);

    if (typeof verdict.verdict !== "string" || !ALLOWED_VERDICTS.has(verdict.verdict)) {
      errors.push(`Verifier returned invalid verdict for ${verdict.fingerprint}: ${String(verdict.verdict)}`);
      continue;
    }

    if (verdict.verdict === "valid") {
      validFingerprints.add(verdict.fingerprint);
    }
  }

  for (const fingerprint of expectedFingerprints) {
    if (!seenFingerprints.has(fingerprint)) {
      errors.push(`Verifier omitted fingerprint: ${fingerprint}`);
    }
  }

  return {
    errors,
    validFingerprints,
  };
};

export const validateFixSummaryOutput = (
  output: unknown,
  validFingerprints: ReadonlySet<string>,
  label = "Fix summary",
) => {
  const errors: string[] = [];

  if (!isRecord(output)) {
    return [`${label} must be an object.`];
  }

  if (!isNonEmptyString(output.summary)) {
    errors.push(`${label}.summary must be a non-empty string.`);
  }

  if (!Array.isArray(output.fixedFingerprints)) {
    errors.push(`${label}.fixedFingerprints must be an array.`);
  } else if (!output.fixedFingerprints.every(isNonEmptyString)) {
    errors.push(`${label}.fixedFingerprints must contain only non-empty strings.`);
  }

  if (!Array.isArray(output.skippedFingerprints)) {
    errors.push(`${label}.skippedFingerprints must be an array.`);
  } else {
    output.skippedFingerprints.forEach((skipped, index) => {
      if (!isRecord(skipped)) {
        errors.push(`${label}.skippedFingerprints[${index}] must be an object.`);
        return;
      }

      if (!isNonEmptyString(skipped.fingerprint)) {
        errors.push(`${label}.skippedFingerprints[${index}].fingerprint must be a non-empty string.`);
      }

      if (!isNonEmptyString(skipped.reason)) {
        errors.push(`${label}.skippedFingerprints[${index}].reason must be a non-empty string.`);
      }
    });
  }

  if (!Array.isArray(output.verification)) {
    errors.push(`${label}.verification must be an array.`);
  } else {
    output.verification.forEach((entry, index) => {
      if (!isRecord(entry)) {
        errors.push(`${label}.verification[${index}] must be an object.`);
        return;
      }

      if (!isNonEmptyString(entry.command)) {
        errors.push(`${label}.verification[${index}].command must be a non-empty string.`);
      }

      if (typeof entry.result !== "string" || !ALLOWED_FIX_VERIFICATION_RESULTS.has(entry.result)) {
        errors.push(`${label}.verification[${index}].result must be one of passed, failed, not_run.`);
      }

      if (typeof entry.notes !== "string") {
        errors.push(`${label}.verification[${index}].notes must be a string.`);
      }
    });
  }

  const coveredFingerprints = new Set<string>();

  if (Array.isArray(output.fixedFingerprints)) {
    for (const fingerprint of output.fixedFingerprints) {
      if (!isNonEmptyString(fingerprint)) {
        continue;
      }

      if (coveredFingerprints.has(fingerprint)) {
        errors.push(`${label} covers duplicate fingerprint: ${fingerprint}`);
      }

      coveredFingerprints.add(fingerprint);

      if (!validFingerprints.has(fingerprint)) {
        errors.push(`${label} covers unknown fixed fingerprint: ${fingerprint}`);
      }
    }
  }

  if (Array.isArray(output.skippedFingerprints)) {
    for (const skipped of output.skippedFingerprints) {
      if (!isRecord(skipped) || !isNonEmptyString(skipped.fingerprint)) {
        continue;
      }

      if (coveredFingerprints.has(skipped.fingerprint)) {
        errors.push(`${label} covers duplicate fingerprint: ${skipped.fingerprint}`);
      }

      coveredFingerprints.add(skipped.fingerprint);

      if (!validFingerprints.has(skipped.fingerprint)) {
        errors.push(`${label} covers unknown skipped fingerprint: ${skipped.fingerprint}`);
      }
    }
  }

  for (const fingerprint of validFingerprints) {
    if (!coveredFingerprints.has(fingerprint)) {
      errors.push(`${label} omitted valid fingerprint: ${fingerprint}`);
    }
  }

  return errors;
};

export const assertValidFixSummaryOutput = (
  output: unknown,
  validFingerprints: ReadonlySet<string>,
  label = "Fix summary",
): FixSummary => {
  const errors = validateFixSummaryOutput(output, validFingerprints, label);

  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }

  return output as FixSummary;
};

export const validateRereviewOutput = (output: unknown, label = "Re-review output") => {
  const errors: string[] = [];

  if (!isRecord(output)) {
    return [`${label} must be an object.`];
  }

  if (output.summary !== undefined && typeof output.summary !== "string") {
    errors.push(`${label}.summary must be a string when present.`);
  }

  if (typeof output.allValidFindingsResolved !== "boolean") {
    errors.push(`${label}.allValidFindingsResolved must be a boolean.`);
  }

  if (!Array.isArray(output.remainingFindings)) {
    errors.push(`${label}.remainingFindings must be an array.`);
  } else {
    output.remainingFindings.forEach((finding, index) => {
      errors.push(...validateFindingEntry(finding, `${label}.remainingFindings[${index}]`));
    });
  }

  if (
    typeof output.stopReason !== "string" ||
    !ALLOWED_REREVIEW_STOP_REASONS.has(output.stopReason)
  ) {
    errors.push(`${label}.stopReason must be one of clean, remaining_findings, verification_blocked.`);
  }

  const remainingCount = Array.isArray(output.remainingFindings) ? output.remainingFindings.length : 0;

  if (output.stopReason === "clean" && remainingCount > 0) {
    errors.push(`${label}.stopReason clean conflicts with non-empty remainingFindings.`);
  }

  if (output.stopReason === "clean" && output.allValidFindingsResolved === false) {
    errors.push(`${label}.stopReason clean conflicts with unresolved valid findings.`);
  }

  if (output.stopReason === "remaining_findings" && remainingCount === 0) {
    errors.push(`${label}.stopReason remaining_findings requires at least one remaining finding.`);
  }

  if (output.allValidFindingsResolved === false && remainingCount === 0) {
    errors.push(`${label}.allValidFindingsResolved false requires at least one remaining finding.`);
  }

  return errors;
};

export const assertValidRereviewOutput = (
  output: unknown,
  label = "Re-review output",
): RereviewOutput => {
  const errors = validateRereviewOutput(output, label);

  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }

  return output as RereviewOutput;
};

export const aggregateRereviews = (rereviews: ProfiledOutput<RereviewOutput>[]): RereviewOutput => {
  const validationErrors = rereviews.flatMap((rereview) =>
    validateRereviewOutput(rereview.output, `${rereview.profile} re-review output`),
  );

  if (validationErrors.length > 0) {
    return {
      summary: `Blocked by malformed re-review output: ${validationErrors.join(" ")}`,
      allValidFindingsResolved: false,
      remainingFindings: [],
      stopReason: "verification_blocked",
    };
  }

  const remaining = aggregateFindings(
    rereviews.map((rereview) => ({
      profile: rereview.profile,
      output: {
        summary: rereview.output.summary,
        findings: rereview.output.remainingFindings ?? [],
      },
    })),
  );
  const hasVerificationBlock = rereviews.some(
    (rereview) => rereview.output.stopReason === "verification_blocked",
  );
  const allValidFindingsResolved = rereviews.every(
    (rereview) => rereview.output.allValidFindingsResolved === true,
  );
  const unresolvedWithoutFindings = !allValidFindingsResolved && !remaining.findings?.length;
  const isVerificationBlocked = hasVerificationBlock || unresolvedWithoutFindings;

  return {
    summary:
      unresolvedWithoutFindings
        ? "Blocked by unresolved valid findings without actionable remaining findings."
        : remaining.findings?.length || hasVerificationBlock
        ? `${remaining.findings?.length ?? 0} remaining finding(s) from ${rereviews.length} re-reviewer(s).`
        : `Clean across ${rereviews.length} re-reviewer(s).`,
    allValidFindingsResolved,
    remainingFindings: remaining.findings ?? [],
    stopReason: isVerificationBlocked
      ? "verification_blocked"
      : remaining.findings?.length
        ? "remaining_findings"
        : "clean",
  };
};

const cleanMarkdown = (value: string) =>
  value
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const extractAffectedFiles = (value: string) => {
  const files = new Set<string>();
  const linkPattern = /\]\((?:\/home\/agent\/workspace\/)?([^)\s#:]+)(?::\d+)?\)/g;
  let match: RegExpExecArray | null;

  while ((match = linkPattern.exec(value)) !== null) {
    const filePath = match[1];

    if (!filePath.startsWith("http")) {
      files.add(filePath);
    }
  }

  return [...files];
};

export const extractMarkdownFindings = (stdout: string): FindingsOutput => {
  const findingPattern = /^-\s+\*\*(P[0-3])\*\*\s+([\s\S]*?)(?=\n-\s+\*\*P[0-3]\*\*|\s*$)/gm;
  const findings: Finding[] = [];
  let match: RegExpExecArray | null;

  while ((match = findingPattern.exec(stdout)) !== null) {
    const severity = match[1];
    const rawEvidence = match[2].trim();
    const affectedFiles = extractAffectedFiles(rawEvidence);
    const evidence = cleanMarkdown(rawEvidence);
    const title = evidence.split(".")[0]?.slice(0, 120) || `Unstructured ${severity} finding`;
    const fingerprint = `${affectedFiles[0] ?? "unstructured"}:${findings.length + 1}:markdown-review`;

    findings.push({
      fingerprint,
      severity,
      confidence: 0.5,
      title,
      evidence,
      affectedFiles,
      reproductionCommand: "",
      expectedFailure: "",
      suggestedFix: evidence,
    });
  }

  return {
    summary:
      findings.length > 0
        ? `Recovered ${findings.length} finding(s) from untagged Markdown reviewer output.`
        : "Reviewer output did not include tagged JSON or parseable Markdown findings.",
    findings,
  };
};

export const extractTaggedJson = <T,>(stdout: string, tag: string): T => {
  const match = stdout.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`));

  if (!match) {
    if (tag === "findings") {
      const recovered = extractMarkdownFindings(stdout);

      if (recovered.findings?.length) {
        return recovered as T;
      }
    }

    throw new Error(`Missing <${tag}> JSON output`);
  }

  const raw = match[1]
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  return JSON.parse(raw) as T;
};

export const createSidecarBranchName = ({
  runId,
  cycle,
  phase,
  profile,
}: {
  runId: string;
  cycle: number;
  phase: "review" | "rereview";
  profile: string;
}) => `sandcastle/pr-review-sidecar/${runId}/${phase}-${cycle}-${profile}`;

export const withSidecarSandbox = async <TResult, TSandbox extends SidecarSandboxHandle>({
  sourceRef,
  sidecarBranch,
  run,
  deps,
}: {
  sourceRef: string;
  sidecarBranch: string;
  run: (sandbox: TSandbox) => Promise<TResult>;
  deps: SidecarLifecycleDeps<TSandbox>;
}) => {
  let sidecarSandbox: TSandbox | undefined;

  try {
    await deps.execFile("git", ["branch", sidecarBranch, sourceRef]);
    sidecarSandbox = await deps.createSandbox(sidecarBranch);

    return await run(sidecarSandbox);
  } finally {
    if (sidecarSandbox) {
      try {
        await sidecarSandbox.close();
      } catch (error) {
        deps.onCleanupError?.(
          `Sidecar sandbox close failed for ${sidecarBranch}: ${getErrorMessage(error)}`,
        );
      }
    }

    try {
      const worktreeList = await deps.execFile("git", ["worktree", "list", "--porcelain"]);
      const sidecarWorktreePath = findWorktreePathForBranch(
        getExecStdout(worktreeList),
        sidecarBranch,
      );

      if (sidecarWorktreePath) {
        await deps.execFile("git", ["worktree", "remove", "--force", sidecarWorktreePath]);
      }
    } catch (error) {
      deps.onCleanupError?.(
        `Sidecar worktree cleanup failed for ${sidecarBranch}: ${getErrorMessage(error)}`,
      );
    }

    try {
      await deps.execFile("git", ["branch", "-D", sidecarBranch]);
    } catch (error) {
      deps.onCleanupError?.(
        `Sidecar branch cleanup failed for ${sidecarBranch}: ${getErrorMessage(error)}`,
      );
    }
  }
};

export const remoteBranchExists = async ({
  branchName,
  execFile,
}: {
  branchName: string;
  execFile: ExecFileLike;
}) => {
  try {
    await execFile("git", ["ls-remote", "--exit-code", "--heads", "origin", branchName]);
    return true;
  } catch {
    return false;
  }
};

export const verifyRemoteBaseContainsSha = async ({
  branchName,
  requiredSha,
  execFile,
}: {
  branchName: string;
  requiredSha: string;
  execFile: ExecFileLike;
}) => {
  if (!(await remoteBranchExists({ branchName, execFile }))) {
    return `Remote base origin/${branchName} does not exist; refusing to publish the local base branch automatically.`;
  }

  await execFile("git", ["fetch", "origin", `${branchName}:refs/remotes/origin/${branchName}`]);

  try {
    await execFile("git", ["merge-base", "--is-ancestor", requiredSha, `origin/${branchName}`]);
    return undefined;
  } catch {
    return `Remote base origin/${branchName} does not contain starting commit ${requiredSha}; refusing to open a stale-base review PR.`;
  }
};

export const createReviewPullRequest = async ({
  baseBranch,
  headBranch,
  deps,
}: {
  baseBranch: string;
  headBranch: string;
  deps: RemotePublishDeps;
}) => {
  await deps.preflightGitHubCli();
  await deps.execFile("gh", ["auth", "setup-git", "--hostname", "github.com"], {
    env: deps.hostGitHubCliEnv,
  });
  await deps.execFile("git", ["push", "-u", "origin", `${headBranch}:${headBranch}`], {
    env: deps.hostGitHubCliEnv,
  });

  try {
    return await deps.execTrimmed(
      "gh",
      [
        "pr",
        "create",
        "--base",
        baseBranch,
        "--head",
        headBranch,
        "--title",
        `Sandcastle review fixes for ${baseBranch}`,
        "--body",
        [
          "Automated Sandcastle PR review fixes.",
          "",
          `Run ledger: ${deps.runDir}`,
          `Base branch: ${baseBranch}`,
          `Review branch: ${headBranch}`,
        ].join("\n"),
      ],
      { env: deps.hostGitHubCliEnv },
    );
  } catch (error) {
    const stderr =
      typeof error === "object" &&
      error !== null &&
      "stderr" in error &&
      typeof error.stderr === "string"
        ? error.stderr
        : "";

    if (!stderr.includes("already exists")) {
      throw error;
    }

    return deps.execTrimmed(
      "gh",
      [
        "pr",
        "list",
        "--head",
        headBranch,
        "--base",
        baseBranch,
        "--json",
        "url",
        "--jq",
        ".[0].url",
      ],
      { env: deps.hostGitHubCliEnv },
    );
  }
};

const SENSITIVE_FIX_PATH_PATTERNS = [
  /^\.github\/workflows\//,
  /^\.npmrc$/,
  /^\.yarnrc(?:\.yml)?$/,
  /^\.pnpmfile\.cjs$/,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^package-lock\.json$/,
  /^yarn\.lock$/,
  /^\.sandcastle\/(?:pr-review(?:-core)?\.mts|Dockerfile|\.env(?:\.example)?)$/,
  /(^|\/)\.env(?:\.|$)/,
  /(^|\/)(?:auth|credentials?|secrets?|tokens?)(?:\.|$)/i,
];

const isSensitiveFixPath = (filePath: string) =>
  SENSITIVE_FIX_PATH_PATTERNS.some((pattern) => pattern.test(filePath));

export const evaluateFixDiffPolicy = ({
  changedFiles,
  findings,
  validFingerprints,
}: FixDiffPolicyInput): FixDiffPolicyResult => {
  const validFindings = (findings.findings ?? []).filter((finding) =>
    validFingerprints.has(finding.fingerprint),
  );
  const allowedFiles = new Set(validFindings.flatMap((finding) => finding.affectedFiles));
  const normalizedChangedFiles = [...new Set(changedFiles.filter((filePath) => filePath.trim()))];
  const sensitiveChangedFiles = normalizedChangedFiles.filter(isSensitiveFixPath);
  const errors: string[] = [];

  for (const filePath of normalizedChangedFiles) {
    const isAllowed = allowedFiles.has(filePath);

    if (!isAllowed) {
      errors.push(
        `Unexpected fixer change outside verifier-valid affected files: ${filePath}`,
      );
      continue;
    }

    if (isSensitiveFixPath(filePath)) {
      const hasDirectSensitiveFinding = validFindings.some(
        (finding) =>
          finding.fingerprint.startsWith(`${filePath}:`) &&
          (finding.affectedFiles ?? []).includes(filePath),
      );

      if (!hasDirectSensitiveFinding) {
        errors.push(
          `Sensitive fixer change requires a verifier-valid finding fingerprint on that exact path: ${filePath}`,
        );
      }
    }
  }

  return {
    allowed: errors.length === 0,
    errors,
    changedFiles: normalizedChangedFiles,
    sensitiveChangedFiles,
  };
};

export const decideReviewFinalization = ({
  branchCreated,
  fixerCommitCount,
  shouldCreatePr,
  finalStopReason,
  preservedWorktreePath,
  publishableStopReasons = DEFAULT_PUBLISHABLE_STOP_REASONS,
}: FinalizationInput): FinalizationDecision => {
  if (!branchCreated) {
    return {
      deleteBranch: false,
      preserveBranch: false,
      createPullRequest: false,
    };
  }

  if (preservedWorktreePath) {
    return {
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
      pullRequestSkipped: `Not publishing review branch because the sandbox preserved a dirty worktree at ${preservedWorktreePath}`,
    };
  }

  if (fixerCommitCount === 0) {
    return {
      deleteBranch: true,
      preserveBranch: false,
      createPullRequest: false,
    };
  }

  if (!shouldCreatePr) {
    return {
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
    };
  }

  if (!publishableStopReasons.has(finalStopReason)) {
    return {
      deleteBranch: false,
      preserveBranch: true,
      createPullRequest: false,
      pullRequestSkipped: `Not publishing unresolved review branch with stop reason ${finalStopReason}`,
    };
  }

  return {
    deleteBranch: false,
    preserveBranch: true,
    createPullRequest: true,
  };
};
