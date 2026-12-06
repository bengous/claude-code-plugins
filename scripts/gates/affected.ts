#!/usr/bin/env bun

/**
 * What a change reaches: the one map from a changed path to the suites and the
 * hooks-module kits that run for it, read by pre-push, by `run-gates.ts` at
 * Stop, and by CI. The paths are the working tree's against its merge-base
 * with the base, committed or not, untracked included; with `--committed`,
 * HEAD's commits alone. A top-level directory is a unit; a path no unit owns
 * runs everything.
 *
 *   bun ./scripts/gates/affected.ts test            the scope's suites, `scripts/` always among them
 *   bun ./scripts/gates/affected.ts github-output   `all`, `units`, `kits` and `e2e`, appended to `$GITHUB_OUTPUT`
 *   bun ./scripts/gates/affected.ts print           the scope, as JSON
 *
 * `test --retry <job>`, in CI alone, runs each suite through `flaky-report.ts`'s retry: the files
 * whose tests failed run once more, and each test that passed then is reported for `<job>`.
 *
 * The base is `--base <ref>`, else, in a pull request's run, the first parent
 * of the merge commit it checks out, else `origin/dev`. Any other Actions
 * event runs everything.
 */

import { existsSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { GitError, git, gitRead } from "../../tools/platform/git.ts";
import { retryReported } from "../ci/flaky-report.ts";
import { TYPES_DIR } from "../lib/claude-code-types-paths.ts";
import { isE2ePath } from "./e2e-paths.ts";
import { hooksModulePlugins } from "./hooks-modules.ts";

/** A top-level directory, or `.claude/hooks`. */
export type Unit = string;

export type PathClass =
  | { readonly kind: "all" }
  | { readonly kind: "gates" }
  | { readonly kind: "none" }
  | { readonly kind: "unit"; readonly unit: Unit };

export type Scope =
  | { readonly kind: "all"; readonly reason: string }
  | { readonly kind: "units"; readonly units: readonly Unit[] };

export type Env = Readonly<Record<string, string | undefined>>;

export type Base =
  | { readonly kind: "ref"; readonly ref: string }
  | { readonly kind: "push"; readonly before: string }
  | { readonly kind: "all"; readonly reason: string };

export type Measured = "working-tree" | "commits";

export type MergeBase =
  | { readonly kind: "found"; readonly sha: string }
  | { readonly kind: "none"; readonly reason: string };

const HOOKS_UNIT: Unit = ".claude/hooks";

export const DEFAULT_BASE = "origin/dev";

/**
 * A pull request's run checks out the merge of its head into the base's tip, its first parent. The
 * event's `pull_request.base.sha` can be older, and would count the commits landed since as its own.
 */
const PULL_REQUEST_BASE = "HEAD^1";

const GATES_ONLY = ["docs/", ".claude-plugin/", ".claude/rules/"];

// The Claude Code types are the engine contract every hooks module compiles against, and the first
// line of `TYPES_PATH` pins the Claude Code build every module's kit runs on in CI.
const EVERYTHING = ["scripts/", "tools/", ".github/", ".lefthook/", ".claude/", TYPES_DIR];

const COMMANDS = ["test", "github-output", "print"] as const;

type Command = (typeof COMMANDS)[number];

export function classify(path: string): PathClass {
  const slash = path.indexOf("/");

  if (path.startsWith("archive/")) return { kind: "none" };

  if (path.startsWith(`${HOOKS_UNIT}/`)) return { kind: "unit", unit: HOOKS_UNIT };

  if (GATES_ONLY.some((prefix) => path.startsWith(prefix))) return { kind: "gates" };

  if (slash === -1 && path.endsWith(".md")) return { kind: "gates" };

  if (slash === -1 || EVERYTHING.some((prefix) => path.startsWith(prefix))) return { kind: "all" };

  return { kind: "unit", unit: path.slice(0, slash) };
}

export function scopeOf(paths: readonly string[]): Scope {
  const units = new Set<Unit>();

  for (const path of paths) {
    const pathClass = classify(path);

    if (pathClass.kind === "all") return { kind: "all", reason: `${path} reaches every suite` };

    if (pathClass.kind === "unit") units.add(pathClass.unit);
  }

  return { kind: "units", units: [...units].toSorted() };
}

interface PushEvent {
  before?: string;
}

/** The ref a change is measured from; a push run's is the commit the push moved the branch from. */
export async function baseOf(explicit: string | undefined, env: Env): Promise<Base> {
  if (explicit !== undefined) return { kind: "ref", ref: explicit };

  if (env.GITHUB_EVENT_NAME === "pull_request") return { kind: "ref", ref: PULL_REQUEST_BASE };

  if (env.GITHUB_EVENT_NAME === "push") {
    const eventPath = env.GITHUB_EVENT_PATH;

    if (eventPath === undefined) throw new Error("GITHUB_EVENT_PATH is unset on a push run");
    // SAFETY: GitHub Actions writes the push event at `GITHUB_EVENT_PATH`; `before` is the field read below, checked for absence.
    const event = (await Bun.file(eventPath).json()) as PushEvent;

    if (event.before === undefined) throw new Error(`${eventPath} names no before`);

    return { kind: "push", before: event.before };
  }

  if (env.GITHUB_ACTIONS === "true") {
    return {
      kind: "all",
      reason: `a ${env.GITHUB_EVENT_NAME ?? "workflow"} run checks everything`,
    };
  }

  return { kind: "ref", ref: DEFAULT_BASE };
}

/** HEAD's merge-base with `ref`, the commit a change is measured from. */
export async function mergeBaseWith(repoRoot: string, ref: string): Promise<MergeBase> {
  const args = ["merge-base", "HEAD", ref];
  const found = await git(args, { cwd: repoRoot });

  if (found.outputLost === true) throw new GitError(args, found);

  if (found.kind === "exited" && found.code === 0) {
    return { kind: "found", sha: found.stdout.trim() };
  }

  const why = found.stderr.trim();

  return { kind: "none", reason: `no merge-base with ${ref}${why === "" ? "" : `: ${why}`}` };
}

function nulSeparated(text: string): string[] {
  return text.split("\0").filter((path) => path !== "");
}

async function listed(repoRoot: string, args: readonly string[]): Promise<string[]> {
  return nulSeparated(await gitRead(args, { cwd: repoRoot, raw: true }));
}

export async function currentScope(
  repoRoot: string,
  base?: string,
  env: Env = process.env,
  measured: Measured = "working-tree",
): Promise<Scope> {
  const resolved = await baseOf(base, env);

  if (resolved.kind === "all") return resolved;

  if (resolved.kind === "push") return { kind: "all", reason: "a push run checks everything" };
  const mergeBase = await mergeBaseWith(repoRoot, resolved.ref);

  if (mergeBase.kind === "none") return { kind: "all", reason: mergeBase.reason };
  const since = mergeBase.sha;

  const diff = ["diff", "--name-only", "--no-renames", "-z", since];

  if (measured === "commits") return scopeOf(await listed(repoRoot, [...diff, "HEAD"]));

  const changed = await listed(repoRoot, diff);
  const untracked = await listed(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);

  return scopeOf([...changed, ...untracked]);
}

/**
 * Whether a CI run runs vellum's browser suite. A pull request's does when its change, against the tip it is merged
 * into, touches a path the suite covers (`isE2ePath`), or does not read. Any other run does: a push's check says
 * the whole tree passes, and a push scoped to its own commits would hide a suite the push before it left red.
 */
export async function reachesE2e(repoRoot: string, env: Env = process.env): Promise<boolean> {
  const base = await baseOf(undefined, env);

  if (base.kind !== "ref") return true;

  const diffed = await git(["diff", "--name-only", "--no-renames", "-z", base.ref, "HEAD"], {
    cwd: repoRoot,
  });

  if (diffed.kind !== "exited" || diffed.code !== 0 || diffed.outputLost === true) return true;

  return nulSeparated(diffed.stdout).some((path) => isE2ePath(path));
}

/** The hooks-module plugins whose kits the scope runs, in catalog order. */
export function kitsOf(scope: Scope, modulePlugins: readonly string[]): readonly string[] {
  return scope.kind === "all"
    ? modulePlugins
    : modulePlugins.filter((plugin) => scope.units.includes(plugin));
}

/**
 * A test file that starts processes or a server: on a loaded runner a process's start has a long
 * tail, so these run apart from the unit tests, fewer files at a time, on a wider budget.
 */
export const INTEGRATION_FILE = /\.integration\.(?:test|spec)\.tsx?$/u;

const TEST_FILE = /\.(?:test|spec)\.tsx?$/u;

const INTEGRATION_GLOBS = [
  "**/*.integration.test.ts",
  "**/*.integration.test.tsx",
  "**/*.integration.spec.ts",
  "**/*.integration.spec.tsx",
];

const INTEGRATION_TIMEOUT_MS = 20_000;

/**
 * Half the cores, two at least: each integration file's processes keep a core beside its worker.
 * CI's 4-vCPU runner gets 2.
 */
export function integrationWorkers(cores: number): number {
  return Math.max(2, Math.floor(cores / 2));
}

/**
 * What the runs are cut from: `bunfig.toml`'s ignored paths, the test files it leaves in, unit and
 * integration, and the integration run's workers.
 */
export type Suites = {
  readonly ignored: readonly string[];
  readonly unit: readonly string[];
  readonly integration: readonly string[];
  readonly workers: number;
};

/**
 * The `bun` argument lists of the scope's suites; `bun test` alone skips dot directories. The unit
 * runs leave the integration files out, which then run by name: a path `--path-ignore-patterns`
 * matches is skipped even when named, and the flag replaces `bunfig.toml`'s list. A scope's unit
 * with no unit file is left out of its unit run, which bun fails when it finds none. Each flag is
 * one argument, `--name=value`: `flaky-report.ts`'s retry keeps the arguments that start with `-`.
 */
export function testRuns(scope: Scope, suites: Suites): readonly (readonly string[])[] {
  const unitRun = [
    "test",
    "--parallel",
    ...[...suites.ignored, ...INTEGRATION_GLOBS].map((glob) => `--path-ignore-patterns=${glob}`),
  ];

  const holdsUnit = (root: string): boolean =>
    suites.unit.some((path) => `./${path}`.startsWith(root));

  const roots =
    scope.kind === "all" ? null : ["./scripts/", ...scope.units.map((unit) => `./${unit}/`)];

  const scoped = roots?.filter((root) => holdsUnit(root)) ?? [];

  const unitRuns =
    roots === null
      ? [unitRun, [...unitRun, `./${HOOKS_UNIT}/`]]
      : scoped.length === 0
        ? []
        : [[...unitRun, ...scoped]];

  const integration = suites.integration
    .map((path) => `./${path}`)
    .filter((path) => roots === null || roots.some((root) => path.startsWith(root)));

  return integration.length === 0
    ? unitRuns
    : [
        ...unitRuns,
        [
          "test",
          `--parallel=${suites.workers}`,
          `--timeout=${INTEGRATION_TIMEOUT_MS}`,
          ...integration,
        ],
      ];
}

/** `bunfig.toml`'s ignored paths, and the test files on disk, tracked or new, that it leaves in. */
export async function suitesOf(repoRoot: string): Promise<Suites> {
  // SAFETY: bun imports a TOML file as a module whose `default` is the parsed table; `test.pathIgnorePatterns` is optional here.
  const bunfig = (await import(join(repoRoot, "bunfig.toml"))) as {
    default: { test?: { pathIgnorePatterns?: string[] } };
  };

  const ignored = bunfig.default.test?.pathIgnorePatterns ?? [];

  const files = await listed(repoRoot, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);

  const tests = files.filter(
    (path) =>
      TEST_FILE.test(path) &&
      !ignored.some((glob) => new Bun.Glob(glob).match(path)) &&
      existsSync(join(repoRoot, path)),
  );

  return {
    ignored,
    unit: tests.filter((path) => !INTEGRATION_FILE.test(path)),
    integration: tests.filter((path) => INTEGRATION_FILE.test(path)),
    workers: integrationWorkers(availableParallelism()),
  };
}

export function githubOutput(scope: Scope, kits: readonly string[], e2e: boolean): string {
  const units = scope.kind === "all" ? [] : scope.units;

  return `all=${scope.kind === "all"}\nunits=${JSON.stringify(units)}\nkits=${JSON.stringify(kits)}\ne2e=${e2e}\n`;
}

export type Args = {
  readonly command: Command;
  readonly base: string | undefined;
  readonly measured: Measured;
  readonly retryJob: string | undefined;
};

/** `node:util`'s `parseArgs` over the CLI's three options; an unknown flag or a missing value is null. */
function parsedOrNull(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        base: { type: "string" },
        committed: { type: "boolean" },
        retry: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch {
    return null;
  }
}

export function readArgs(args: readonly string[]): Args | null {
  const parsed = parsedOrNull(args);

  if (parsed === null) return null;

  const { values, positionals } = parsed;
  const command = COMMANDS.find((known) => known === positionals[0]);

  if (command === undefined || positionals.length > 1) return null;

  if (values.retry !== undefined && command !== "test") return null;

  return {
    command,
    base: values.base,
    measured: values.committed === true ? "commits" : "working-tree",
    retryJob: values.retry,
  };
}

async function runTests(
  repoRoot: string,
  scope: Scope,
  retryJob: string | undefined,
): Promise<number> {
  // The retry runs bun, and writes `flaky-reports/`, in the current directory.
  process.chdir(repoRoot);

  for (const [at, args] of testRuns(scope, await suitesOf(repoRoot)).entries()) {
    console.error(`affected: bun ${args.join(" ")}`);

    const argv = [process.execPath, ...args];

    const code =
      retryJob === undefined
        ? await Bun.spawn(argv, { cwd: repoRoot, stdio: ["inherit", "inherit", "inherit"] }).exited
        : await retryReported("bun", argv, retryJob, `${retryJob}-${at + 1}`);

    if (code !== 0) return code;
  }

  return 0;
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..", "..");
  const args = readArgs(process.argv.slice(2));

  if (args === null) {
    console.error(
      `usage: bun ./scripts/gates/affected.ts <${COMMANDS.join("|")}> [--base <ref>] [--committed] [--retry <job>, test only]`,
    );
    process.exit(2);
  }

  const scope = await currentScope(repoRoot, args.base, process.env, args.measured);

  if (scope.kind === "all") console.error(`affected: everything runs: ${scope.reason}`);

  switch (args.command) {
    case "test":
      process.exit(await runTests(repoRoot, scope, args.retryJob));
      break;
    case "github-output": {
      const outputPath = process.env.GITHUB_OUTPUT;

      if (outputPath === undefined) throw new Error("GITHUB_OUTPUT is unset");
      const kits = kitsOf(scope, await hooksModulePlugins(repoRoot));
      await appendFile(outputPath, githubOutput(scope, kits, await reachesE2e(repoRoot)));
      break;
    }

    case "print":
      console.log(JSON.stringify(scope));
      break;
  }
}
