import { describe, expect, test } from "vitest";

import {
  DEFAULT_REVIEW_CONFIG,
  PACKAGE_TEMPLATES_DIR,
  buildDockerBuildArgs,
  buildReviewPromptPath,
  resolveReviewConfig,
} from "./config.mjs";

describe("resolveReviewConfig", () => {
  test("keeps prototype-compatible defaults when no config is provided", () => {
    expect(resolveReviewConfig()).toMatchObject({
      baseRef: "origin/main",
      runner: "codex",
      imageName: "sandcastle:review",
      installCommand:
        "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
      model: "gpt-5.5",
      fastModel: "gpt-5.5",
      claudeModel: "claude-opus-4-6",
      fastServiceTier: "fast",
      promptDir: PACKAGE_TEMPLATES_DIR,
      dockerfilePath: `${PACKAGE_TEMPLATES_DIR}/Dockerfile`,
      codexCliVersion: "0.130.0",
      claudeCodeVersion: "latest",
      pnpmStoreHostPath: ".context/sandcastle/pnpm-store-linux",
    });
  });

  test("merges project config without losing unspecified defaults", () => {
    const config = resolveReviewConfig({
      baseRef: "origin/main",
      imageName: "sandcastle:review",
      runner: "claude-code",
      model: "gpt-5.4",
      promptDir: "review/prompts",
    });

    expect(config).toMatchObject({
      baseRef: "origin/main",
      imageName: "sandcastle:review",
      runner: "claude-code",
      model: "gpt-5.4",
      promptDir: "review/prompts",
      fastModel: DEFAULT_REVIEW_CONFIG.fastModel,
      installCommand: DEFAULT_REVIEW_CONFIG.installCommand,
    });
  });

  test("rejects invalid scalar config values", () => {
    expect(() => resolveReviewConfig({ fastModel: "" })).toThrow(
      "sandcastle config fastModel must be a non-empty string.",
    );
    expect(() => resolveReviewConfig({ baseRef: "" })).toThrow(
      "sandcastle config baseRef must be a non-empty string.",
    );
    expect(() => resolveReviewConfig({ runner: "cursor" })).toThrow(
      "sandcastle config runner must be one of codex, claude-code.",
    );
  });
});

describe("buildReviewPromptPath", () => {
  test("returns package-template absolute prompt paths unchanged", () => {
    expect(buildReviewPromptPath(DEFAULT_REVIEW_CONFIG, "pr-review-brief.md")).toBe(
      `${PACKAGE_TEMPLATES_DIR}/pr-review-brief.md`,
    );
  });

  test("keeps relative override prompt paths compatible with Sandcastle", () => {
    expect(buildReviewPromptPath({ promptDir: "review/prompts" }, "prompt.md")).toBe(
      "./review/prompts/prompt.md",
    );
  });
});

describe("buildDockerBuildArgs", () => {
  test("builds docker args from image, dockerfile, context and Codex CLI pin", () => {
    const args = buildDockerBuildArgs(
      resolveReviewConfig({
        imageName: "sandcastle:review",
        codexCliVersion: "0.131.0",
        claudeCodeVersion: "2.1.0",
      }),
      { uid: 501, gid: 20 },
    );

    expect(args).toEqual([
      "build",
      "-t",
      "sandcastle:review",
      "--build-arg",
      "AGENT_UID=501",
      "--build-arg",
      "AGENT_GID=20",
      "--build-arg",
      "CODEX_CLI_VERSION=0.131.0",
      "--build-arg",
      "CLAUDE_CODE_VERSION=2.1.0",
      "-f",
      `${PACKAGE_TEMPLATES_DIR}/Dockerfile`,
      PACKAGE_TEMPLATES_DIR,
    ]);
  });
});
