/** `setup`: the JSONC source, the scripts that sync it, and the hook system that runs them. */

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute } from "node:path";

import { parseOptions } from "./args.ts";
import { withSchemaFirst } from "./json.ts";
import { BLUE, Exit, GRAY, GREEN, type Output, paint, RED, YELLOW } from "./output.ts";
import { writeAtomicSync } from "./platform/fs.ts";
import { runSync } from "./platform/process.ts";
import {
  blockScript,
  chezmoiScript,
  huskyPreCommit,
  lefthookConfig,
  SCHEMA_URL,
  sourceHeader,
  syncScript,
} from "./templates.ts";

export const SETUP_HELP = `Usage: settings-manager setup [options]

Required flags:
  --source PATH       Path to create __settings.jsonc
  --target PATH       Path where settings.json lives/will be generated
  --hook-system TYPE  Hook system: lefthook | husky | chezmoi | none

Optional flags:
  --scripts-path PATH Where to put helper scripts (default: scripts/claude)
  --install-global    Install settings-manager to ~/.local/bin
  --dry-run           Preview changes without applying
  --force             Overwrite existing files

Examples:
  # Regular project with lefthook
  settings-manager setup \\
    --source .claude/__settings.jsonc \\
    --target .claude/settings.json \\
    --hook-system lefthook

  # Chezmoi dotfiles (global settings)
  settings-manager setup \\
    --source dot_claude/__settings.jsonc \\
    --target dot_claude/settings.json \\
    --hook-system chezmoi \\
    --install-global

  # Stow dotfiles
  settings-manager setup \\
    --source claude/__settings.jsonc \\
    --target claude/settings.json \\
    --hook-system lefthook \\
    --scripts-path claude/scripts`;

const HOOK_SYSTEMS = ["lefthook", "husky", "chezmoi", "none"] as const;

type HookSystem = (typeof HOOK_SYSTEMS)[number];

function isHookSystem(value: string): value is HookSystem {
  return HOOK_SYSTEMS.some((system) => system === value);
}

/** The name of the copy of settings-manager that `setup` writes beside the scripts it generates. */
export const MANAGER_COPY = "settings-manager.js";

type Plan = {
  readonly source: string;
  readonly target: string;
  readonly hooks: HookSystem;
  readonly scripts: string;
  readonly dryRun: boolean;
  readonly force: boolean;
  /** settings-manager as one file, which runs with `bun` alone: what `--install-global` installs too. */
  readonly bundle: () => Promise<string>;
};

/**
 * Writes a generated file unless it exists and `--force` is not given; under `--dry-run`, says
 * what it would write. `mode` 0o755 makes it executable.
 */
async function generate(
  plan: Plan,
  path: string,
  content: () => Promise<string> | string,
  io: Output,
): Promise<void> {
  if (existsSync(path) && !plan.force) {
    io.out(paint(YELLOW, `Skipping: ${path} exists`));

    return;
  }

  if (plan.dryRun) {
    io.out(paint(GRAY, `Would create: ${path}`));

    return;
  }

  writeAtomicSync(path, await content(), { mkdir: true });
  chmodSync(path, 0o755);
  io.out(paint(GREEN, `Created: ${path}`));
}

/** Appends `line` to `file` unless a line of it already holds `needle`, then says so. */
function appendOnce(
  file: string,
  needle: (line: string) => boolean,
  line: string,
  io: Output,
): void {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];

  if (lines.some((existing) => needle(existing))) return;
  appendFileSync(file, `${line}\n`);
  io.out(paint(GREEN, `Updated: ${file}`));
}

function createSource(plan: Plan, io: Output): void {
  if (existsSync(plan.source) && !plan.force) {
    io.out(paint(YELLOW, `Skipping: ${plan.source} exists (use --force)`));

    return;
  }

  if (plan.dryRun) {
    io.out(paint(GRAY, `Would create: ${plan.source}`));

    return;
  }

  let existing = "{}";

  if (existsSync(plan.target)) {
    existing = readFileSync(plan.target, "utf8");
    io.out(paint(GREEN, `Converting existing ${plan.target}`));
  }

  const content = sourceHeader(plan.hooks === "chezmoi") + withSchemaFirst(existing, SCHEMA_URL);

  writeAtomicSync(plan.source, content, { mkdir: true });
  io.out(paint(GREEN, `Created: ${plan.source}`));
}

/** Runs an installer the user has, printing its output; its failure ends the setup. */
function runInstaller(argv: readonly [string, ...string[]], io: Output): number {
  const result = runSync(argv);

  if (result.kind === "missing") return 127;
  io.raw(result.stdout);
  io.raw(result.stderr);

  return result.kind === "exited" ? result.code : 1;
}

