import * as runtime from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { execFile as execFileWithCallback } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import {
  aggregateCycleFindings,
  aggregateRereviews,
  assertValidFixSummaryOutput,
  assertValidFindingsOutput,
  assertValidPullRequestDescriptionOutput,
  assertValidRereviewOutput,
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
  extractTaggedJson,
  shellEscape,
  isReviewBranch,
  withSidecarSandbox,
  type CodexEffort,
  type CodexSandboxMode,
  type CyclePromptContext,
  type Finding,
  type FindingsOutput,
  type FixSummary,
  type ProfiledOutput,
  type PullRequestDescriptionOutput,
  type RereviewOutput,
  validateVerifierVerdicts,
  validateFixerCommitContract,
  type VerdictsOutput,
} from "./core.mjs";
import {
  DEFAULT_REVIEW_CONFIG,
  buildReviewPromptPath,
  isReviewRunner,
  loadReviewConfig,
  type ReviewRunner,
} from "./config.mjs";
import { getBuildCommandForPackageManager, isPackageManager } from "./init-core.mjs";

const execFile = promisify(execFileWithCallback);
const BLOCKED_SANDBOX_ENV_KEYS = ["ANTHROPIC_API_KEY", "GH_TOKEN", "OPENAI_API_KEY"] as const;
const MAX_SANDBOX_SIGNAL_LISTENERS = 64;

process.setMaxListeners(Math.max(process.getMaxListeners(), MAX_SANDBOX_SIGNAL_LISTENERS));

type AgentProvider = ReturnType<typeof runtime.codex>;
type SandboxHandle = Awaited<ReturnType<typeof runtime.createSandbox>>;
type ReviewPhase = "review" | "verify" | "fix" | "rereview" | "pr-description";

const PHASE_EFFORTS = {
  review: "xhigh",
  verify: "high",
  fix: "high",
  rereview: "xhigh",
  "pr-description": "high",
} as const satisfies Record<ReviewPhase, CodexEffort>;
const CLAUDE_PHASE_EFFORTS = {
  review: "max",
  verify: "high",
  fix: "high",
  rereview: "max",
  "pr-description": "high",
} as const;
const PHASE_SANDBOX_MODES = {
  review: "read-only",
  verify: "read-only",
  fix: "workspace-write",
  rereview: "read-only",
  "pr-description": "read-only",
} as const satisfies Record<ReviewPhase, CodexSandboxMode>;

let codexAuthPayload = "";
let sandboxStartupEnv: Record<string, string> = {};
let selectedRunner: ReviewRunner = DEFAULT_REVIEW_CONFIG.runner;

const codexAgent = ({
  model,
  effort,
  sandboxMode,
  serviceTier,
}: {
  model: string;
  effort: CodexEffort;
  sandboxMode: CodexSandboxMode;
  serviceTier?: string;
}): AgentProvider => {
  const base = runtime.codex(model, { effort });

  return {
    ...base,
    name: `codex-${effort}${serviceTier ? `-${serviceTier}` : ""}`,
    buildPrintCommand({ prompt }) {
      return buildCodexPrintCommand({
        prompt,
        authPayload: codexAuthPayload,
        model,
        effort,
        sandboxMode,
        serviceTier,
        envExcludes: DEFAULT_CODEX_SHELL_ENVIRONMENT_EXCLUDES,
      });
    },
  };
};

const makePhaseAgent = (phase: ReviewPhase, model: string, serviceTier?: string) =>
  selectedRunner === "claude-code"
    ? runtime.claudeCode(model, { effort: CLAUDE_PHASE_EFFORTS[phase] })
    : codexAgent({
        model,
        serviceTier,
        effort: PHASE_EFFORTS[phase],
        sandboxMode: PHASE_SANDBOX_MODES[phase],
      });

const usage = [
  "Usage:",
  `  review run [--config review.config.mjs] [--base ${DEFAULT_REVIEW_CONFIG.baseRef}] [--cycles ${DEFAULT_REVIEW_CONFIG.maxCycles}] [--brief path/to/brief.md] [--runner codex|claude-code] [--model model-id] [--fast] [--allow-review-branch]`,
  "",
  "Example:",
  `  review run --base ${DEFAULT_REVIEW_CONFIG.baseRef}`,
  `  review run --base ${DEFAULT_REVIEW_CONFIG.baseRef} --fast`,
].join("\n");

const args = process.argv.slice(2);
const positional: string[] = [];
const flags = new Map<string, string>();

