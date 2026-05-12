import { describe, expect, test } from "vitest";

import { resolveReviewConfig } from "./config.mjs";
import { buildDoctorChecks } from "./doctor-core.mjs";

describe("buildDoctorChecks", () => {
  test("fails when required review files are missing", () => {
    const checks = buildDoctorChecks({
      config: resolveReviewConfig(),
      existingPaths: new Set([".sandcastle/Dockerfile"]),
      probes: {
        git: true,
        docker: true,
        dockerImage: true,
        gh: true,
        codexAuth: true,
      },
    });

    expect(checks).toContainEqual({
      name: "review files",
      status: "fail",
      message:
        "Missing .sandcastle/pr-review-findings-prompt.md, .sandcastle/pr-review-verify-prompt.md, .sandcastle/pr-review-fix-prompt.md, .sandcastle/pr-review-rereview-prompt.md, .sandcastle/REVIEW_STANDARDS.md, .sandcastle/pr-review-brief.md",
    });
  });

  test("warns about GitHub CLI only when PR creation is enabled", () => {
    const checks = buildDoctorChecks({
      config: resolveReviewConfig({ createPr: false }),
      existingPaths: new Set([
        ".sandcastle/Dockerfile",
        ".sandcastle/pr-review-findings-prompt.md",
        ".sandcastle/pr-review-verify-prompt.md",
        ".sandcastle/pr-review-fix-prompt.md",
        ".sandcastle/pr-review-rereview-prompt.md",
        ".sandcastle/REVIEW_STANDARDS.md",
        ".sandcastle/pr-review-brief.md",
      ]),
      probes: {
        git: true,
        docker: true,
        dockerImage: true,
        gh: false,
        codexAuth: true,
      },
    });

    expect(checks.find((check) => check.name === "github cli")).toMatchObject({
      status: "ok",
    });
  });
});
