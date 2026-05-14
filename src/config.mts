import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type ReviewConfig = {
  baseRef: string;
  runner: ReviewRunner;
  imageName: string;
  packageManager: string;
  installCommand: string;
  model: string;
  fastModel: string;
  claudeModel: string;
  fastServiceTier: string;
  promptDir: string;
  dockerfilePath: string;
  dockerBuildContext: string;
  codexCliVersion: string;
  claudeCodeVersion: string;
  pnpmStoreHostPath: string;
  pnpmStorePath: string;
  maxCycles: number;
  reviewProfiles: string[];
  rereviewProfiles: string[];
};

export type RawReviewConfig = Partial<ReviewConfig>;
export type ReviewRunner = "codex" | "claude-code";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(moduleDir, "..");
export const PACKAGE_TEMPLATES_DIR = path.join(packageRoot, "templates");

export const DEFAULT_REVIEW_CONFIG: ReviewConfig = {
  baseRef: "origin/main",
  runner: "codex",
  imageName: "sandcastle:review",
  packageManager: "pnpm",
  installCommand:
    "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
  model: "gpt-5.5",
  fastModel: "gpt-5.5",
  claudeModel: "claude-opus-4-6",
  fastServiceTier: "fast",
  promptDir: PACKAGE_TEMPLATES_DIR,
  dockerfilePath: path.join(PACKAGE_TEMPLATES_DIR, "Dockerfile"),
  dockerBuildContext: PACKAGE_TEMPLATES_DIR,
  codexCliVersion: "0.130.0",
  claudeCodeVersion: "latest",
  pnpmStoreHostPath: ".context/sandcastle/pnpm-store-linux",
  pnpmStorePath: "/.pnpm-store",
  maxCycles: 12,
  reviewProfiles: ["security", "correctness", "tests", "architecture"],
  rereviewProfiles: ["resolution", "regression", "edge-cases"],
};

const CONFIG_FILE_NAMES = [
  "sandcastle.config.mjs",
  "sandcastle.config.js",
  "sandcastle.config.cjs",
  "sandcastle.config.json",
  "sandcastle.config.ts",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requireString = (
  config: Record<string, unknown>,
  key: keyof ReviewConfig,
  defaults: ReviewConfig,
) => {
  const value = config[key];

  if (value === undefined) {
    return defaults[key] as string;
  }

  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`sandcastle config ${key} must be a non-empty string.`);
  }

  return value;
};

const requirePositiveInteger = (
  config: Record<string, unknown>,
  key: keyof ReviewConfig,
  defaults: ReviewConfig,
) => {
  const value = config[key];

  if (value === undefined) {
    return defaults[key] as number;
  }

  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`sandcastle config ${key} must be a positive integer.`);
  }

  return value;
};

const requireStringArray = (
  config: Record<string, unknown>,
  key: keyof ReviewConfig,
  defaults: ReviewConfig,
) => {
  const value = config[key];

  if (value === undefined) {
    return [...(defaults[key] as string[])];
  }

  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((entry) => typeof entry === "string" && entry.length > 0)
  ) {
    throw new Error(`sandcastle config ${key} must be a non-empty string array.`);
  }

  return [...value];
};

export const isReviewRunner = (value: string): value is ReviewRunner =>
  value === "codex" || value === "claude-code";

const requireReviewRunner = (
  config: Record<string, unknown>,
  key: keyof ReviewConfig,
  defaults: ReviewConfig,
) => {
  const value = config[key];

  if (value === undefined) {
    return defaults[key] as ReviewRunner;
  }

  if (typeof value !== "string" || !isReviewRunner(value)) {
    throw new Error(`sandcastle config ${key} must be one of codex, claude-code.`);
  }

  return value;
};