for (let index = 0; index < args.length; index++) {
  const arg = args[index];

  if (arg === "-h") {
    flags.set(arg, "true");
    continue;
  }

  if (!arg.startsWith("--")) {
    positional.push(arg);
    continue;
  }

  const next = args[index + 1];
  if (!next || next.startsWith("--")) {
    flags.set(arg, "true");
    continue;
  }

  flags.set(arg, next);
  index++;
}

const wantsHelp = flags.has("--help") || flags.has("-h");

if (wantsHelp) {
  console.error(usage);
  process.exit(0);
}

const { config: reviewConfig, configPath } = await loadReviewConfig({
  configPath: flags.get("--config"),
});
const briefPath =
  flags.get("--brief") ?? positional[0] ?? path.join(reviewConfig.promptDir, "pr-review-brief.md");
const validateBaseRef = (value: string) => {
  const allowedRefPattern = /^(?!-)(?!.*(?:\.\.|@\{|\/\/|\.lock(?:\/|$)))[A-Za-z0-9][A-Za-z0-9._/-]*$/;

  if (!allowedRefPattern.test(value)) {
    throw new Error(
      `Invalid --base value "${value}". Use a simple git ref containing only letters, numbers, '.', '_', '-', and '/'.`,
    );
  }

  return value;
};

const baseRef = validateBaseRef(flags.get("--base") ?? reviewConfig.baseRef);
const runnerFlag = flags.get("--runner");
if (runnerFlag !== undefined && !isReviewRunner(runnerFlag)) {
  throw new Error(`Invalid --runner value "${runnerFlag}". Use codex or claude-code.`);
}
selectedRunner = runnerFlag ?? reviewConfig.runner;
const cycles = Number.parseInt(flags.get("--cycles") ?? String(reviewConfig.maxCycles), 10);
const maxCycles = Number.isFinite(cycles) && cycles > 0 ? cycles : 1;
const useFastServiceTier = flags.has("--fast");
const reviewServiceTier =
  selectedRunner === "codex" && useFastServiceTier ? reviewConfig.fastServiceTier : undefined;
const reviewAgentModel =
  flags.get("--model") ??
  (selectedRunner === "claude-code"
    ? reviewConfig.claudeModel
    : useFastServiceTier
      ? reviewConfig.fastModel
      : reviewConfig.model);
const allowReviewBranch = flags.has("--allow-review-branch");
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
const runDir = path.join(".context", "review-runs", runId);
const branch = `review/run/${runId}`;
const SANDBOX_PNPM_STORE_HOST_PATH = path.resolve(reviewConfig.pnpmStoreHostPath);
const SANDBOX_PNPM_STORE_PATH = reviewConfig.pnpmStorePath;
const usesDefaultCachedPnpmInstall =
  reviewConfig.packageManager === "pnpm" &&
  reviewConfig.installCommand === DEFAULT_REVIEW_CONFIG.installCommand;
const sandboxInstallCommand = usesDefaultCachedPnpmInstall
  ? buildCachedPnpmInstallCommand({
      storePath: SANDBOX_PNPM_STORE_PATH,
    })
  : reviewConfig.installCommand;
const sandboxSetupCommands = [
  {
    name: "sandbox-setup-safe-directory",
    command: "git config --global --add safe.directory /home/agent/workspace",
  },
  {
    name: "sandbox-setup-git-writable",
    command: buildGitWritableProbeCommand({ branchSlug: "{{SANDBOX_BRANCH_SLUG}}" }),
  },
  {
    name: "sandbox-setup-install",
    command: sandboxInstallCommand,
  },
] as const;

const stringify = (value: unknown) => JSON.stringify(value, null, 2);
let cyclePromptContexts: CyclePromptContext[] = [];

const buildPriorCycleContextJson = () =>
  stringify({
    priorCycles: cyclePromptContexts,
  });

const writeJson = (fileName: string, value: unknown) =>
  writeFile(path.join(runDir, fileName), `${stringify(value)}\n`);

const buildRunLogPath = (name: string) => {
  const safeName = name.replace(/[^A-Za-z0-9._-]/g, "-");
  return path.join(runDir, "logs", `${safeName}.log`);
};

const buildRunLogging = (name: string) =>
  ({
    type: "file",
    path: buildRunLogPath(name),
  }) as const;

const execTrimmed = async (command: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
  const { stdout } = await execFile(command, args, options);

  return String(stdout).trim();
};

const execOptionalTrimmed = async (command: string, args: string[]) => {
  try {
    return await execTrimmed(command, args);
  } catch {
    return "";
  }
};

const commandSucceeds = async (command: string, args: string[]) => {
  try {
    await execFile(command, args);
    return true;
  } catch {
    return false;
  }
};

const getExecErrorMessage = (error: unknown) => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};

