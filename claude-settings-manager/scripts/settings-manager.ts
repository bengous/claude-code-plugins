#!/usr/bin/env bun

/**
 * settings-manager: Claude Code settings written as JSONC, synced to the settings.json Claude Code
 * reads. Flag-driven: Claude decides, this script executes.
 *
 *   settings-manager <setup|sync|check|validate|schema-extract|schema-diff> [options]
 *
 * `setup --install-global` and the scripts `setup` generates need it as one file: `bundle` builds
 * that file from this entry point with Bun, and it runs with `bun` alone.
 */

import { Exit, type Output, CONSOLE } from "../lib/output.ts";
import { messageOf } from "../lib/platform/pure.ts";
import { schemaDiff, schemaExtract } from "../lib/schema.ts";
import { check, sync, validate } from "../lib/settings.ts";
import { setup } from "../lib/setup.ts";

const HELP = `Usage: settings-manager <command> [options]

Commands:
  setup           Set up JSONC settings workflow (run 'setup --help' for details)
  sync            Sync JSONC to JSON
  check           Check if files are in sync
  validate        Check JSONC syntax, permissions and hook events
  schema-extract  Extract schema from Claude Code npm package
  schema-diff     Compare schemas between versions

Examples:
  settings-manager setup --source .claude/__settings.jsonc --target .claude/settings.json --hook-system lefthook
  settings-manager sync --source .claude/__settings.jsonc --target .claude/settings.json
  settings-manager check --source .claude/__settings.jsonc --target .claude/settings.json
  settings-manager validate --source .claude/__settings.jsonc
  settings-manager schema-extract --version 2.0.62 --output-dir docs/
  settings-manager schema-diff --base schemastore --compare latest`;

/** This script and the modules it imports, as one file that runs with `bun`. */
async function bundle(): Promise<string> {
  const built = await Bun.build({ entrypoints: [import.meta.path], target: "bun" });
  const [output] = built.outputs;

  if (!built.success || output === undefined) {
    throw new Error(
      `could not bundle ${import.meta.path}: ${built.logs.map((log) => log.message).join("; ")}`,
    );
  }

  return await output.text();
}

type Command = (args: readonly string[], io: Output) => Promise<void> | void;

const COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  [
    "setup",
    async (args, io) => {
      await setup(args, bundle, io);
    },
  ],
  ["sync", sync],
  ["check", check],
  ["validate", validate],
  ["schema-extract", schemaExtract],
  ["schema-diff", schemaDiff],
]);

async function dispatch(command: string, args: readonly string[], io: Output): Promise<void> {
  const run = COMMANDS.get(command);

  if (run !== undefined) {
    await run(args, io);

    return;
  }

  if (["help", "--help", "-h"].includes(command)) {
    io.out(HELP);

    return;
  }

  io.err(`Error: Unknown command: ${command}`);
  io.err("Run 'settings-manager help' for usage");
  throw new Exit(1);
}

/** Runs one command; answers its exit code. */
export async function main(argv: readonly string[], io: Output): Promise<number> {
  const [command = "help", ...args] = argv;

  try {
    await dispatch(command, args, io);

    return 0;
  } catch (cause) {
    if (cause instanceof Exit) return cause.code;
    io.err(`Error: ${messageOf(cause)}`);

    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), CONSOLE);
