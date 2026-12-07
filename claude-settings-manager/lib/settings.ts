/** `sync`, `check` and `validate`: the JSONC source against the settings.json Claude Code reads. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parseOptions } from "./args.ts";
import { parseJsonc, structureErrors, toJson } from "./json.ts";
import { BLUE, Exit, GREEN, type Output, paint, RED, YELLOW } from "./output.ts";
import { writeAtomicSync } from "./platform/fs.ts";
import { runSync } from "./platform/process.ts";

const PATHS = { values: ["--source", "--target"], flags: [] };

/** Text as `$(cat …)` reads it in a shell: its trailing newlines dropped. */
function trimmed(text: string): string {
  return text.replace(/\n+$/u, "");
}

export function sync(args: readonly string[], io: Output): void {
  const options = parseOptions(args, PATHS, false);
  const source = options.values.get("--source") ?? "";
  const target = options.values.get("--target") ?? "";

  for (const [flag, value] of [
    ["--source", source],
    ["--target", target],
  ]) {
    if (value === "") {
      io.err(paint(RED, `Error: ${flag} is required`));
      io.err("Usage: settings-manager sync --source PATH --target PATH");
      throw new Exit(1);
    }
  }

  if (!existsSync(source)) {
    io.err(paint(RED, `Error: ${source} not found`));
    throw new Exit(1);
  }

  io.out(paint(BLUE, "Syncing settings..."));
  mkdirSync(dirname(target), { recursive: true });
  const parsed = parseJsonc(readFileSync(source, "utf8"));

  if (!parsed.ok) {
    io.err(parsed.error);
    io.err(paint(RED, "Error: Failed to parse JSONC"));
    throw new Exit(1);
  }

  writeAtomicSync(target, toJson(parsed.value));
  io.out(paint(GREEN, `Synced: ${source} -> ${target}`));
}

/** The lines `diff` prints between two texts, each given one trailing newline. */
function diffOf(expected: string, actual: string): string {
  const dir = mkdtempSync(join(tmpdir(), "settings-manager-"));

  try {
    writeAtomicSync(join(dir, "expected"), `${expected}\n`);
    writeAtomicSync(join(dir, "actual"), `${actual}\n`);
    const result = runSync(["diff", join(dir, "expected"), join(dir, "actual")]);

    return result.kind === "missing" ? "diff: command not found\n" : result.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function check(args: readonly string[], io: Output): void {
  const options = parseOptions(args, PATHS, false);
  const source = options.values.get("--source") ?? "";
  const target = options.values.get("--target") ?? "";

  if (source === "" || target === "") {
    io.err(paint(RED, "Error: --source and --target are required"));
    throw new Exit(1);
  }

  for (const file of [source, target]) {
    if (!existsSync(file)) {
      io.err(paint(YELLOW, `Warning: ${file} not found`));
      throw new Exit(2);
    }
  }

  const parsed = parseJsonc(readFileSync(source, "utf8"));

  if (!parsed.ok) {
    io.err(parsed.error);
    io.err(paint(RED, "Error: Failed to parse JSONC"));
    throw new Exit(1);
  }

  const expected = trimmed(toJson(parsed.value));
  const actual = trimmed(readFileSync(target, "utf8"));

  if (expected === actual) {
    io.out(paint(GREEN, "In sync"));

    return;
  }

  io.out(paint(RED, "Out of sync"));
  io.out("");
  io.out("Diff (expected vs actual):");
  io.raw(diffOf(expected, actual));
  throw new Exit(1);
}

const AI_TOP = "┌─ AI Analysis ─────────────────────────────────────┐";

const AI_BOTTOM = "└───────────────────────────────────────────────────┘";

/** Asks headless Claude (`claude -p`, haiku) to explain `error` in `source`, framed in a box. */
function explainError(source: string, error: string, io: Output): void {
  if (Bun.which("claude") === null) {
    io.err(paint(YELLOW, "Note: Install Claude Code CLI for AI-powered error explanations"));

    return;
  }

  const prompt = `You are analyzing a Claude Code settings.json validation error.

Error message:
${error}

File content (JSONC):
${trimmed(readFileSync(source, "utf8"))}

Provide:
1. A clear explanation of what's wrong
2. The exact fix needed (show the corrected line)
3. The line number if identifiable

Be concise and actionable.`;

  io.out("");
  io.out(AI_TOP);
  const result = runSync(["claude", "-p", prompt, "--model", "haiku"]);

  if (result.kind !== "missing" && result.stdout !== "") {
    for (const line of trimmed(result.stdout).split("\n")) io.out(`│ ${line}`);
  }

  io.out(AI_BOTTOM);
}

export function validate(args: readonly string[], io: Output): void {
  const options = parseOptions(args, { values: ["--source"], flags: ["--ai-explain"] }, false);
  const source = options.values.get("--source") ?? "";
  const aiExplain = options.flags.has("--ai-explain") || process.env["SETTINGS_AI_EXPLAIN"] === "1";

  if (source === "") {
    io.err(paint(RED, "Error: --source is required"));
    throw new Exit(1);
  }

  if (!existsSync(source)) {
    io.err(paint(RED, `Error: ${source} not found`));
    throw new Exit(1);
  }

  io.out(paint(BLUE, `Validating ${source}...`));
  const parsed = parseJsonc(readFileSync(source, "utf8"));

  if (!parsed.ok) {
    io.err(paint(RED, "JSONC syntax error"));
    io.err(parsed.error);

    if (aiExplain) explainError(source, `JSONC syntax error: ${parsed.error}`, io);
    throw new Exit(1);
  }

  io.out(paint(GREEN, "JSONC syntax: valid"));
  const errors = structureErrors(parsed.value);

  if (errors.length === 0) {
    io.out("Structure checks: passed (permissions arrays, hook event names)");

    return;
  }

  const report = ["Validation errors:", ...errors.map((error) => `  - ${error}`)].join("\n");

  io.out(report);

  if (aiExplain) explainError(source, report, io);
  throw new Exit(1);
}