const getDirectBuildCommand = () => {
  const explicitConfigPath = flags.get("--config");

  if (!explicitConfigPath) {
    return getBuildCommandForPackageManager(reviewConfig.packageManager);
  }

  const configArg = `--config ${shellEscape(explicitConfigPath)}`;

  if (!isPackageManager(reviewConfig.packageManager)) {
    return `review build-image ${configArg}`;
  }

  switch (reviewConfig.packageManager) {
    case "npm":
      return `npm exec -- review build-image ${configArg}`;
    case "bun":
      return `bunx review build-image ${configArg}`;
    case "pnpm":
      return `pnpm exec review build-image ${configArg}`;
  }
};

const assertDockerImageAvailable = async () => {
  const dockerAvailable = await commandSucceeds("docker", ["--version"]);

  if (!dockerAvailable) {
    console.error(
      [
        "Docker is required for review sandboxes, but `docker --version` failed.",
        "Start Docker Desktop or install Docker, then rerun review.",
      ].join("\n"),
    );
    process.exit(1);
  }

  const dockerDaemonAvailable = await commandSucceeds("docker", ["info"]);

  if (!dockerDaemonAvailable) {
    console.error(
      [
        "Docker is installed, but the Docker daemon is not reachable.",
        "Start Docker Desktop or fix Docker daemon access, then rerun review.",
      ].join("\n"),
    );
    process.exit(1);
  }

  const dockerImageAvailable = await commandSucceeds("docker", [
    "image",
    "inspect",
    reviewConfig.imageName,
  ]);

  if (!dockerImageAvailable) {
    console.error(
      [
        `Docker image ${reviewConfig.imageName} was not found locally.`,
        "Build it first with:",
        `  ${getDirectBuildCommand()}`,
      ].join("\n"),
    );
    process.exit(1);
  }
};

await assertDockerImageAvailable();

const hostCodexHome = process.env.CODEX_HOME
  ? path.resolve(process.env.CODEX_HOME)
  : path.join(homedir(), ".codex");
const codexAuthPath = path.join(hostCodexHome, "auth.json");
const codexAuthJson = existsSync(codexAuthPath) ? readFileSync(codexAuthPath, "utf8") : undefined;
codexAuthPayload = codexAuthJson ? Buffer.from(codexAuthJson).toString("base64") : "";
sandboxStartupEnv = Object.fromEntries(
  BLOCKED_SANDBOX_ENV_KEYS.map((key) => [key, ""]),
);

const hostClaudeHome = path.join(homedir(), ".claude");
const claudeCredentialMounts = () =>
  selectedRunner === "claude-code" && existsSync(hostClaudeHome)
    ? [
        {
          hostPath: hostClaudeHome,
          sandboxPath: "/home/agent/.claude",
        },
      ]
    : [];

const createWritableGitMounts = async (sandboxBranch: string) => {
  const gitEntryPath = path.resolve(".git");
  const gitEntryStat = await stat(gitEntryPath);
  const worktreeName = createReviewWorktreeName(sandboxBranch);
  const sandboxGitFileHostPath = path.join(runDir, "sandbox-git-files", `${worktreeName}.git`);
  const plan = buildWritableGitMountPlan({
    gitEntryPath,
    gitEntryType: gitEntryStat.isDirectory() ? "directory" : "file",
    gitEntryContent: gitEntryStat.isDirectory() ? undefined : await readFile(gitEntryPath, "utf8"),
    sandboxGitFileHostPath,
    worktreeName,
  });

  await mkdir(path.dirname(sandboxGitFileHostPath), { recursive: true });
  await writeFile(sandboxGitFileHostPath, plan.gitFileContent);

  return plan.mounts;
};

const createReviewSandbox = async (sandboxBranch: string) => {
  await mkdir(SANDBOX_PNPM_STORE_HOST_PATH, { recursive: true });
  const writableGitMounts = await createWritableGitMounts(sandboxBranch);

  return runtime.createSandbox({
    branch: sandboxBranch,
    sandbox: docker({
      imageName: reviewConfig.imageName,
      env: sandboxStartupEnv,
      mounts: [
        ...writableGitMounts,
        {
          hostPath: SANDBOX_PNPM_STORE_HOST_PATH,
          sandboxPath: SANDBOX_PNPM_STORE_PATH,
        },
        ...claudeCredentialMounts(),
      ],
    }),
  });
};

const shellSetupAgent = (command: string): AgentProvider => ({
  name: "checked-sandbox-setup",
  env: {},
  captureSessions: false,
  buildPrintCommand() {
    return {
      command: `sh -lc ${shellEscape(buildCheckedSetupScript(command))}`,
    };
  },
  parseStreamLine(line) {
    return [{ type: "text", text: `${line}\n` }];
  },
});

