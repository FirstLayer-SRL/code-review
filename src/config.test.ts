import { describe, expect, test } from "vitest";

import {
  DEFAULT_REVIEW_CONFIG,
  buildDockerBuildArgs,
  resolveReviewConfig,
} from "./config.mjs";

describe("resolveReviewConfig", () => {
  test("keeps prototype-compatible defaults when no config is provided", () => {
    expect(resolveReviewConfig()).toMatchObject({
      baseRef: "origin/staging",
      imageName: "sandcastle:kathmandu",
      installCommand:
        "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
      createPr: true,
      model: "gpt-5.5",
      fastModel: "gpt-5.5",
      fastServiceTier: "fast",
      promptDir: ".sandcastle",
      dockerfilePath: ".sandcastle/Dockerfile",
      codexCliVersion: "0.130.0",
    });
  });

  test("merges project config without losing unspecified defaults", () => {
    const config = resolveReviewConfig({
      baseRef: "origin/main",
      imageName: "sandcastle:review",
      createPr: false,
      model: "gpt-5.4",
      promptDir: "review/prompts",
    });

    expect(config).toMatchObject({
      baseRef: "origin/main",
      imageName: "sandcastle:review",
      createPr: false,
      model: "gpt-5.4",
      promptDir: "review/prompts",
      fastModel: DEFAULT_REVIEW_CONFIG.fastModel,
      installCommand: DEFAULT_REVIEW_CONFIG.installCommand,
    });
  });

  test("rejects invalid scalar config values", () => {
    expect(() => resolveReviewConfig({ createPr: "yes" })).toThrow(
      "sandcastle config createPr must be a boolean.",
    );
    expect(() => resolveReviewConfig({ baseRef: "" })).toThrow(
      "sandcastle config baseRef must be a non-empty string.",
    );
  });
});

describe("buildDockerBuildArgs", () => {
  test("builds docker args from image, dockerfile, context and Codex CLI pin", () => {
    const args = buildDockerBuildArgs(
      resolveReviewConfig({
        imageName: "sandcastle:review",
        dockerfilePath: ".sandcastle/Dockerfile",
        dockerBuildContext: ".sandcastle",
        codexCliVersion: "0.131.0",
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
      "-f",
      ".sandcastle/Dockerfile",
      ".sandcastle",
    ]);
  });
});
