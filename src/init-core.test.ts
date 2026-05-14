import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { describe, expect, test } from "vitest";

import {
  detectPackageManager,
  getBuildCommand,
  getGeneratedGitignoreEntries,
  getGeneratedScripts,
  getInitCommand,
  getInstallCommand,
  getReviewCommand,
  getSandboxInstallCommand,
  mergeGitignoreEntries,
} from "./init-core.mjs";

const withTempDir = (files: string[], run: (dir: string) => void) => {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-init-"));

  try {
    for (const file of files) {
      writeFileSync(path.join(dir, file), "");
    }

    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("init command helpers", () => {
  test("detects package managers from lockfiles", () => {
    withTempDir(["pnpm-lock.yaml"], (dir) => {
      expect(detectPackageManager(dir)).toBe("pnpm");
    });

    withTempDir(["bun.lock"], (dir) => {
      expect(detectPackageManager(dir)).toBe("bun");
    });

    withTempDir(["package-lock.json"], (dir) => {
      expect(detectPackageManager(dir)).toBe("npm");
    });
  });

  test("generates clean package scripts", () => {
    expect(getGeneratedScripts()).toEqual({
      review: "sandcastle-review run",
      "review:build": "sandcastle-review build-image",
      "review:clean": "sandcastle-review cleanup",
    });
  });

  test("generates local artifact ignore rules", () => {
    expect(getGeneratedGitignoreEntries()).toEqual([
      ".context/",
      ".sandcastle/.env",
      ".sandcastle/logs/",
      ".sandcastle/patches/",
      ".sandcastle/worktrees/",
    ]);
    expect(mergeGitignoreEntries("dist/\n", getGeneratedGitignoreEntries())).toBe(
      [
        "dist/",
        ".context/",
        ".sandcastle/.env",
        ".sandcastle/logs/",
        ".sandcastle/patches/",
        ".sandcastle/worktrees/",
        "",
      ].join("\n"),
    );
    expect(mergeGitignoreEntries(".context/*\n", getGeneratedGitignoreEntries())).toBe(
      [
        ".context/*",
        ".sandcastle/.env",
        ".sandcastle/logs/",
        ".sandcastle/patches/",
        ".sandcastle/worktrees/",
        "",
      ].join("\n"),
    );
  });

  test("generates package-manager-specific user commands", () => {
    expect(getInstallCommand("pnpm")).toBe("pnpm add -D @ppucc/sandcastle-review");
    expect(getInitCommand("pnpm")).toBe("pnpm exec sandcastle-review init");
    expect(getBuildCommand("pnpm")).toBe("pnpm review:build");
    expect(getReviewCommand("pnpm", "origin/main")).toBe("pnpm review --base origin/main");

    expect(getInstallCommand("npm")).toBe("npm install -D @ppucc/sandcastle-review");
    expect(getInitCommand("npm")).toBe("npm exec -- sandcastle-review init");
    expect(getBuildCommand("npm")).toBe("npm run review:build");
    expect(getReviewCommand("npm", "origin/main")).toBe(
      "npm run review -- --base origin/main",
    );
  });

  test("generates sandbox install commands", () => {
    expect(getSandboxInstallCommand("pnpm")).toContain("pnpm install --frozen-lockfile");
    expect(getSandboxInstallCommand("npm")).toBe("npm ci --ignore-scripts");
    expect(getSandboxInstallCommand("bun")).toBe("bun install --frozen-lockfile --ignore-scripts");
  });
});