const runCheckedSandboxSetup = async (sandboxHandle: SandboxHandle, sandboxBranch: string) => {
  const setupLogPrefix = createReviewWorktreeName(sandboxBranch);

  for (const setup of sandboxSetupCommands) {
    const command = setup.command.replaceAll("{{SANDBOX_BRANCH_SLUG}}", setupLogPrefix);

    await sandboxHandle.run({
      name: setup.name,
      maxIterations: 1,
      completionSignal: "<promise>COMPLETE</promise>",
      idleTimeoutSeconds: 120,
      agent: shellSetupAgent(command),
      prompt: "",
      logging: buildRunLogging(`${setupLogPrefix}-${setup.name}`),
    });
  }
};

const createReadyReviewSandbox = async (sandboxBranch: string) => {
  const sandboxHandle = await createReviewSandbox(sandboxBranch);

  try {
    await runCheckedSandboxSetup(sandboxHandle, sandboxBranch);
    return sandboxHandle;
  } catch (error) {
    try {
      await sandboxHandle.close();
    } catch (closeError) {
      console.error(`Sandbox close after setup failure failed: ${getExecErrorMessage(closeError)}`);
    }

    throw error;
  }
};

const collectSettled = <T,>(settled: PromiseSettledResult<T>[]) => {
  const values: T[] = [];
  const errors: string[] = [];

  for (const result of settled) {
    if (result.status === "fulfilled") {
      values.push(result.value);
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
  }

  return { values, errors };
};

const runProfiledFindings = async ({
  sourceRef,
  cycle,
  profile,
  brief,
}: {
  sourceRef: string;
  cycle: number;
  profile: string;
  brief: string;
}): Promise<ProfiledOutput<FindingsOutput>> => {
  const sidecarBranch = createSidecarBranchName({ runId, cycle, phase: "review", profile });
  const result = await withSidecarSandbox({
    sourceRef,
    sidecarBranch,
    deps: {
      execFile,
      createSandbox: createReadyReviewSandbox,
      onCleanupError: (message) => console.error(message),
    },
    run: (sandbox) =>
      sandbox.run({
        name: `review-${profile}-${cycle}`,
        maxIterations: 1,
        completionSignal: "<promise>COMPLETE</promise>",
        agent: makePhaseAgent("review", reviewAgentModel, reviewServiceTier),
        promptFile: buildReviewPromptPath(reviewConfig, "pr-review-findings-prompt.md"),
        logging: buildRunLogging(`review-${profile}-${cycle}`),
        promptArgs: {
          BASE_REF: baseRef,
          HANDOFF: brief,
          REVIEW_PROFILE: profile,
          REVIEW_STANDARDS: reviewStandards,
          PRIOR_CYCLE_CONTEXT_JSON: buildPriorCycleContextJson(),
        },
      }),
  });

  await writeFile(path.join(runDir, `cycle-${cycle}-review-${profile}.stdout.md`), result.stdout);

  return {
    profile,
    branch: sidecarBranch,
    output: assertValidFindingsOutput(
      extractTaggedJson<unknown>(result.stdout, "findings"),
      `${profile} reviewer output`,
    ),
  };
};

const runProfiledRereview = async ({
  sourceRef,
  cycle,
  profile,
  brief,
  findings,
  verdicts,
  fixSummary,
}: {
  sourceRef: string;
  cycle: number;
  profile: string;
  brief: string;
  findings: FindingsOutput;
  verdicts: VerdictsOutput;
  fixSummary: FixSummary;
}): Promise<ProfiledOutput<RereviewOutput>> => {
  const sidecarBranch = createSidecarBranchName({ runId, cycle, phase: "rereview", profile });
  const result = await withSidecarSandbox({
    sourceRef,
    sidecarBranch,
    deps: {
      execFile,
      createSandbox: createReadyReviewSandbox,
      onCleanupError: (message) => console.error(message),
    },
    run: (sandbox) =>
      sandbox.run({
        name: `rereview-${profile}-${cycle}`,
        maxIterations: 1,
        completionSignal: "<promise>COMPLETE</promise>",
        agent: makePhaseAgent("rereview", reviewAgentModel, reviewServiceTier),
        promptFile: buildReviewPromptPath(reviewConfig, "pr-review-rereview-prompt.md"),
        logging: buildRunLogging(`rereview-${profile}-${cycle}`),
        promptArgs: {
          BASE_REF: baseRef,
          HANDOFF: brief,
          FINDINGS_JSON: stringify(findings),
          VERDICTS_JSON: stringify(verdicts),
          FIX_SUMMARY_JSON: stringify(fixSummary),
          REREVIEW_PROFILE: profile,
          REVIEW_STANDARDS: reviewStandards,
          PRIOR_CYCLE_CONTEXT_JSON: buildPriorCycleContextJson(),
        },
      }),
  });

  await writeFile(path.join(runDir, `cycle-${cycle}-rereview-${profile}.stdout.md`), result.stdout);

  return {
    profile,
    branch: sidecarBranch,
    output: assertValidRereviewOutput(
      extractTaggedJson<unknown>(result.stdout, "rereview"),
      `${profile} re-review output`,
    ),
  };
};

const syncRunLedgerToSandboxWorktree = async (sandbox: SandboxHandle) => {
  const sandboxRunDir = path.join(sandbox.worktreePath, runDir);

  await rm(sandboxRunDir, { recursive: true, force: true });
  await mkdir(path.dirname(sandboxRunDir), { recursive: true });
  await cp(runDir, sandboxRunDir, { recursive: true, force: true });

  return sandboxRunDir;
};

const generatePullRequestDescription = async ({
  sandbox,
  finalStopReason,
}: {
  sandbox: SandboxHandle;
  finalStopReason: string;
}): Promise<PullRequestDescriptionOutput> => {
  const sandboxRunDir = await syncRunLedgerToSandboxWorktree(sandbox);
  let result: Awaited<ReturnType<SandboxHandle["run"]>>;

  try {
    result = await sandbox.run({
      name: "pull-request-description",
      maxIterations: 1,
      completionSignal: "<promise>COMPLETE</promise>",
      agent: makePhaseAgent("pr-description", reviewAgentModel, reviewServiceTier),
      promptFile: buildReviewPromptPath(reviewConfig, "pr-review-pr-description-prompt.md"),
      logging: buildRunLogging("pull-request-description"),
      promptArgs: {
        BASE_REF: baseRef,
        REVIEW_BRANCH: branch,
        STARTING_BRANCH: startingBranch || "(detached)",
        STARTING_SHA: startingSha,
        FINAL_STOP_REASON: finalStopReason,
        FIXER_COMMITS_JSON: stringify(fixerCommitShas),
        RUN_LEDGER_PATH: runDir,
        CYCLE_CONTEXT_JSON: stringify(cyclePromptContexts),
      },
    });
  } finally {
    await rm(sandboxRunDir, { recursive: true, force: true });
  }

  await writeFile(path.join(runDir, "pull-request-description.stdout.md"), result.stdout);

  const description = assertValidPullRequestDescriptionOutput(
    extractTaggedJson<unknown>(result.stdout, "pull_request"),
  );
  await writeJson("pull-request-description.json", description);

  return description;
};

const publishReviewPullRequest = async ({
  description,
}: {
  description: PullRequestDescriptionOutput;
}) => {
  const baseBranch = buildPullRequestBaseBranch(baseRef);
  const bodyPath = path.join(runDir, "pull-request-body.md");

  await writeFile(bodyPath, `${description.body}\n`);
  await execFile("git", ["push", "-u", "origin", `${branch}:${branch}`]);

  const existingUrl = await execOptionalTrimmed("gh", [
    "pr",
    "list",
    "--head",
    branch,
    "--base",
    baseBranch,
    "--state",
    "open",
    "--limit",
    "1",
    "--json",
    "url",
    "--jq",
    ".[0].url // \"\"",
  ]);

  if (existingUrl) {
    return {
      url: existingUrl,
      baseBranch,
      headBranch: branch,
      reusedExisting: true,
    };
  }

  const url = await execTrimmed("gh", [
    "pr",
    "create",
    "--base",
    baseBranch,
    "--head",
    branch,
    "--title",
    description.title,
    "--body-file",
    bodyPath,
  ]);

  return {
    url,
    baseBranch,
    headBranch: branch,
    reusedExisting: false,
  };
};

await mkdir(path.join(runDir, "logs"), { recursive: true });

const brief = await readFile(path.resolve(briefPath), "utf8");
const reviewStandards = await readFile(
  path.resolve(path.join(reviewConfig.promptDir, "REVIEW_STANDARDS.md")),
  "utf8",
);
await writeFile(path.join(runDir, "brief.md"), brief);
const startingBranch = await execTrimmed("git", ["branch", "--show-current"]);
const startingSha = await execTrimmed("git", ["rev-parse", "HEAD"]);

if (startingBranch && isReviewBranch(startingBranch) && !allowReviewBranch) {
  console.error(
    `Refusing to start from generated review branch ${startingBranch}. Check out the product branch or pass --allow-review-branch for intentional debugging.`,
  );
  process.exit(1);
}

console.log(`Review run: ${runId}`);
console.log(`Branch: ${branch}`);
console.log(`Base ref: ${baseRef}`);
console.log(`Start branch: ${startingBranch || "(detached)"}`);
console.log(`Brief: ${briefPath}`);
console.log(`Config: ${configPath ?? "(defaults)"}`);
console.log(`Image: ${reviewConfig.imageName}`);
console.log(
  `Agent: ${selectedRunner} (${reviewAgentModel}${reviewServiceTier ? `, service_tier=${reviewServiceTier}` : ""})`,
);
console.log(
  selectedRunner === "claude-code"
    ? `Reasoning efforts: review=${CLAUDE_PHASE_EFFORTS.review}, verify=${CLAUDE_PHASE_EFFORTS.verify}, fix=${CLAUDE_PHASE_EFFORTS.fix}, rereview=${CLAUDE_PHASE_EFFORTS.rereview}`
    : `Reasoning efforts: review=${PHASE_EFFORTS.review}, verify=${PHASE_EFFORTS.verify}, fix=${PHASE_EFFORTS.fix}, rereview=${PHASE_EFFORTS.rereview}`,
);
console.log(`Review profiles: ${reviewConfig.reviewProfiles.join(", ")}`);
console.log(`Re-review profiles: ${reviewConfig.rereviewProfiles.join(", ")}`);
console.log(`Ledger: ${runDir}`);

const runRecord: Record<string, unknown> = {
  runId,
  branch,
  baseRef,
  startingSha,
  startingBranch,
  configPath,
  imageName: reviewConfig.imageName,
  installCommand: sandboxInstallCommand,
  configuredInstallCommand: reviewConfig.installCommand,
  promptDir: reviewConfig.promptDir,
  agent: selectedRunner,
  model: reviewAgentModel,
  serviceTier: reviewServiceTier,
  phaseEfforts: selectedRunner === "claude-code" ? CLAUDE_PHASE_EFFORTS : PHASE_EFFORTS,
  phaseSandboxModes: PHASE_SANDBOX_MODES,
  reviewProfiles: reviewConfig.reviewProfiles,
  rereviewProfiles: reviewConfig.rereviewProfiles,
  briefPath: path.resolve(briefPath),
  runDir,
  startedAt: new Date().toISOString(),
  cycles: [],
};

let sandbox: Awaited<ReturnType<typeof runtime.createSandbox>> | undefined;
let branchCreated = false;
const fixerCommitShas: string[] = [];
let finalStopReason: string | undefined;

try {
  // The runtime dependency falls back to `git worktree add -b` by matching Git's
  // English "invalid reference" stderr. Pre-create the branch so localized Git
  // output (for example Italian) does not break worktree creation.
  await execFile("git", ["branch", branch, "HEAD"]);
  branchCreated = true;

  try {
    sandbox = await createReadyReviewSandbox(branch);
  } catch (error) {
    finalStopReason = "verification_blocked";
    runRecord.sandboxSetupError = getExecErrorMessage(error);
    throw error;
  }

  let findings: FindingsOutput | undefined;
  let verdicts: VerdictsOutput | undefined;
  let fixSummary: FixSummary | undefined;
  let rereview: RereviewOutput | undefined;
  let carriedRereviewFindings: Finding[] = [];
  const terminalRereviewStopReasons = new Set(["clean", "verification_blocked"] as const);

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    console.log(`\n=== Review cycle ${cycle}/${maxCycles} ===\n`);

    const reviewSettled = await Promise.allSettled(
      reviewConfig.reviewProfiles.map((profile) =>
        runProfiledFindings({
          sourceRef: branch,
          cycle,
          profile,
          brief,
        }),
      ),
    );
    const { values: reviewOutputs, errors: reviewErrors } = collectSettled(reviewSettled);
    await writeJson(`cycle-${cycle}-review-outputs.json`, reviewOutputs);

    findings = aggregateCycleFindings(reviewOutputs, carriedRereviewFindings);
    await writeJson(`cycle-${cycle}-aggregated-findings.json`, findings);

    if (reviewErrors.length > 0) {
      console.log("One or more reviewer profiles failed. Stopping.");
      await writeJson(`cycle-${cycle}-review-errors.json`, reviewErrors);
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        reviewOutputs,
        reviewErrors,
        stopReason: "verification_blocked",
      });
      finalStopReason = "verification_blocked";
      break;
    }

    if (!findings.findings?.length) {
      console.log("No actionable findings. Stopping.");
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        reviewOutputs,
        stopReason: "no_findings",
      });
      finalStopReason = "no_findings";
      break;
    }

    const verifyResult = await sandbox.run({
      name: `verify-${cycle}`,
      maxIterations: 1,
      completionSignal: "<promise>COMPLETE</promise>",
      agent: makePhaseAgent("verify", reviewAgentModel, reviewServiceTier),
      promptFile: buildReviewPromptPath(reviewConfig, "pr-review-verify-prompt.md"),
      logging: buildRunLogging(`verify-${cycle}`),
      promptArgs: {
        BASE_REF: baseRef,
        HANDOFF: brief,
        FINDINGS_JSON: stringify(findings),
        REVIEW_STANDARDS: reviewStandards,
        PRIOR_CYCLE_CONTEXT_JSON: buildPriorCycleContextJson(),
      },
    });

    await writeFile(path.join(runDir, `cycle-${cycle}-verify.stdout.md`), verifyResult.stdout);

    let verdictValidation: ReturnType<typeof validateVerifierVerdicts>;

    try {
      verdicts = extractTaggedJson<VerdictsOutput>(verifyResult.stdout, "verdicts");
      await writeJson(`cycle-${cycle}-verdicts.json`, verdicts);
      verdictValidation = validateVerifierVerdicts(findings, verdicts);
    } catch (error) {
      const verificationErrors = [getExecErrorMessage(error)];
      console.log("Verifier output was not machine-readable. Stopping.");
      await writeJson(`cycle-${cycle}-verification-errors.json`, verificationErrors);
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        reviewOutputs,
        verificationErrors,
        stopReason: "verification_blocked",
      });
      finalStopReason = "verification_blocked";
      break;
    }

    if (verdictValidation.errors.length > 0) {
      console.log("Verifier output did not cover every finding. Stopping.");
      await writeJson(`cycle-${cycle}-verification-errors.json`, verdictValidation.errors);
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        verdicts,
        verificationErrors: verdictValidation.errors,
        stopReason: "verification_blocked",
      });
      finalStopReason = "verification_blocked";
      break;
    }

    const validFingerprints = verdictValidation.validFingerprints;

    if (validFingerprints.size === 0) {
      console.log("Verifier found no valid findings. Stopping.");
      const cyclePromptContext = buildCyclePromptContext({ cycle, findings, verdicts });
      cyclePromptContexts = [...cyclePromptContexts, cyclePromptContext];
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        verdicts,
        cyclePromptContext,
        stopReason: "no_valid_findings",
      });
      finalStopReason = "no_valid_findings";
      break;
    }

    const fixResult = await sandbox.run({
      name: `fix-${cycle}`,
      maxIterations: 10,
      completionSignal: "<promise>COMPLETE</promise>",
      agent: makePhaseAgent("fix", reviewAgentModel, reviewServiceTier),
      promptFile: buildReviewPromptPath(reviewConfig, "pr-review-fix-prompt.md"),
      logging: buildRunLogging(`fix-${cycle}`),
      promptArgs: {
        BASE_REF: baseRef,
        HANDOFF: brief,
        FINDINGS_JSON: stringify(findings),
        VERDICTS_JSON: stringify(verdicts),
        REVIEW_STANDARDS: reviewStandards,
        PRIOR_CYCLE_CONTEXT_JSON: buildPriorCycleContextJson(),
      },
    });
    fixerCommitShas.push(...fixResult.commits.map((commit) => commit.sha));

    await writeFile(path.join(runDir, `cycle-${cycle}-fix.stdout.md`), fixResult.stdout);

    try {
      fixSummary = assertValidFixSummaryOutput(
        extractTaggedJson<unknown>(fixResult.stdout, "fix_summary"),
        validFingerprints,
      );
      const commitContractErrors = validateFixerCommitContract(fixSummary, fixResult.commits);

      if (commitContractErrors.length > 0) {
        throw new Error(commitContractErrors.join(" "));
      }

      await writeJson(`cycle-${cycle}-fix-summary.json`, fixSummary);
    } catch (error) {
      const fixSummaryErrors = [getExecErrorMessage(error)];
      console.log("Fixer output or commit contract failed. Stopping.");
      await writeJson(`cycle-${cycle}-fix-summary-errors.json`, fixSummaryErrors);
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        reviewOutputs,
        verdicts,
        fixSummaryErrors,
        commits: fixResult.commits,
        stopReason: "verification_blocked",
      });
      finalStopReason = "verification_blocked";
      break;
    }

    if (!findings || !verdicts || !fixSummary) {
      throw new Error("Internal error: re-review requires findings, verdicts, and fix summary.");
    }

    const rereviewFindings = findings;
    const rereviewVerdicts = verdicts;
    const rereviewFixSummary = fixSummary;
    const rereviewSettled = await Promise.allSettled(
      reviewConfig.rereviewProfiles.map((profile) =>
        runProfiledRereview({
          sourceRef: branch,
          cycle,
          profile,
          brief,
          findings: rereviewFindings,
          verdicts: rereviewVerdicts,
          fixSummary: rereviewFixSummary,
        }),
      ),
    );
    const { values: rereviewOutputs, errors: rereviewErrors } = collectSettled(rereviewSettled);
    await writeJson(`cycle-${cycle}-rereview-outputs.json`, rereviewOutputs);

    rereview = aggregateRereviews(rereviewOutputs);
    await writeJson(`cycle-${cycle}-aggregated-rereview.json`, rereview);
    const cyclePromptContext = buildCyclePromptContext({
      cycle,
      findings,
      verdicts,
      fixSummary,
      rereview,
    });
    cyclePromptContexts = [...cyclePromptContexts, cyclePromptContext];

    if (rereviewErrors.length > 0) {
      console.log("One or more re-review profiles failed. Stopping.");
      await writeJson(`cycle-${cycle}-rereview-errors.json`, rereviewErrors);
      (runRecord.cycles as unknown[]).push({
        cycle,
        findings,
        reviewOutputs,
        verdicts,
        fixSummary,
        rereviewOutputs,
        rereviewErrors,
        rereview,
        cyclePromptContext,
        commits: fixResult.commits,
        stopReason: "verification_blocked",
      });
      finalStopReason = "verification_blocked";
      break;
    }

    (runRecord.cycles as unknown[]).push({
      cycle,
      findings,
      reviewOutputs,
      verdicts,
      fixSummary,
      rereviewOutputs,
      rereview,
      cyclePromptContext,
      commits: fixResult.commits,
    });

    const stopReason = rereview.stopReason;
    finalStopReason = stopReason;
    carriedRereviewFindings =
      stopReason === "remaining_findings" ? rereview.remainingFindings ?? [] : [];

    if (terminalRereviewStopReasons.has(stopReason as "clean" | "verification_blocked")) {
      if (stopReason === "clean") {
        console.log("Re-review is clean. Stopping.");
      } else {
        console.log("Re-review is verification blocked. Stopping.");
      }
      break;
    }
  }

  const publicationDecision = decidePullRequestPublication({
    preserveBranch: branchCreated && fixerCommitShas.length > 0,
    fixerCommitCount: fixerCommitShas.length,
    finalStopReason: finalStopReason ?? "max_cycles_exhausted",
  });
  runRecord.pullRequestPublicationDecision = publicationDecision;

  if (publicationDecision.publish) {
    if (!sandbox) {
      throw new Error("Internal error: PR publication requires an active review sandbox.");
    }

    const pipelineStopReason = finalStopReason ?? "max_cycles_exhausted";
    console.log("Generating pull request description.");

    try {
      const description = await generatePullRequestDescription({
        sandbox,
        finalStopReason: pipelineStopReason,
      });
      console.log("Creating pull request for fixer commits.");
      const pullRequest = await publishReviewPullRequest({ description });
      runRecord.pullRequest = pullRequest;
      console.log(`Pull request: ${pullRequest.url}`);
    } catch (error) {
      runRecord.pullRequestError = getExecErrorMessage(error);
      runRecord.pipelineStopReason = pipelineStopReason;
      finalStopReason = "verification_blocked";
      throw error;
    }
  }
} finally {
  runRecord.finishedAt = new Date().toISOString();
  runRecord.finalStopReason = finalStopReason ?? "max_cycles_exhausted";
  let closeError: unknown;
  let preservedWorktreePath: string | undefined;
  if (sandbox) {
    try {
      const closeResult = await sandbox.close();
      runRecord.closeResult = closeResult;
      preservedWorktreePath = closeResult.preservedWorktreePath;
      if (preservedWorktreePath) {
        runRecord.preservedWorktreePath = preservedWorktreePath;
        runRecord.finalStopReason = "verification_blocked";
      }
    } catch (error) {
      closeError = error;
      runRecord.closeError = error instanceof Error ? error.message : String(error);
      runRecord.finalStopReason = "verification_blocked";
    }
  }
  if (branchCreated) {
    const finalization = decideReviewFinalization({
      branchCreated,
      fixerCommitCount: fixerCommitShas.length,
      preservedWorktreePath,
    });

    if (finalization.deleteBranch) {
      try {
        await execFile("git", ["branch", "-D", branch]);
      } catch (error) {
        runRecord.branchCleanupError = error instanceof Error ? error.message : String(error);
      }
    } else if (finalization.preserveBranch) {
      runRecord.preservedBranch = branch;
      runRecord.preservedCommits = fixerCommitShas;
    }
  }
  await writeJson("run.json", runRecord);
  console.log(`\nRun ledger written to ${runDir}`);
  if (closeError) {
    throw closeError;
  }
}
