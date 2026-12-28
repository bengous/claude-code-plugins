#!/usr/bin/env bun

/**
 * Refuse a tracked TypeScript file the typecheck does not cover, and a Bun or
 * Node script with no extension, which no gate that selects files by extension
 * reads.
 *
 * `tsconfig.json`'s `**` skips dot directories, so a file under `.claude/` or
 * `.lefthook/` is left out unless `include` names it. `tsgo --showConfig`
 * prints the files `include` and `exclude` select, read from directory
 * listings alone; `--listFilesOnly` would load every source and type.
 */

import { existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";

import { $ } from "bun";

import { gitRead } from "../../tools/platform/git.ts";

/** What `tsconfig.json` leaves out on purpose; anything else tracked must be type-checked. */
const LEFT_OUT = /^(?:archive|tools\/oxlint\/anti-slop)\//u;

/** `tsgo --showConfig`'s answer, `files` relative to the config's directory. */
type ShownConfig = { readonly files: readonly string[] };

/** The tracked paths, relative to `root`, that no file of the config's `files` is. */
export function uncovered(
  root: string,
  tracked: readonly string[],
  covered: readonly string[],
): string[] {
  const typechecked = new Set(covered.map((path) => join(root, path)));

  return tracked.filter(
    (path) => path !== "" && !LEFT_OUT.test(path) && !typechecked.has(join(root, path)),
  );
}

const SCRIPT_SHEBANG_RE = /^#!.*\b(?:bun|node|deno|tsx)\b/u;

/** A plugin's `bin/` file bears the name of the command it puts on the PATH. */
const COMMAND_RE = /^[^/]+\/bin\/[^/]+$/u;

/** Whether `path`, a file that opens with `firstLine`, is a script that lacks its extension. */
export function lacksExtension(path: string, firstLine: string): boolean {
  return (
    extname(path) === "" &&
    !LEFT_OUT.test(path) &&
    !COMMAND_RE.test(path) &&
    SCRIPT_SHEBANG_RE.test(firstLine)
  );
}

async function firstLineOf(path: string): Promise<string> {
  // A tracked link to a directory, or a file deleted and not staged, holds no script.
  if (!existsSync(path) || !statSync(path).isFile()) return "";

  return (await Bun.file(path).slice(0, 128).text()).split("\n", 1)[0] ?? "";
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const all = (await gitRead(["ls-files", "-z"], { cwd: root, raw: true })).split("\0");
  const unnamed: string[] = [];

  for (const path of all.filter((name) => extname(name) === "" && name !== "")) {
    if (lacksExtension(path, await firstLineOf(join(root, path)))) unnamed.push(path);
  }

  if (unnamed.length > 0) {
    console.error(`${unnamed.length} script(s) with no extension, which no gate reads:\n`);

    for (const path of unnamed) console.error(`  ${path}`);

    console.error("\nName each one .ts.");
    process.exit(1);
  }

  const tracked = all.filter((path) => /\.tsx?$/u.test(path));

  // SAFETY: tsgo prints the resolved tsconfig.json as JSON, `files` listing paths relative to it.
  const { files } = (await $`bun run tsgo --showConfig`.cwd(root).json()) as ShownConfig;
  const missing = uncovered(root, tracked, files);

  if (missing.length > 0) {
    console.error(`${missing.length} tracked TypeScript file(s) outside the typecheck:\n`);

    for (const path of missing) console.error(`  ${path}`);

    console.error("\nName their directory in tsconfig.json's `include`.");
    process.exit(1);
  }
}
