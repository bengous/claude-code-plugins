#!/usr/bin/env bun

/**
 * The runs a pull request shows as its proof, from the root of the repository in the current directory.
 *
 *   bun ./scripts/verify/proof.ts red-green [--base <ref>] [-t <pattern>] <path>...
 *       Copies each path, as the working tree holds it, into the tree of the merge-base with the base, then runs
 *       `bun test` on the test files among them there and in the working tree. Exit 0 when the run fails on the
 *       base and passes on the change, 1 otherwise.
 *   bun ./scripts/verify/proof.ts assertions [--base <ref>] [<test file>...]
 *       Each hunk of a test file the base had that removes or changes a line since the merge-base, for the pull
 *       request to name each assertion among them; every test file when none is named. Exit 0.
 *   bun ./scripts/verify/proof.ts reader [--base <ref>]
 *       The prompt for an agent that did not write the change to read it, or why none is due: it adds few lines, or
 *       the branch had its reading. Printing the prompt counts as the reading. Exit 0.
 *
 * The base is `origin/dev` unless `--base` names another ref. A path the base does not have yet, a helper, a
 * fixture the new test reads or a directory of them, is copied with the test, and the root's and each top directory's
 * `node_modules` is linked into the base. Exit 2 on a usage error or a git command that failed.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

import { writeAtomicSync } from "../../tools/platform/fs.ts";
import { gitRead } from "../../tools/platform/git.ts";
import { DEFAULT_BASE, mergeBaseWith } from "../gates/affected.ts";
import { runRaw } from "../lib/run.ts";
import { changesOf, isCode } from "../reports/sample-review.ts";

const COMMANDS = ["red-green", "assertions", "reader"] as const;

type Command = (typeof COMMANDS)[number];

export interface Args {
  readonly command: Command;
  readonly base: string;
  readonly pattern: string | null;
  readonly paths: readonly string[];
}

/** A line of `bun test` output that says what failed: a failed test, an assertion, an error thrown outside a test. */
const FAILURE_LINE = /^(?:\(fail\) |error: |[A-Z]\w*Error: )/u;

export const TEST_FILE = /\.(?:test|spec)\.tsx?$/u;

const USAGE = [
  "usage: bun ./scripts/verify/proof.ts red-green [--base <ref>] [-t <pattern>] <path>...",
  "       bun ./scripts/verify/proof.ts assertions [--base <ref>] [<test file>...]",
  "       bun ./scripts/verify/proof.ts reader [--base <ref>]",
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

  if (command !== "red-green" && pattern !== null) return null;

  if (command === "reader" && paths.length > 0) return null;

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
    .filter((line) => FAILURE_LINE.test(line));

  return { code, pass: count("pass"), fail: count("fail"), failures };
}

// FORCE_COLOR would colour the summary lines the counts are read from.
function runTests(cwd: string, tests: readonly string[], pattern: string | null): TestRun {
  const argv = ["bun", "test", ...(pattern === null ? [] : ["-t", pattern]), ...tests];
  const { code, raw, err } = runRaw(argv, cwd, undefined, { FORCE_COLOR: undefined });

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

/** The files a path names: itself, or each file git does not ignore under a directory. */
async function filesOf(root: string, paths: readonly string[]): Promise<string[]> {
  const files: string[] = [];

  for (const path of paths) {
    if (!statSync(join(root, path)).isDirectory()) {
      files.push(path);
      continue;
    }

    const listed = await gitRead(
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", path],
      { cwd: root, raw: true },
    );

    files.push(...listed.split("\0").filter((file) => file !== "" && existsSync(join(root, file))));
  }

  return files;
}

/** The tree at `sha`, written to a directory of its own, which the caller removes. */
async function snapshotAt(repoRoot: string, sha: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "proof-base-"));
  // oxlint-disable-next-line local/no-raw-git-spawn -- a pipe from git archive into tar, which no argv runner expresses
  await $`git archive --format=tar ${sha} | tar -x -C ${dir}`.cwd(repoRoot).quiet();

  return dir;
}

