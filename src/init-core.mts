import { existsSync } from "node:fs";
import * as path from "node:path";

import { DEFAULT_REVIEW_CONFIG } from "./config.mjs";

export const PACKAGE_MANAGERS = ["pnpm", "npm", "bun"] as const;

export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

export const isPackageManager = (value: string): value is PackageManager =>
  PACKAGE_MANAGERS.includes(value as PackageManager);

export const detectPackageManager = (cwd: string): PackageManager => {
  if (existsSync(path.join(cwd, "pnpm-lock.yaml"))) {
    return "pnpm";
  }

  if (existsSync(path.join(cwd, "bun.lock")) || existsSync(path.join(cwd, "bun.lockb"))) {
    return "bun";
  }

  if (
    existsSync(path.join(cwd, "package-lock.json")) ||
    existsSync(path.join(cwd, "npm-shrinkwrap.json"))
  ) {
    return "npm";
  }

  return DEFAULT_REVIEW_CONFIG.packageManager as PackageManager;
};

export const getSandboxInstallCommand = (packageManager: PackageManager) => {
  switch (packageManager) {
    case "npm":
      return "npm ci --ignore-scripts";
    case "bun":
      return "bun install --frozen-lockfile --ignore-scripts";
    case "pnpm":
      return DEFAULT_REVIEW_CONFIG.installCommand;
  }
};

export const getGeneratedScripts = () => ({
  "review": "review run",
  "review:build": "review build-image",
  "review:clean": "review cleanup",
});

export const getGeneratedGitignoreEntries = () => [
  ".context/",
  ".sandcastle/.env",
  ".sandcastle/logs/",
  ".sandcastle/patches/",
  ".sandcastle/worktrees/",
];

const normalizesGitignoreEntry = (line: string, entry: string) => {
  const normalizedLine = line.trim().replace(/^\//, "");
  const normalizedEntry = entry.replace(/\/$/, "");

  return (
    normalizedLine === normalizedEntry ||
    normalizedLine === `${normalizedEntry}/` ||
    normalizedLine === `${normalizedEntry}/*`
  );
};

export const mergeGitignoreEntries = (existing: string, entries: readonly string[]) => {
  const lines = existing.split(/\r?\n/);
  const merged = existing.endsWith("\n") || existing.length === 0 ? existing : `${existing}\n`;
  const missing = entries.filter(
    (entry) => !lines.some((line) => normalizesGitignoreEntry(line, entry)),
  );

  return missing.length === 0 ? existing : `${merged}${missing.join("\n")}\n`;
};

export const getInstallCommand = (packageManager: PackageManager) => {
  switch (packageManager) {
    case "npm":
      return "npm install -D @ppucc/review";
    case "bun":
      return "bun add -d @ppucc/review";
    case "pnpm":
      return "pnpm add -D @ppucc/review";
  }
};

export const getInitCommand = (packageManager: PackageManager) => {
  switch (packageManager) {
    case "npm":
      return "npm exec -- review init";
    case "bun":
      return "bunx review init";
    case "pnpm":
      return "pnpm exec review init";
  }
};

export const getBuildCommand = (packageManager: PackageManager) => {
  switch (packageManager) {
    case "npm":
      return "npm run review:build";
    case "bun":
      return "bun run review:build";
    case "pnpm":
      return "pnpm review:build";
  }
};

export const getBuildCommandForPackageManager = (packageManager: string) =>
  isPackageManager(packageManager) ? getBuildCommand(packageManager) : "review build-image";

export const getReviewCommand = (packageManager: PackageManager, baseRef: string) => {
  switch (packageManager) {
    case "npm":
      return `npm run review -- --base ${baseRef}`;
    case "bun":
      return `bun run review --base ${baseRef}`;
    case "pnpm":
      return `pnpm review --base ${baseRef}`;
  }
};
