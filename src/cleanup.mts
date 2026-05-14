import { execFile as execFileWithCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

import {
  isBranchCheckedOutInWorktrees,
  isPathInsideDirectory,
  isSandcastleReviewBranch,
  isSandcastleWorktreePathForWorkspace,
  parseGitWorktrees,
  type GitWorktreeEntry,
} from "./core.mjs";

const execFile = promisify(execFileWithCallback);

type DockerContainerInspect = {
  Id?: string;
  Name?: string;
  Mounts?: {
    Source?: string;
  }[];
};

const args = new Set(process.argv.slice(2));
const wantsHelp = args.has("--help") || args.has("-h");
const dryRun = args.has("--dry-run");
const allLocal = args.has("--all-local");
const pruneLedgers = args.has("--prune-ledgers");

if (wantsHelp) {
  console.log(
    [
      "Usage:",
      "  sandcastle-review cleanup [--dry-run] [--all-local] [--prune-ledgers]",
      "",
      "Defaults to the current workspace only:",
      "  - removes Sandcastle Docker containers that bind-mount this workspace",
      "  - removes .sandcastle/worktrees/* in this workspace",
      "  - prunes stale Git worktree metadata",
      "  - deletes matching Sandcastle branches only when no worktree still uses them",
      "",
      "Options:",
      "  --dry-run        Print planned actions without deleting anything",
      "  --all-local      Include all local Sandcastle containers/worktrees/branches",
      "  --prune-ledgers  Remove this workspace's .context/review-runs entries",
    ].join("\n"),
  );
  process.exit(0);
}

const stringifyError = (error: unknown) => (error instanceof Error ? error.message : String(error));

const execTrimmed = async (command: string, commandArgs: string[]) => {
  const { stdout } = await execFile(command, commandArgs);

  return stdout.trim();
};

const execOptionalTrimmed = async (command: string, commandArgs: string[]) => {
  try {
    return await execTrimmed(command, commandArgs);
  } catch {
    return "";
  }
};

const getRepoRoot = async () => execTrimmed("git", ["rev-parse", "--show-toplevel"]);

const getGitWorktrees = async () =>
  parseGitWorktrees(await execTrimmed("git", ["worktree", "list", "--porcelain"]));

const getSandcastleBranches = async () =>
  (await execTrimmed("git", ["branch", "--list", "sandcastle/pr-review*", "--format=%(refname:short)"]))
    .split(/\r?\n/)
    .map((branch) => branch.trim())
    .filter((branch) => branch && isSandcastleReviewBranch(branch));

const getLedgerRunIds = async (workspaceRoot: string) => {
  const reviewRunsDir = path.join(workspaceRoot, ".context", "review-runs");

  if (!existsSync(reviewRunsDir)) {
    return new Set<string>();
  }

  const runIds = new Set<string>();

  for (const entry of await readdir(reviewRunsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }

    const runId = entry.name;
    runIds.add(runId);

    try {
      const runJson = JSON.parse(
        await readFile(path.join(reviewRunsDir, runId, "run.json"), "utf8"),
      ) as { runId?: string };

      if (typeof runJson.runId === "string" && runJson.runId) {
        runIds.add(runJson.runId);
      }
    } catch {
      // A partially written ledger should not block cleanup.
    }
  }

  return runIds;
};

const branchMatchesRunId = (branch: string, runIds: ReadonlySet<string>) =>
  [...runIds].some(
    (runId) =>
      branch === `sandcastle/pr-review/${runId}` ||
      branch.startsWith(`sandcastle/pr-review-sidecar/${runId}/`),
  );

const getWorkspaceBranchCandidates = async ({
  workspaceRoot,
  worktrees,
  branches,
}: {
  workspaceRoot: string;
  worktrees: readonly GitWorktreeEntry[];
  branches: readonly string[];
}) => {
  if (allLocal) {
    return new Set(branches);
  }

  const runIds = await getLedgerRunIds(workspaceRoot);
  const candidates = new Set<string>();

  for (const worktree of worktrees) {
    if (
      worktree.branch &&
      isSandcastleReviewBranch(worktree.branch) &&
      isSandcastleWorktreePathForWorkspace(worktree.path, workspaceRoot)
    ) {
      candidates.add(worktree.branch);
    }
  }

  for (const branch of branches) {
    if (branchMatchesRunId(branch, runIds)) {
      candidates.add(branch);
    }
  }

  return candidates;
};

const getSandcastleContainerIds = async () =>
  (await execOptionalTrimmed("docker", ["ps", "-aq", "--filter", "name=sandcastle-"]))
    .split(/\r?\n/)
    .map((containerId) => containerId.trim())
    .filter(Boolean);

const inspectContainer = async (containerId: string) => {
  const stdout = await execTrimmed("docker", ["inspect", containerId]);
  const parsed = JSON.parse(stdout) as DockerContainerInspect[];

  return parsed[0];
};

const containerBelongsToWorkspace = (container: DockerContainerInspect, workspaceRoot: string) => {
  if (allLocal) {
    return true;
  }

  return (container.Mounts ?? []).some((mount) => {
    const source = mount.Source;

    return source ? isPathInsideDirectory(source, workspaceRoot) : false;
  });
};

const removeContainers = async (workspaceRoot: string) => {
  const removed: string[] = [];
  const skipped: string[] = [];

  for (const containerId of await getSandcastleContainerIds()) {
    let container: DockerContainerInspect;

    try {
      container = await inspectContainer(containerId);
    } catch (error) {
      skipped.push(`${containerId} (inspect failed: ${stringifyError(error)})`);
      continue;
    }

    const name = (container.Name ?? containerId).replace(/^\//, "");

    if (!containerBelongsToWorkspace(container, workspaceRoot)) {
      skipped.push(`${name} (other workspace)`);
      continue;
    }

    if (!dryRun) {
      await execFile("docker", ["rm", "-f", containerId]);
    }

    removed.push(name);
  }

  return { removed, skipped };
};

const removeWorkspaceWorktreeDirectories = async (workspaceRoot: string) => {
  const worktreesRoot = path.join(workspaceRoot, ".sandcastle", "worktrees");
  const removed: string[] = [];

  if (!existsSync(worktreesRoot)) {
    return removed;
  }

  for (const entry of await readdir(worktreesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }

    const worktreePath = path.join(worktreesRoot, entry.name);
    removed.push(worktreePath);

    if (!dryRun) {
      await rm(worktreePath, { recursive: true, force: true });
    }
  }

  return removed;
};

const removeAllLocalSandcastleWorktreeDirectories = async (worktrees: readonly GitWorktreeEntry[]) => {
  const removed: string[] = [];
  const seen = new Set<string>();

  for (const worktree of worktrees) {
    if (!worktree.path.includes("/.sandcastle/worktrees/") || seen.has(worktree.path)) {
      continue;
    }

    seen.add(worktree.path);
    removed.push(worktree.path);

    if (!dryRun) {
      await rm(worktree.path, { recursive: true, force: true });
    }
  }

  return removed;
};

const deleteBranches = async (branches: ReadonlySet<string>) => {
  const deleted: string[] = [];
  const skipped: string[] = [];
  const freshWorktrees = dryRun ? [] : await getGitWorktrees();

  for (const branch of [...branches].sort()) {
    const worktrees = dryRun ? await getGitWorktrees() : freshWorktrees;

    if (isBranchCheckedOutInWorktrees(worktrees, branch)) {
      skipped.push(`${branch} (still checked out in a worktree)`);
      continue;
    }

    if (!dryRun) {
      try {
        await execFile("git", ["branch", "-D", branch]);
      } catch (error) {
        skipped.push(`${branch} (${stringifyError(error)})`);
        continue;
      }
    }

    deleted.push(branch);
  }

  return { deleted, skipped };
};

const removeLedgers = async (workspaceRoot: string) => {
  const reviewRunsDir = path.join(workspaceRoot, ".context", "review-runs");

  if (!existsSync(reviewRunsDir)) {
    return false;
  }

  if (!dryRun) {
    await rm(reviewRunsDir, { recursive: true, force: true });
  }

  return true;
};

const main = async () => {
  const workspaceRoot = await getRepoRoot();
  const initialWorktrees = await getGitWorktrees();
  const branches = await getSandcastleBranches();
  const branchCandidates = await getWorkspaceBranchCandidates({
    workspaceRoot,
    worktrees: initialWorktrees,
    branches,
  });

  const containers = await removeContainers(workspaceRoot);
  const removedWorktreeDirectories = allLocal
    ? await removeAllLocalSandcastleWorktreeDirectories(initialWorktrees)
    : await removeWorkspaceWorktreeDirectories(workspaceRoot);

  if (!dryRun) {
    await execFile("git", ["worktree", "prune"]);
  }

  const branchCleanup = await deleteBranches(branchCandidates);
  const ledgersRemoved = pruneLedgers ? await removeLedgers(workspaceRoot) : false;

  const prefix = dryRun ? "Would remove" : "Removed";
  console.log(`${prefix} ${containers.removed.length} Sandcastle container(s).`);
  console.log(`${prefix} ${removedWorktreeDirectories.length} Sandcastle worktree directories.`);
  console.log(`${dryRun ? "Would delete" : "Deleted"} ${branchCleanup.deleted.length} Sandcastle branch(es).`);

  if (containers.skipped.length > 0) {
    console.log(`Skipped ${containers.skipped.length} container(s):`);
    for (const skipped of containers.skipped) {
      console.log(`- ${skipped}`);
    }
  }

  if (branchCleanup.skipped.length > 0) {
    console.log(`Skipped ${branchCleanup.skipped.length} branch(es):`);
    for (const skipped of branchCleanup.skipped) {
      console.log(`- ${skipped}`);
    }
  }

  if (pruneLedgers) {
    console.log(`${dryRun ? "Would remove" : "Removed"} review ledgers: ${ledgersRemoved ? "yes" : "none found"}.`);
  }
};

main().catch((error) => {
  console.error(stringifyError(error));
  process.exit(1);
});