async function redGreen(root: string, sha: string, args: Args): Promise<number> {
  const missing = args.paths.filter((path) => !existsSync(join(root, path)));

  if (missing.length > 0) {
    console.error(`proof: not in the working tree: ${missing.join(", ")}`);

    return 2;
  }

  const files = await filesOf(root, args.paths);
  const tests = files.filter((path) => TEST_FILE.test(path)).map((path) => `./${path}`);
  const dir = await snapshotAt(root, sha);

  try {
    // The copy first: it makes the directories, a new plugin's among them, that a link below goes in.
    for (const path of files) {
      const bytes = await Bun.file(join(root, path)).bytes();

      writeAtomicSync(join(dir, path), bytes, { mkdir: true });
    }

    const owners = new Set(["", ...files.map((path) => path.split("/")[0] ?? "")]);

    for (const owner of owners) {
      const modules = join(root, owner, "node_modules");

      if (existsSync(modules) && !existsSync(join(dir, owner, "node_modules"))) {
        await symlink(modules, join(dir, owner, "node_modules"), "dir");
      }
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

/** A line of a hunk that removes a line: the removed lines at their old number, the added ones at their new one. */
export interface ChangedLine {
  readonly file: string;
  readonly sign: "-" | "+";
  readonly line: number;
  readonly text: string;
}

/**
 * Each hunk of a `git diff -U0` that removes a line, whole: a line it changes may sit inside an assertion that
 * spans several lines, so no line is filtered by its text. A hunk that only adds lines weakens nothing.
 */
export function changedLinesOf(diff: string): ChangedLine[] {
  const found: ChangedLine[] = [];
  let hunkLines: ChangedLine[] = [];
  let file = "";
  let oldFile = "";
  let oldLine = 0;
  let newLine = 0;
  // The lines the current hunk has yet to show, from its header: a removed "-- x" reads "--- x", no file header.
  let oldLeft = 0;
  let newLeft = 0;

  const flush = (): void => {
    if (hunkLines.some((line) => line.sign === "-")) found.push(...hunkLines);
    hunkLines = [];
  };

  for (const row of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(row);
    const inHunk = oldLeft > 0 || newLeft > 0;

    if (inHunk && (row.startsWith("-") || row.startsWith("+"))) {
      const sign = row.startsWith("-") ? "-" : "+";

      hunkLines.push({
        file,
        sign,
        line: sign === "-" ? oldLine : newLine,
        text: row.slice(1).trim(),
      });

      if (sign === "-") {
        oldLine += 1;
        oldLeft -= 1;
      } else {
        newLine += 1;
        newLeft -= 1;
      }
    } else if (row.startsWith("--- ")) {
      flush();
      oldFile = row.replace(/^--- (?:a\/)?/u, "");
    } else if (row.startsWith("+++ ")) {
      file = row === "+++ /dev/null" ? oldFile : row.replace(/^\+\+\+ (?:b\/)?/u, "");
    } else if (hunk !== null) {
      flush();
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
    }
  }

  flush();

  return found;
}

/** The report of `assertions`: each file, the lines of its hunks that remove a line, then the count. */
export function changedReport(lines: readonly ChangedLine[]): string {
  const removed = lines.filter((line) => line.sign === "-").length;
  const files = [...new Set(lines.map((line) => line.file))];

  const body = files.flatMap((file) => [
    file,
    ...lines.flatMap((line) =>
      line.file === file ? [`  ${line.sign} ${line.line}: ${line.text}`] : [],
    ),
  ]);

  const summary =
    removed === 0
      ? "no line of an existing test removed or changed"
      : `${removed} lines of existing tests removed or changed: name each assertion among them in the pull request`;

  return [...body, summary].join("\n");
}

async function assertions(root: string, sha: string, args: Args): Promise<number> {
  const pathspecs =
    args.paths.length > 0 ? args.paths : ["*.test.ts", "*.test.tsx", "*.spec.ts", "*.spec.tsx"];

  const diff = await gitRead(
    [
      "diff",
      "-U0",
      "--no-ext-diff",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--find-renames",
      sha,
      "--",
      ...pathspecs,
    ],
    { cwd: root, raw: true },
  );

  console.log(changedReport(changedLinesOf(diff)));

  return 0;
}

/**
 * The added lines under which no reader is due. From 29 November to 31 December 2026, the review had an Important
 * finding on 6 of the 52 pull requests of 20 lines or fewer, and on 49 of the 106 longer ones.
 */
const FEW_LINES = 20;

/** The lines the working tree adds since `sha`, untracked files included, to code outside its tests. */
async function addedLines(root: string, sha: string): Promise<number> {
  const scratch = await mkdtemp(join(tmpdir(), "proof-index-"));
  // An index of its own, for git to count an untracked file as it will once committed.
  const env = { GIT_INDEX_FILE: join(scratch, "index") };
  const git = (...args: string[]): Promise<string> => gitRead(args, { cwd: root, env, raw: true });

  try {
    await git("read-tree", sha);
    await git("add", "-A");

    const numstat = await git("diff", "--cached", "-z", "--numstat", sha);

    return changesOf(numstat.split("\0"))
      .filter(({ path }) => isCode(path) && !TEST_FILE.test(path))
      .reduce((total, { added }) => total + added, 0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function readerPrompt(root: string, base: string): string {
  return [
    `You did not write the change \`git diff --merge-base ${base}\` and \`git status\` show in \`${root}\`, "<the pull request's title>".`,
    "Copy that directory first, uncommitted files included (`cp -a`), into a directory `mktemp -d` prints, and work in that copy alone, with no git command that writes: the copy of a worktree shares its index and its branch.",
    "Play sections 3, 4 and 6 of .claude/skills/verify/SKILL.md on it. Start no agent, fix nothing, read nothing on GitHub.",
    "Answer with what to correct, ten lines at most, the most serious first, each with its `path:line`, what is wrong and the run or the reading that shows it: in the code, in a test, in any text of the repository the change makes false, in what the pull request's body owes the owner.",
  ].join(" ");
}

async function reader(root: string, sha: string, args: Args): Promise<number> {
  const added = await addedLines(root, sha);

  if (added <= FEW_LINES) {
    console.log(`no reader due: ${added} lines added outside tests, ${FEW_LINES} or fewer`);

    return 0;
  }

  // Kept in a file, since a session forgets a reading at its next compaction. Where the branch left the base tells
  // apart two changes made in turn on one branch name, the second restarted from the base once the first landed there,
  // as a cloud thread does. A merge of the base into the branch leaves it where it was.
  const own = await gitRead(["rev-list", `${sha}..HEAD`], { cwd: root });
  const oldest = own.split("\n").at(-1) ?? "";
  const start = oldest === "" ? sha : await gitRead(["rev-parse", `${oldest}^`], { cwd: root });
  const branch = await gitRead(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root });
  const gitDir = await gitRead(["rev-parse", "--absolute-git-dir"], { cwd: root });
  const record = join(gitDir, "factory-verify", "readers");
  const known = existsSync(record) ? readFileSync(record, "utf8") : "";
  const reading = `${branch} ${start}`;

  if (known.split("\n").includes(reading)) {
    console.log("no reader due: this branch had one already");

    return 0;
  }

  writeAtomicSync(record, `${known}${reading}\n`, { mkdir: true });
  console.log(readerPrompt(root, args.base));

  return 0;
}

const RUNS = { "red-green": redGreen, assertions, reader } as const;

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

  process.exit(await RUNS[args.command](root, mergeBase.sha, args));
}
