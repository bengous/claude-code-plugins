#!/usr/bin/env bun

/**
 * Run the gates of `EXPECTED_COMMANDS` as CI runs them, in parallel, from the
 * repo root, with the kits of the hooks modules the change reaches
 * (`affected.ts`); `--all` runs every kit, `--committed` those HEAD's commits
 * reach, untracked and uncommitted files aside. Silent when all pass; otherwise
 * prints a `Red gates: <names>` line, then each failing gate with its output,
 * and exits 1.
 */

import { join } from "node:path";

import { $ } from "bun";

import { withoutSessionIdentity } from "../lib/session-env.ts";
import { currentScope, kitsOf, type Scope } from "./affected.ts";
import { EXPECTED_COMMANDS, hooksModuleGates } from "./check-lint-config.ts";
import { hooksModulePlugins } from "./hooks-modules.ts";

export interface GateResult {
  gate: string;
  command: string;
  exitCode: number;
  output: string;
}

export function failureReport(results: GateResult[]): string {
  const red = results.filter((result) => result.exitCode !== 0);

  if (red.length === 0) return "";

  return [
    `Red gates: ${red.map((result) => result.gate).join(", ")}`,
    ...red.map((result) => `${result.gate}: ${result.command}\n${result.output}`),
  ].join("\n\n");
}

/** Runs `command` with `env` but for the session's identity, which CI has none of. */
export async function runGate(
  repoRoot: string,
  gate: string,
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<GateResult> {
  const result = await $`sh -c ${command}`
    .cwd(repoRoot)
    .env(withoutSessionIdentity(env))
    .nothrow()
    .quiet();

  const output = `${result.stdout.toString()}${result.stderr.toString()}`.trim();

  return { gate, command, exitCode: result.exitCode, output };
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..", "..");
  const args = process.argv.slice(2);

  if (args.length > 1 || (args.length === 1 && args[0] !== "--all" && args[0] !== "--committed")) {
    console.error("usage: bun ./scripts/gates/run-gates.ts [--all|--committed]");
    process.exit(2);
  }

  for (const plugin of ["pinpoint", "atlas"]) {
    const install = await $`bun install --cwd ${plugin} --frozen-lockfile --ignore-scripts`
      .cwd(repoRoot)
      .nothrow()
      .quiet();

    if (install.exitCode !== 0) {
      console.error(
        `${plugin} dependencies: ${install.stdout.toString()}${install.stderr.toString()}`,
      );
      process.exit(1);
    }
  }

  const scope: Scope =
    args[0] === "--all"
      ? { kind: "all", reason: "--all" }
      : await currentScope(
          repoRoot,
          undefined,
          process.env,
          args[0] === "--committed" ? "commits" : "working-tree",
        );

  const gates = [
    ...EXPECTED_COMMANDS,
    ...hooksModuleGates(kitsOf(scope, await hooksModulePlugins(repoRoot))),
  ];

  const results = await Promise.all(
    gates.map((pair) => runGate(repoRoot, pair.gate, pair.ci, process.env)),
  );

  const report = failureReport(results);

  if (report !== "") {
    console.error(report);
    process.exit(1);
  }
}
