#!/usr/bin/env bun

/**
 * The runs a pull request shows as its proof, from the root of the repository in the current directory.
 *
 *   bun ./scripts/verify/proof.ts red-green [--base <ref>] [-t <pattern>] <path>...
 *       Copies each path, as the working tree holds it, into the tree of the merge-base with the base, then runs
 *       `bun test` on the test files among them there and in the working tree. Exit 0 when the run fails on the
 *       base and passes on the change, 1 otherwise.
 *   bun ./scripts/verify/proof.ts assertions [--base <ref>] [<test file>...]
 *       Each assertion line of a test file that the working tree removed or changed since the merge-base, and each
 *       one it added; every test file when none is named. Exit 0.
 *
 * The base is `origin/dev` unless `--base` names another ref. A path the base does not have yet, a helper or a
 * fixture the new test reads, is copied with the test. Exit 2 on a usage error or a git command that failed.
 */

import { existsSync } from "node:fs";
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import { writeAtomicSync } from "../../tools/platform/fs.ts";
import { gitRead } from "../../tools/platform/git.ts";
import { snapshotAt } from "../ci/mutation.ts";
import { DEFAULT_BASE, mergeBaseWith } from "../gates/affected.ts";
import { runRaw } from "../lib/run.ts";

const COMMANDS = ["red-green", "assertions"] as const;

type Command = (typeof COMMANDS)[number];

export interface Args {
  readonly command: Command;
  readonly base: string;
  readonly pattern: string | null;
  readonly paths: readonly string[];
}

export const TEST_FILE = /\.(?:test|spec)\.tsx?$/u;

