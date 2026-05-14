import { describe, expect, test } from "vitest";

import { DEFAULT_REVIEW_CONFIG, resolveReviewConfig } from "./config.mjs";
import { buildDoctorChecks, getRequiredReviewFiles } from "./doctor-core.mjs";

describe("buildDoctorChecks", () => {
  test("fails when required review files are missing", () => {
    const config = resolveReviewConfig({
      promptDir: "review/prompts",
      dockerfilePath: "review/Dockerfile",
    });
    const checks = buildDoctorChecks({
      config,
      existingPaths: new Set(["review/Dockerfile"]),
      probes: {
        git: true,
        docker: true,
        dockerImage: true,
        codexAuth: true,
      },
    });

    expect(checks).toContainEqual({
      name: "review files",
      status: "fail",
      message:
        "Missing review/prompts/pr-review-findings-prompt.md, review/prompts/pr-review-verify-prompt.md, review/prompts/pr-review-fix-prompt.md, review/prompts/pr-review-rereview-prompt.md, review/prompts/REVIEW_STANDARDS.md, review/prompts/pr-review-brief.md",
    });
  });

  test("accepts package-owned default review files", () => {
    const checks = buildDoctorChecks({
      config: DEFAULT_REVIEW_CONFIG,
      existingPaths: new Set(getRequiredReviewFiles(DEFAULT_REVIEW_CONFIG)),
      probes: {
        git: true,
        docker: true,
        dockerImage: true,
        codexAuth: true,
      },
    });

    expect(checks.find((check) => check.name === "review files")).toMatchObject({
      status: "ok",
    });
  });

  test("keeps doctor checks focused on local review requirements", () => {
    const config = resolveReviewConfig();
    const checks = buildDoctorChecks({
      config,
      existingPaths: new Set(getRequiredReviewFiles(config)),
      probes: {
        git: true,
        docker: true,
        dockerImage: true,
        codexAuth: true,
      },
    });

    expect(checks.map((check) => check.name)).toEqual([
      "git",
      "docker",
      "docker image",
      "codex auth",
      "review files",
    ]);
  });
});