function setupLefthook(plan: Plan, sync: string, block: string, io: Output): void {
  const file = existsSync("lefthook.yaml") ? "lefthook.yaml" : "lefthook.yml";

  if (plan.dryRun) {
    io.out(paint(GRAY, `Would update: ${file}`));

    return;
  }

  const config = lefthookConfig(plan.source, plan.target, sync, block);

  if (!existsSync(file)) {
    writeAtomicSync(file, config);
    io.out(paint(GREEN, `Created: ${file}`));

    if (Bun.which("lefthook") === null) {
      io.out(paint(YELLOW, "Note: Run 'lefthook install' to activate hooks"));

      return;
    }

    io.out(paint(BLUE, "Installing lefthook hooks..."));
    const code = runInstaller(["lefthook", "install"], io);

    if (code !== 0) throw new Exit(code);

    return;
  }

  if (/block-settings-json|sync-settings/u.test(readFileSync(file, "utf8")) && !plan.force) {
    io.out(paint(YELLOW, `Skipping: hooks already in ${file} (use --force)`));

    return;
  }

  io.out(paint(YELLOW, `Manual step: Add to ${file}:`));
  io.raw(config);
}

function setupHusky(plan: Plan, sync: string, block: string, io: Output): void {
  const file = ".husky/pre-commit";

  if (plan.dryRun) {
    io.out(paint(GRAY, `Would update: ${file}`));

    return;
  }

  mkdirSync(".husky", { recursive: true });
  const preCommit = huskyPreCommit(plan.source, plan.target, sync, block);

  if (!existsSync(file)) {
    writeAtomicSync(file, preCommit);
    chmodSync(file, 0o755);
    io.out(paint(GREEN, `Created: ${file}`));

    if (Bun.which("npx") === null) {
      io.out(paint(YELLOW, "Note: Run 'npx husky install' to activate hooks"));

      return;
    }

    io.out(paint(BLUE, "Installing husky hooks..."));
    // Its errors stay quiet, as `npx husky install 2>/dev/null || npx husky init 2>/dev/null`.
    const install = runSync(["npx", "husky", "install"]);

    if (install.kind !== "missing") io.raw(install.stdout);

    if (install.kind !== "exited" || install.code !== 0) {
      const init = runSync(["npx", "husky", "init"]);

      if (init.kind !== "missing") io.raw(init.stdout);
    }

    return;
  }

  if (/block-settings-json|settings-sync/u.test(readFileSync(file, "utf8")) && !plan.force) {
    io.out(paint(YELLOW, `Skipping: hooks already in ${file} (use --force)`));

    return;
  }

  io.out(paint(YELLOW, "Manual step: Add to .husky/pre-commit:"));
  io.raw(preCommit);
}

/** The scripts of a git hook system, the hook configuration, and `.gitattributes`. */
async function setupGitHooks(plan: Plan, io: Output): Promise<void> {
  const sync = `${plan.scripts}/settings-sync.sh`;
  const manager = `${plan.scripts}/${MANAGER_COPY}`;
  const block = `${dirname(plan.scripts)}/git/block-settings-json.sh`;

  await generate(plan, sync, () => syncScript(plan.source, plan.target, manager), io);
  await generate(plan, manager, plan.bundle, io);
  await generate(plan, block, () => blockScript(plan.source, plan.target), io);

  if (plan.hooks === "lefthook") setupLefthook(plan, sync, block, io);
  else setupHusky(plan, sync, block, io);

  if (plan.dryRun) {
    io.out(paint(GRAY, "Would update: .gitattributes"));

    return;
  }

  appendOnce(
    ".gitattributes",
    (line) =>
      line.includes(plan.target) &&
      line.lastIndexOf("linguist-generated") > line.indexOf(plan.target),
    `${plan.target} linguist-generated=true`,
    io,
  );
}

/** What the script writes, as `.chezmoiignore` names it: by its path in the home, not in the source. */
const CHEZMOI_IGNORED = ".claude/settings.json";

