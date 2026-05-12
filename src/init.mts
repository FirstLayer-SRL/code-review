import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_REVIEW_CONFIG } from "./config.mjs";

const args = process.argv.slice(2);
const flags = new Map<string, string>();

for (let index = 0; index < args.length; index++) {
  const arg = args[index];

  if (!arg.startsWith("--")) {
    continue;
  }

  const equalsIndex = arg.indexOf("=");
  if (equalsIndex > 2) {
    flags.set(arg.slice(0, equalsIndex), arg.slice(equalsIndex + 1));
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

const force = flags.has("--force");
const baseRef = flags.get("--base") ?? "origin/main";
const packageSpec = flags.get("--package-spec") ?? "@ppucc/sandcastle-review";
const cwd = process.cwd();
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(moduleDir, "..");
const templatesDir = path.join(packageRoot, "templates");
const projectSandcastleDir = path.join(cwd, ".sandcastle");

const ensureCopy = async (templateName: string, targetRelativePath: string) => {
  const targetPath = path.join(cwd, targetRelativePath);
  const existed = existsSync(targetPath);

  if (existed && !force) {
    console.log(`skip ${targetRelativePath} (already exists)`);
    return;
  }

  await mkdir(path.dirname(targetPath), { recursive: true });
  await copyFile(path.join(templatesDir, templateName), targetPath);
  console.log(`${existed ? "write" : "create"} ${targetRelativePath}`);
};

const updatePackageJson = async () => {
  const packageJsonPath = path.join(cwd, "package.json");

  if (!existsSync(packageJsonPath)) {
    console.log("skip package.json scripts (package.json not found)");
    return;
  }

  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  packageJson.scripts = {
    ...packageJson.scripts,
    "sandcastle:review": `npx ${packageSpec} run`,
    "sandcastle:cleanup": `npx ${packageSpec} cleanup`,
  };

  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
  console.log("update package.json scripts");
};

await mkdir(projectSandcastleDir, { recursive: true });
await ensureCopy("Dockerfile", ".sandcastle/Dockerfile");
await ensureCopy("pr-review-findings-prompt.md", ".sandcastle/pr-review-findings-prompt.md");
await ensureCopy("pr-review-verify-prompt.md", ".sandcastle/pr-review-verify-prompt.md");
await ensureCopy("pr-review-fix-prompt.md", ".sandcastle/pr-review-fix-prompt.md");
await ensureCopy("pr-review-rereview-prompt.md", ".sandcastle/pr-review-rereview-prompt.md");
await ensureCopy("REVIEW_STANDARDS.md", ".sandcastle/REVIEW_STANDARDS.md");
await ensureCopy("pr-review-brief.md", ".sandcastle/pr-review-brief.md");
await ensureCopy("env.example", ".sandcastle/.env.example");
await ensureCopy("gitignore", ".sandcastle/.gitignore");

const configPath = path.join(cwd, "sandcastle.config.mjs");
if (!existsSync(configPath) || force) {
  const config = {
    baseRef,
    imageName: "sandcastle:review",
    packageManager: DEFAULT_REVIEW_CONFIG.packageManager,
    installCommand: DEFAULT_REVIEW_CONFIG.installCommand,
    createPr: true,
    model: DEFAULT_REVIEW_CONFIG.model,
    fastModel: DEFAULT_REVIEW_CONFIG.fastModel,
    fastServiceTier: DEFAULT_REVIEW_CONFIG.fastServiceTier,
    promptDir: DEFAULT_REVIEW_CONFIG.promptDir,
    dockerfilePath: DEFAULT_REVIEW_CONFIG.dockerfilePath,
    dockerBuildContext: DEFAULT_REVIEW_CONFIG.dockerBuildContext,
    codexCliVersion: DEFAULT_REVIEW_CONFIG.codexCliVersion,
  };

  await writeFile(
    configPath,
    [
      `export default ${JSON.stringify(config, null, 2)};`,
      "",
    ].join("\n"),
  );
  console.log("write sandcastle.config.mjs");
} else {
  console.log("skip sandcastle.config.mjs (already exists)");
}

await updatePackageJson();

console.log("");
console.log("Next steps:");
console.log("  sandcastle-review build-image");
console.log(`  sandcastle-review run --base ${baseRef} --no-pr`);
