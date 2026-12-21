#!/usr/bin/env bun

/**
 * Lint every shell script of the working tree with shellcheck and shfmt, and
 * refuse one longer than `MAX_LINES`: past it a script is logic, which goes in
 * TypeScript with its tests.
 *
 * With no argument it walks the whole repo, untracked files included; with
 * paths it checks only those, after applying the same exclusions.
 */

import { isShellScript } from "./shell-scripts.ts";
import { workingTreeFiles } from "./working-tree-files.ts";

const SHFMT_FLAGS = ["-i", "2", "-ci"] as const;

const EXCLUDED_PREFIXES = ["archive/"] as const;

const MAX_LINES = 150;

/** Over the limit before a gate held it; nothing is added here. */
const LONG_SCRIPTS: ReadonlySet<string> = new Set([
  "plugin-cache-sync/scripts/plugin-cache-sync",
  "repo-bootstrap/skills/submodule-setup/scripts/setup-dev.sh",
  "repo-bootstrap/skills/submodule-setup/scripts/test-scripts.sh",
]);

/** The scripts over the limit, each as `<path>: <lines> lines`. */
async function overlong(paths: readonly string[]): Promise<string[]> {
  const found: string[] = [];

  for (const path of paths) {
    const lines = (await Bun.file(path).text()).trimEnd().split("\n").length;

    if (lines > MAX_LINES && !LONG_SCRIPTS.has(path)) found.push(`${path}: ${lines} lines`);
  }

  return found;
}

function isExcluded(path: string): boolean {
  return EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

async function shellTargets(candidates: string[]): Promise<string[]> {
  const kept: string[] = [];

  for (const path of candidates) {
    if (isExcluded(path)) continue;

    if (await isShellScript(path)) kept.push(path);
  }

  return kept.toSorted();
}

async function run(tool: string, args: string[]): Promise<boolean> {
  const proc = Bun.spawn([tool, ...args], { stdout: "inherit", stderr: "inherit" });

  return (await proc.exited) === 0;
}

const requested = process.argv.slice(2);

const targets = await shellTargets(requested.length > 0 ? requested : await workingTreeFiles());

if (targets.length === 0) {
  process.exit(0);
}

const shellcheckOk = await run("shellcheck", ["--format=gcc", ...targets]);

const shfmtOk = await run("shfmt", [...SHFMT_FLAGS, "-d", ...targets]);

const long = await overlong(targets);

for (const script of long) {
  console.error(`${script}, over ${MAX_LINES}: move its logic to a .ts script with tests`);
}

if (!shellcheckOk || !shfmtOk || long.length > 0) {
  if (!shfmtOk) {
    console.error(`\nRun: shfmt ${SHFMT_FLAGS.join(" ")} -w <file>`);
  }

  process.exit(1);
}