/** chezmoi's `run_onchange_` script, the copy of settings-manager it runs, and `.chezmoiignore`. */
async function setupChezmoi(plan: Plan, io: Output): Promise<void> {
  const include = plan.source.replace(/^\.\//u, "");
  const manager = `${plan.scripts}/${MANAGER_COPY}`;

  // The script runs from chezmoi's own directory: it reaches a relative copy through the source directory.
  const runPath = isAbsolute(manager)
    ? manager
    : `{{ .chezmoi.sourceDir }}/${manager.replace(/^\.\//u, "")}`;

  await generate(
    plan,
    "run_onchange_after_claude-settings.sh.tmpl",
    () => chezmoiScript(include, runPath),
    io,
  );
  await generate(plan, manager, plan.bundle, io);

  if (plan.dryRun) {
    io.out(paint(GRAY, "Would update: .chezmoiignore"));

    return;
  }

  // Without it, a settings.json in the source and the one the script writes undo each other on every apply.
  appendOnce(".chezmoiignore", (line) => line.trim() === CHEZMOI_IGNORED, CHEZMOI_IGNORED, io);
}

/** Installs settings-manager, as one file, to `~/.local/bin/settings-manager`. */
async function installToPath(plan: Plan, io: Output): Promise<void> {
  const dir = `${process.env["HOME"] ?? homedir()}/.local/bin`;
  const path = `${dir}/settings-manager`;

  if (plan.dryRun) {
    io.out(paint(GRAY, `Would install: ${path}`));

    return;
  }

  writeAtomicSync(path, await plan.bundle(), { mkdir: true });
  chmodSync(path, 0o755);
  io.out(paint(GREEN, `Installed: ${path}`));

  if (!`:${process.env["PATH"] ?? ""}:`.includes(`:${dir}:`)) {
    io.out(paint(YELLOW, `Note: Add ${dir} to PATH if not already present`));
  }
}

const NEXT_STEPS: Readonly<Record<HookSystem, (source: string, target: string) => string[]>> = {
  chezmoi: (source) => [
    `  1. Edit ${source}`,
    "  2. Run 'chezmoi apply' to sync",
    "  3. Commit your changes",
  ],
  lefthook: (source) => [
    `  1. Edit ${source}`,
    "  2. Commit - the hook will sync automatically",
    "  3. Run 'settings-manager sync' to sync manually",
  ],
  husky: (source) => NEXT_STEPS.lefthook(source, ""),
  none: (source, target) => [
    `  1. Edit ${source}`,
    `  2. Run 'settings-manager sync --source ${source} --target ${target}' to sync`,
  ],
};

function usageError(message: string, io: Output): never {
  io.err(paint(RED, message));
  io.out(SETUP_HELP);
  throw new Exit(1);
}

export async function setup(
  args: readonly string[],
  bundle: () => Promise<string>,
  io: Output,
): Promise<void> {
  const options = parseOptions(
    args,
    {
      values: ["--source", "--target", "--hook-system", "--scripts-path"],
      flags: ["--install-global", "--dry-run", "--force"],
    },
    true,
  );

  if (options.help) {
    io.out(SETUP_HELP);

    return;
  }

  if (options.unknown !== null) usageError(`Unknown option: ${options.unknown}`, io);
  const source = options.values.get("--source") ?? "";
  const target = options.values.get("--target") ?? "";
  const hooks = options.values.get("--hook-system") ?? "";

  if (source === "") usageError("Error: --source is required", io);

  if (target === "") usageError("Error: --target is required", io);

  if (hooks === "") usageError("Error: --hook-system is required", io);

  if (!isHookSystem(hooks)) {
    io.err(paint(RED, `Error: Invalid hook system: ${hooks}`));
    io.err("Valid options: lefthook, husky, chezmoi, none");
    throw new Exit(1);
  }

  const scriptsPath = options.values.get("--scripts-path") ?? "";
  const installGlobal = options.flags.has("--install-global");

  const plan: Plan = {
    source,
    target,
    hooks,
    scripts:
      scriptsPath === "" ? (hooks === "chezmoi" ? "dot_local/bin" : "scripts/claude") : scriptsPath,
    dryRun: options.flags.has("--dry-run"),
    force: options.flags.has("--force"),
    bundle,
  };

  io.out(paint(BLUE, "Setting up Claude Code JSONC settings..."));
  io.out("");
  io.out("Configuration:");
  io.out(`  Source:      ${source}`);
  io.out(`  Target:      ${target}`);
  io.out(`  Hook system: ${hooks}`);
  io.out(`  Scripts:     ${plan.scripts}`);

  if (installGlobal) io.out("  Install:     ~/.local/bin/settings-manager");
  io.out("");

  createSource(plan, io);

  if (hooks === "chezmoi") await setupChezmoi(plan, io);
  else if (hooks === "none") io.out(paint(GRAY, "Skipping hook setup (--hook-system none)"));
  else await setupGitHooks(plan, io);

  if (installGlobal) await installToPath(plan, io);

  io.out("");
  io.out(paint(GREEN, "Setup complete!"));
  io.out("");
  io.out("Next steps:");

  for (const line of NEXT_STEPS[hooks](source, target)) io.out(line);
}