const ASSERTION = /\bexpect\s*\(|\bassert\w*\s*[.(]/u;

const USAGE = [
  "usage: bun ./scripts/verify/proof.ts red-green [--base <ref>] [-t <pattern>] <path>...",
  "       bun ./scripts/verify/proof.ts assertions [--base <ref>] [<test file>...]",
].join("\n");

/** The arguments, or `null` when they do not follow the usage. */
export function parseArgs(argv: readonly string[]): Args | null {
  const [given, ...rest] = argv;
  const command = COMMANDS.find((known) => known === given);

  if (command === undefined) return null;
  let base = DEFAULT_BASE;
  let pattern: string | null = null;
  const paths: string[] = [];

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? "";
    const value = rest[index + 1];

    if (arg === "--base" || arg === "-t") {
      if (value === undefined || value.startsWith("-")) return null;

      if (arg === "--base") base = value;
      else pattern = value;
      index += 1;
    } else if (arg.startsWith("-")) {
      return null;
    } else {
      paths.push(arg.replace(/^\.\//u, ""));
    }
  }

  if (command === "red-green" && !paths.some((path) => TEST_FILE.test(path))) return null;

  if (command === "assertions" && pattern !== null) return null;

  return { command, base, pattern, paths };
}

/** One `bun test` run: its exit code, its counts, and the lines that say what failed. */
export interface TestRun {
  readonly code: number;
  readonly pass: number;
  readonly fail: number;
  readonly failures: readonly string[];
}

/** The counts and the failure lines of `bun test` output. */
export function testRunOf(code: number, output: string): TestRun {
  const count = (word: string): number => {
    const found = new RegExp(`^\\s*(\\d+) ${word}$`, "mu").exec(output);

    return found === null ? 0 : Number(found[1]);
  };

  const failures = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("(fail) ") || line.startsWith("error: "));

  return { code, pass: count("pass"), fail: count("fail"), failures };
}

function runTests(cwd: string, tests: readonly string[], pattern: string | null): TestRun {
  const argv = ["bun", "test", ...(pattern === null ? [] : ["-t", pattern]), ...tests];
  const { code, raw, err } = runRaw(argv, cwd, undefined, { NO_COLOR: "1" });

  return testRunOf(code, `${raw.toString()}\n${err}`);
}

function describeRun(label: string, run: TestRun): string[] {
  return [
    `${label}: exit ${run.code}, ${run.pass} pass, ${run.fail} fail`,
    ...run.failures.map((line) => `  ${line}`),
  ];
}

/** Whether the base was red and the change green, and the line that says so. */
export interface Verdict {
  readonly ok: boolean;
  readonly line: string;
}

/** The verdict of a pair of runs. */
export function verdictOf(base: TestRun, change: TestRun): Verdict {
  if (base.code === 0) return { ok: false, line: "green on the base: the test proves nothing new" };

  if (change.code !== 0) return { ok: false, line: "red on the change" };

  return { ok: true, line: "red on the base, green on the change" };
}

async function redGreen(root: string, sha: string, args: Args): Promise<number> {
  const missing = args.paths.filter((path) => !existsSync(join(root, path)));

  if (missing.length > 0) {
    console.error(`proof: not in the working tree: ${missing.join(", ")}`);

    return 2;
  }

  const tests = args.paths.filter((path) => TEST_FILE.test(path)).map((path) => `./${path}`);
  const dir = await snapshotAt(root, sha);

  try {
    const owners = new Set(["", ...args.paths.map((path) => path.split("/")[0] ?? "")]);

    for (const owner of owners) {
      const modules = join(root, owner, "node_modules");

      if (existsSync(modules) && !existsSync(join(dir, owner, "node_modules"))) {
        await symlink(modules, join(dir, owner, "node_modules"), "dir");
      }
    }

    for (const path of args.paths) {
      const bytes = await Bun.file(join(root, path)).bytes();

      writeAtomicSync(join(dir, path), bytes, { mkdir: true });
    }

    const command = [
      "bun test",
      ...(args.pattern === null ? [] : [`-t '${args.pattern}'`]),
      ...tests,
    ];

    const base = runTests(dir, tests, args.pattern);
    const change = runTests(root, tests, args.pattern);
    const verdict = verdictOf(base, change);

    const lines = [
      `$ ${command.join(" ")}`,
      ...describeRun(`base ${sha.slice(0, 7)} (merge-base with ${args.base})`, base),
      ...describeRun("change (the working tree)", change),
      verdict.line,
    ];

    console.log(lines.join("\n"));

    return verdict.ok ? 0 : 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** An assertion line a diff removed or added, at its line in the old or the new file. */
export interface AssertionLine {
  readonly file: string;
  readonly sign: "-" | "+";
  readonly line: number;
  readonly text: string;
}

/** The assertion lines of a `git diff -U0` of test files. */
export function assertionLinesOf(diff: string): AssertionLine[] {
  const found: AssertionLine[] = [];
  let file = "";
  let oldFile = "";
  let oldLine = 0;
  let newLine = 0;

  for (const row of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(row);

    if (row.startsWith("--- ")) {
      oldFile = row.replace(/^--- (?:a\/)?/u, "");
    } else if (row.startsWith("+++ ")) {
      file = row === "+++ /dev/null" ? oldFile : row.replace(/^\+\+\+ (?:b\/)?/u, "");
    } else if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
    } else if (row.startsWith("-") || row.startsWith("+")) {
      const sign = row.startsWith("-") ? "-" : "+";
      const text = row.slice(1).trim();

      if (ASSERTION.test(text))
        found.push({ file, sign, line: sign === "-" ? oldLine : newLine, text });

      if (sign === "-") oldLine += 1;
      else newLine += 1;
    }
  }

  return found;
}

/** The report of `assertions`: each file, its removed then added lines, then the counts. */
export function assertionReport(lines: readonly AssertionLine[]): string {
  const removed = lines.filter((line) => line.sign === "-").length;
  const added = lines.length - removed;
  const files = [...new Set(lines.map((line) => line.file))];

  const body = files.flatMap((file) => [
    file,
    ...lines.flatMap((line) =>
      line.file === file ? [`  ${line.sign} ${line.line}: ${line.text}`] : [],
    ),
  ]);

  const summary =
    removed === 0
      ? `no assertion removed or changed, ${added} added`
      : `${removed} assertion lines removed or changed, ${added} added: name each one in the pull request`;

  return [...body, summary].join("\n");
}

async function assertions(root: string, sha: string, args: Args): Promise<number> {
  const pathspecs =
    args.paths.length > 0 ? args.paths : ["*.test.ts", "*.test.tsx", "*.spec.ts", "*.spec.tsx"];

  const diff = await gitRead(
    ["diff", "-U0", "--no-ext-diff", "--no-color", "--find-renames", sha, "--", ...pathspecs],
    { cwd: root, raw: true },
  );

  console.log(assertionReport(assertionLinesOf(diff)));

  return 0;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));

  if (args === null) {
    console.error(USAGE);
    process.exit(2);
  }

  const root = await gitRead(["rev-parse", "--show-toplevel"]);
  const mergeBase = await mergeBaseWith(root, args.base);

  if (mergeBase.kind === "none") {
    console.error(`proof: ${mergeBase.reason}`);
    process.exit(2);
  }

  const run = args.command === "red-green" ? redGreen : assertions;

  process.exit(await run(root, mergeBase.sha, args));
}
