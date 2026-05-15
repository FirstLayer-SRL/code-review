import * as path from "node:path";

import { buildReviewPromptPath, type ReviewConfig } from "./config.mjs";

export type DoctorStatus = "ok" | "warn" | "fail";

export type DoctorCheck = {
  name: string;
  status: DoctorStatus;
  message: string;
};

export type DoctorProbes = {
  git: boolean;
  docker: boolean;
  dockerImage: boolean;
  codexAuth: boolean;
  claudeAuth: boolean;
};

const REQUIRED_PROMPT_FILES = [
  "pr-review-findings-prompt.md",
  "pr-review-verify-prompt.md",
  "pr-review-fix-prompt.md",
  "pr-review-rereview-prompt.md",
  "pr-review-pr-description-prompt.md",
] as const;

const stripLeadingDotSlash = (value: string) => value.replace(/^\.\//, "");

export const getRequiredReviewFiles = (config: Pick<ReviewConfig, "promptDir" | "dockerfilePath">) =>
  [
    config.dockerfilePath,
    ...REQUIRED_PROMPT_FILES.map((fileName) => buildReviewPromptPath(config, fileName)),
    path.join(config.promptDir, "REVIEW_STANDARDS.md"),
    path.join(config.promptDir, "pr-review-brief.md"),
  ].map(stripLeadingDotSlash);

export const buildDoctorChecks = ({
  config,
  existingPaths,
  probes,
}: {
  config: ReviewConfig;
  existingPaths: ReadonlySet<string>;
  probes: DoctorProbes;
}): DoctorCheck[] => {
  const missingReviewFiles = getRequiredReviewFiles(config).filter(
    (filePath) => !existingPaths.has(filePath),
  );

  return [
    {
      name: "git",
      status: probes.git ? "ok" : "fail",
      message: probes.git ? "Git is available." : "Git is required to create review branches.",
    },
    {
      name: "docker",
      status: probes.docker ? "ok" : "fail",
      message: probes.docker ? "Docker is available." : "Docker is required for review sandboxes.",
    },
    {
      name: "docker image",
      status: probes.dockerImage ? "ok" : "warn",
      message: probes.dockerImage
        ? `Docker image ${config.imageName} exists.`
        : `Docker image ${config.imageName} was not found. Run review build-image.`,
    },
    {
      name: "runner auth",
      status:
        config.runner === "claude-code"
          ? probes.claudeAuth
            ? "ok"
            : "fail"
          : probes.codexAuth
            ? "ok"
            : "fail",
      message:
        config.runner === "claude-code"
          ? probes.claudeAuth
            ? "Claude Code auth directory is available."
            : "Claude Code auth directory was not found at ~/.claude."
          : probes.codexAuth
            ? "Codex auth file is available."
            : "Codex auth file was not found in CODEX_HOME or ~/.codex.",
    },
    {
      name: "review files",
      status: missingReviewFiles.length === 0 ? "ok" : "fail",
      message:
        missingReviewFiles.length === 0
          ? "All required review prompt files are present."
          : `Missing ${missingReviewFiles.join(", ")}`,
    },
  ];
};