export const resolveReviewConfig = (rawConfig: unknown = {}): ReviewConfig => {
  if (!isRecord(rawConfig)) {
    throw new Error("sandcastle config must export an object.");
  }

  return {
    baseRef: requireString(rawConfig, "baseRef", DEFAULT_REVIEW_CONFIG),
    runner: requireReviewRunner(rawConfig, "runner", DEFAULT_REVIEW_CONFIG),
    imageName: requireString(rawConfig, "imageName", DEFAULT_REVIEW_CONFIG),
    packageManager: requireString(rawConfig, "packageManager", DEFAULT_REVIEW_CONFIG),
    installCommand: requireString(rawConfig, "installCommand", DEFAULT_REVIEW_CONFIG),
    model: requireString(rawConfig, "model", DEFAULT_REVIEW_CONFIG),
    fastModel: requireString(rawConfig, "fastModel", DEFAULT_REVIEW_CONFIG),
    claudeModel: requireString(rawConfig, "claudeModel", DEFAULT_REVIEW_CONFIG),
    fastServiceTier: requireString(rawConfig, "fastServiceTier", DEFAULT_REVIEW_CONFIG),
    promptDir: requireString(rawConfig, "promptDir", DEFAULT_REVIEW_CONFIG),
    dockerfilePath: requireString(rawConfig, "dockerfilePath", DEFAULT_REVIEW_CONFIG),
    dockerBuildContext: requireString(rawConfig, "dockerBuildContext", DEFAULT_REVIEW_CONFIG),
    codexCliVersion: requireString(rawConfig, "codexCliVersion", DEFAULT_REVIEW_CONFIG),
    claudeCodeVersion: requireString(rawConfig, "claudeCodeVersion", DEFAULT_REVIEW_CONFIG),
    pnpmStoreHostPath: requireString(rawConfig, "pnpmStoreHostPath", DEFAULT_REVIEW_CONFIG),
    pnpmStorePath: requireString(rawConfig, "pnpmStorePath", DEFAULT_REVIEW_CONFIG),
    maxCycles: requirePositiveInteger(rawConfig, "maxCycles", DEFAULT_REVIEW_CONFIG),
    reviewProfiles: requireStringArray(rawConfig, "reviewProfiles", DEFAULT_REVIEW_CONFIG),
    rereviewProfiles: requireStringArray(rawConfig, "rereviewProfiles", DEFAULT_REVIEW_CONFIG),
  };
};

const resolveConfigPath = (cwd: string, explicitConfigPath?: string) => {
  if (explicitConfigPath) {
    const configPath = path.resolve(cwd, explicitConfigPath);
    if (!existsSync(configPath)) {
      throw new Error(`sandcastle config file not found: ${explicitConfigPath}`);
    }

    return configPath;
  }

  return CONFIG_FILE_NAMES.map((fileName) => path.join(cwd, fileName)).find((candidate) =>
    existsSync(candidate),
  );
};

export const loadReviewConfig = async ({
  cwd = process.cwd(),
  configPath,
}: {
  cwd?: string;
  configPath?: string;
} = {}): Promise<{ config: ReviewConfig; configPath?: string }> => {
  const resolvedConfigPath = resolveConfigPath(cwd, configPath);

  if (!resolvedConfigPath) {
    return { config: resolveReviewConfig() };
  }

  if (resolvedConfigPath.endsWith(".json")) {
    return {
      config: resolveReviewConfig(JSON.parse(await readFile(resolvedConfigPath, "utf8"))),
      configPath: resolvedConfigPath,
    };
  }

  const imported = (await import(
    `${pathToFileURL(resolvedConfigPath).href}?mtime=${Date.now()}`
  )) as {
    default?: unknown;
    config?: unknown;
  };

  return {
    config: resolveReviewConfig(imported.default ?? imported.config ?? imported),
    configPath: resolvedConfigPath,
  };
};

export const buildReviewPromptPath = (
  config: Pick<ReviewConfig, "promptDir">,
  promptName: string,
) => {
  const promptPath = path.join(config.promptDir, promptName);
  return path.isAbsolute(promptPath) ? promptPath : `./${promptPath}`;
};

export const buildDockerBuildArgs = (
  config: Pick<
    ReviewConfig,
    "imageName" | "dockerfilePath" | "dockerBuildContext" | "codexCliVersion" | "claudeCodeVersion"
  >,
  identity: { uid?: number; gid?: number } = {
    uid: process.getuid?.(),
    gid: process.getgid?.(),
  },
) => {
  const args = ["build", "-t", config.imageName];

  if (identity.uid !== undefined) {
    args.push("--build-arg", `AGENT_UID=${identity.uid}`);
  }

  if (identity.gid !== undefined) {
    args.push("--build-arg", `AGENT_GID=${identity.gid}`);
  }

  args.push("--build-arg", `CODEX_CLI_VERSION=${config.codexCliVersion}`);
  args.push("--build-arg", `CLAUDE_CODE_VERSION=${config.claudeCodeVersion}`);
  args.push("-f", config.dockerfilePath, config.dockerBuildContext);

  return args;
};
