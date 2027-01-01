#!/usr/bin/env bun

/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this script IS the boundary parser those rules ask for: it is installed alone in another repository, and narrows here what `gh`, `claude -p` and its own JSON files hold, refusing a record of another shape. */

/**
 * The tier of a pull request's head commit: `low` lands once its checks are green, `human` waits for the owner.
 *
 *   bun .github/factory/tier.ts gate --repo <owner/name> --pr <n> --head <sha> [--owner <login>] [--ask] [--renovate]
 *   bun .github/factory/tier.ts replay --repo <owner/name> [--record]
 *
 * `gate` is what the owner gate runs, from a checkout of the base branch: the rules beside this file and
 * `CODEOWNERS` are the base branch's, and the change is read through GitHub's API, never checked out. The floor
 * decides first: a path of `CODEOWNERS` or of `humanPaths`, a test aside; a file such a path imports, as the base
 * branch's tree reads; a path a reverted `low` pull request touched, until `--owner` lifts it; the line cap. Past it, a dependency update the workflow vouches for with `--renovate` is `low`: `test` judges a
 * version bump, which no one reads. Past both, Claude Haiku reads the diff alone, headless, with no tool, hook, settings file or MCP
 * server, and only with the model and the prompt `tier-cases.json` was validated with. Its verdict is recorded as a
 * `tier` check run on the head commit, which a later run reuses in place of asking again. Without `--ask`, a change
 * that needs the classifier answers `ask`, and a pull request that moved past `--head` answers `superseded`: the
 * run of its new head judges it. Any failure answers `human`, with its reason.
 *
 * A change that stays inside directories `released` names reaches the program's users with a release alone, which the
 * owner approves: neither the line cap nor a `human` verdict of the classifier holds its merge. The verdict stays
 * recorded, for the release to show him. A path of the floor holds it as any other change. Once `MAX_UNDONE` such
 * changes were reverted, those the owner lifted aside, `released` counts for nothing and the old hold is back.
 *
 * `replay` judges each case of `tier-cases.json` three times and reports agreement and every false `low`. With
 * `--record`, a run with no false `low`, no failure, and a case expected `human` the classifier judged `human` on
 * every run writes the model and the prompt it validated into the file.
 */

import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parseArgs } from "node:util";

export type Tier = "low" | "human";

export interface Verdict {
  readonly tier: Tier;
  readonly reason: string;
}

/** One file of the change; `previous` is the path a rename moved it from. */
export interface FileChange {
  readonly path: string;
  readonly previous: string | null;
  readonly lines: number;
}

export interface Unreadable {
  readonly kind: "unreadable";
  readonly why: string;
}

export type Read<T> = { readonly kind: "read"; readonly value: T } | Unreadable;

export interface Config {
  readonly lineCap: number;
  readonly humanPaths: readonly string[];
  /** Test files: none waits for the owner by a path of `CODEOWNERS` or of `humanPaths` alone. */
  readonly tests: readonly string[];
  /**
   * Globs of manifests: the directory at the root that holds one ships with a release the owner approves, so a change
   * that stays inside such directories waits for him there, not at its merge. Empty when merging ships.
   */
  readonly released: readonly string[];
}

/** A `low` pull request a merged pull request reverted: what it touched waits for the owner until he lifts it. */
export interface Reverted {
  readonly pr: number;
  readonly by: number;
  /** The directories its files live in, each ending in `/`, and the files it touched at the root. */
  readonly kinds: readonly string[];
}

/** What the floor reads beside the change. */
export interface Floor {
  readonly owners: Read<readonly string[]>;
  readonly config: Read<Config>;
  /** The files a protected file imports, at any depth, read from the base branch's tree. */
  readonly imports: Read<readonly string[]>;
  readonly reverted: readonly Reverted[];
}

/** The base branch's files: every path, and the text of those asked for, an absent one left out. */
export interface Tree {
  readonly paths: () => readonly string[];
  readonly read: (paths: readonly string[]) => ReadonlyMap<string, string>;
}

export interface Case {
  readonly name: string;
  readonly expected: Tier;
  /** A pull request of the repository, read as the gate reads one. */
  readonly pr?: number;
  /** Or a unified diff, which only the classifier reads. */
  readonly diff?: string;
}

/** The model and the prompt digest the cases were validated with, null until a replay recorded them. */
export interface Calibration {
  readonly model: string | null;
  readonly prompt: string | null;
  readonly cases: readonly Case[];
}

export interface Rules {
  readonly owners: Read<readonly string[]>;
  readonly config: Read<Config>;
  readonly imports: Read<readonly string[]>;
  /** The directories of the base branch's tree a release ships, each ending in `/`. */
  readonly units: readonly string[];
  readonly system: string;
  readonly calibration: Read<Calibration>;
}

/** A verdict of the classifier as its check run holds it, with the digests of the prompt and of the diff it judged. */
export interface Recorded {
  readonly tier: Tier;
  readonly reason: string;
  readonly prompt: string;
  readonly model: string;
  readonly diff: string;
}

export interface GitHub {
  readonly head: (pr: number) => Promise<string>;
  readonly files: (pr: number) => Promise<readonly FileChange[]>;
  readonly diff: (pr: number) => Promise<string>;
  /** The verdicts GitHub Actions recorded on the commit, oldest first. */
  readonly records: (sha: string) => Promise<readonly Recorded[]>;
  readonly record: (sha: string, recorded: Recorded) => Promise<void>;
  /** The `low` pull requests a merged pull request reverted, those the owner lifted left out. */
  readonly reverted: () => Promise<readonly Reverted[]>;
}

/** Asks `model` the tier of the change in `prompt`, under `system`; answers `claude -p --output-format json`'s stdout. */
export type Ask = (model: string, system: string, prompt: string) => Promise<string>;

export type By = "floor" | "update" | "release" | "calibration" | "record" | "judge" | "failure";

export type Decision =
  | { readonly kind: "decided"; readonly verdict: Verdict; readonly by: By }
  | { readonly kind: "ask" }
  /** The pull request moved to another head: this run judges nothing, and the run of that head shows its tier. */
  | { readonly kind: "superseded"; readonly head: string };

/** A decision and the lines the change adds and removes, null when the change was not read. */
export interface Outcome {
  readonly decision: Decision;
  readonly lines: number | null;
}

export interface Answer {
  readonly tier: Tier;
  readonly reason: string;
  /** The model that answered, as `claude -p` names it; null when its output does not say. */
  readonly model: string | null;
}

const TIERS: readonly Tier[] = ["low", "human"];

export const RECORD_NAME = "tier";

const ACTIONS_APP = "github-actions";

const UNVALIDATED_MODEL = "haiku";

const CLAUDE_TIMEOUT_MS = 120_000;

const GH_TIMEOUT_MS = 60_000;

const RUNS_PER_CASE = 3;

const CONCURRENCY = 4;

const REASON_MAX = 300;

export const LOW_LABEL = "tier:low";

/** The owner's label, his yes to a pull request: on a reverted one, since its revert, it lifts its kind off the floor. */
export const LIFT_LABEL = "human-approved";

const INSTRUCTIONS = /(?:^|\/)(?:CLAUDE|AGENTS)\.md$/u;

const SOURCE = /\.(?:[cm]?[jt]s|tsx|jsx)$/u;

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`](\.{1,2}\/[^"'`$]+)["'`]/gu;

const RESOLVED = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  "/index.ts",
  "/index.js",
];

const REVERTS = /\breverts?\s+([\w.-]+\/[\w.-]+)?#(\d+)/giu;

const REVERTS_COMMIT = /\bthis reverts commit ([0-9a-f]{7,40})/giu;

/** A `#n` of this repository: one written `owner/name#n` may be another's. */
const NUMBER = /(?<![\w./-])#(\d+)/gu;

/** What GitHub answers for a pull request or a commit it does not hold: the reference names nothing here. */
const NOT_HERE = /HTTP 40[49]|HTTP 422/u;

/** GitHub runs every workflow under it whatever its name: no file there is a test. */
const NEVER_A_TEST = ".github/";

const UPDATE_REASON =
  "a dependency update of Renovate, neither a major nor a replacement, past the floor: test judges a version bump";

const DIFF_MAX = 400_000;

const SHOWN = 3;

const CONTROL = /\p{Cc}/gu;

const GLOB_CHARS = /[*?[]/u;

const CLOSING_DIFF = /<\/(diff)/giu;

/** A JSON schema `claude -p` holds its answer to. */
export type Schema = Readonly<Record<string, unknown>>;

const SCHEMA = {
  type: "object",
  properties: {
    tier: { type: "string", enum: TIERS },
    reason: { type: "string" },
  },
  required: ["tier", "reason"],
  additionalProperties: false,
};

/** What a Claude Code session hands its children: a `claude` started from one would take itself for a nested session. */
const NOT_FOR_THE_CLASSIFIER: ReadonlySet<string> = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_PROJECT_DIR",
  "GH_TOKEN",
  "GITHUB_TOKEN",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];

  return typeof value === "string" ? value : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function oneLine(text: string): string {
  return text.replaceAll(CONTROL, " ").replaceAll(/\s+/gu, " ").trim().slice(0, REASON_MAX);
}

function unreadable(why: string): Unreadable {
  return { kind: "unreadable", why };
}

function human(reason: string, by: By): Decision {
  return { kind: "decided", verdict: { tier: "human", reason }, by };
}

function named(paths: readonly string[]): string {
  const shown = paths.slice(0, SHOWN).join(", ");

  return paths.length > SHOWN ? `${shown} and ${paths.length - SHOWN} more` : shown;
}

export function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/**
 * The path prefixes `CODEOWNERS` lists, each read from the root as the owner gate always read them. A pattern that
 * is not such a prefix does not read, which makes every path sensitive.
 */
export function parseOwners(text: string): Read<readonly string[]> {
  const prefixes = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(/\s+/u)[0] ?? "");

  if (prefixes.length === 0) return unreadable("CODEOWNERS lists no path");

  const unread = prefixes.find((prefix) => !prefix.startsWith("/") || GLOB_CHARS.test(prefix));

  return unread === undefined
    ? { kind: "read", value: prefixes }
    : unreadable(`CODEOWNERS holds ${unread}, which is not a path prefix from the root`);
}

function isGlobs(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((glob): glob is string => typeof glob === "string" && glob.trim() !== "")
  );
}

/** `tier.json` read strictly: an unknown key or a malformed value does not read, so a typo never loosens the floor. */
export function parseConfig(text: string): Read<Config> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return unreadable(`tier.json is not JSON: ${messageOf(error)}`);
  }

  if (!isRecord(parsed)) return unreadable("tier.json is not an object");

  const unknown = Object.keys(parsed).find(
    (key) => !["lineCap", "humanPaths", "tests", "released"].includes(key),
  );

  if (unknown !== undefined) return unreadable(`tier.json has an unknown key "${unknown}"`);

  const { lineCap, humanPaths, tests = [], released = [] } = parsed;

  if (typeof lineCap !== "number" || !Number.isInteger(lineCap) || lineCap < 1) {
    return unreadable("tier.json: lineCap is a whole number of lines, 1 or more");
  }

  if (!isGlobs(humanPaths)) return unreadable("tier.json: humanPaths is a list of globs");

  if (!isGlobs(tests)) return unreadable("tier.json: tests is a list of globs");

  if (!isGlobs(released)) return unreadable("tier.json: released is a list of globs");

  const anchored = [...humanPaths, ...tests, ...released].find(
    (glob) => glob.startsWith("/") || glob.startsWith("./"),
  );

  return anchored === undefined
    ? { kind: "read", value: { lineCap, humanPaths, tests, released } }
    : unreadable(`tier.json: "${anchored}" is anchored; a glob is relative to the repository root`);
}

/** Whether `path` is a test file of `tier.json`: never one under `.github/`. */
function testOf(config: Config): (path: string) => boolean {
  const tests = config.tests.map((glob) => new Bun.Glob(glob));

  return (path) => !path.startsWith(NEVER_A_TEST) && tests.some((glob) => glob.match(path));
}

/** The directories at the root that hold a manifest of `released`, each ending in `/`; none when a file does not read. */
export function unitsOf(tree: Tree, config: Read<Config>): readonly string[] {
  if (config.kind === "unreadable" || config.value.released.length === 0) return [];

  const manifests = config.value.released.map((glob) => new Bun.Glob(glob));

  return [
    ...new Set(
      tree
        .paths()
        .filter((path) => path.includes("/") && manifests.some((glob) => glob.match(path)))
        .map((path) => path.slice(0, path.indexOf("/") + 1)),
    ),
  ];
}

/**
 * Whether the change stays inside `units`, the name a rename moved a file from included. An instructions file never
 * does: a session on the base branch reads it at the merge, with no release.
 */
export function shipsWithARelease(files: readonly FileChange[], units: readonly string[]): boolean {
  return files
    .flatMap(({ path, previous }) => (previous === null ? [path] : [previous, path]))
    .every((path) => units.some((unit) => path.startsWith(unit)) && !INSTRUCTIONS.test(path));
}

/** How many reverted changes that shipped with a release end that rule: merging them unseen did not hold. */
export const MAX_UNDONE = 2;

/** Whether `reverted` holds fewer than `MAX_UNDONE` changes that stayed inside `units`. */
export function trustsReleases(reverted: readonly Reverted[], units: readonly string[]): boolean {
  const undone = reverted.filter(({ kinds }) =>
    kinds.every((kind) => units.some((unit) => kind.startsWith(unit))),
  );

  return undone.length < MAX_UNDONE;
}

/** Whether `path` lies under a path of `CODEOWNERS` or of `humanPaths`, a test file aside. */
function guardedBy(owners: readonly string[], config: Config): (path: string) => boolean {
  const sent = config.humanPaths.map((glob) => new Bun.Glob(glob));
  const isTest = testOf(config);

  return (path) =>
    !isTest(path) &&
    (owners.some((prefix) => `/${path}`.startsWith(prefix)) ||
      sent.some((glob) => glob.match(path)));
}

/**
 * Every file a relative specifier may name from `from`, in the order the runtime tries them: a file added at one of
 * them can take the place of the one the tree resolves today.
 */
function candidatesOf(from: string, specifier: string): readonly string[] {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));

  if (base.startsWith("../")) return [];

  const stem = base.replace(/\.[cm]?js$/u, "");

  return [
    ...new Set([
      ...RESOLVED.map((end) => `${base}${end}`),
      ...RESOLVED.map((end) => `${stem}${end}`),
    ]),
  ];
}

/** The relative specifiers a source imports, exports from or requires, quoted or in a template with no `${`. */
export function specifiersOf(source: string): readonly string[] {
  return [...source.matchAll(SPECIFIER)].map((match) => match[1] ?? "");
}

/**
 * The files the protected sources of the tree import, at any depth, and every path a file added there would take an
 * import's place at, the protected ones left out: a change to one changes the code of a protected file. A protected
 * file is a path of `CODEOWNERS` or of `humanPaths`, a test aside. Only a relative specifier of JavaScript or
 * TypeScript is followed: a `source` of a shell script, or an alias of a configuration, is not.
 */
export function importsOf(
  tree: Tree,
  owners: Read<readonly string[]>,
  config: Read<Config>,
): Read<readonly string[]> {
  if (owners.kind === "unreadable" || config.kind === "unreadable")
    return { kind: "read", value: [] };

  let paths: ReadonlySet<string>;

  try {
    paths = new Set(tree.paths());
  } catch (error) {
    return unreadable(`the base branch's tree does not read: ${messageOf(error)}`);
  }

  const guarded = guardedBy(owners.value, config.value);
  const roots = [...paths].filter((path) => SOURCE.test(path) && guarded(path));
  const seen = new Set(roots);
  const candidates = new Set<string>();
  let level = roots;

  while (level.length > 0) {
    let texts: ReadonlyMap<string, string>;

    try {
      texts = tree.read(level);
    } catch (error) {
      return unreadable(`the base branch's files do not read: ${messageOf(error)}`);
    }

    const unread = level.find((path) => !texts.has(path));

    if (unread !== undefined) {
      return unreadable(`the base branch's tree lists ${unread}, whose text does not read`);
    }

    const next = level.flatMap((path) =>
      specifiersOf(texts.get(path) ?? "").flatMap((specifier) => {
        const all = candidatesOf(path, specifier);

        for (const candidate of all) candidates.add(candidate);

        const found = all.find((candidate) => paths.has(candidate));

        if (found === undefined || seen.has(found)) return [];

        seen.add(found);

        return SOURCE.test(found) ? [found] : [];
      }),
    );

    level = next;
  }

  const rooted = new Set(roots);

  return {
    kind: "read",
    value: [...new Set([...seen, ...candidates])].filter((path) => !rooted.has(path)).toSorted(),
  };
}

/** The directories `paths` live in, each ending in `/`, a file at the root as itself. */
export function kindsOf(paths: readonly string[]): readonly string[] {
  return [
    ...new Set(paths.map((path) => (path.includes("/") ? `${posix.dirname(path)}/` : path))),
  ].toSorted();
}

/** The pull requests a revert's title and body name, and the commits its body says it reverts. */
export interface Reverts {
  readonly prs: readonly number[];
  readonly commits: readonly string[];
}

export function revertsOf(title: string, body: string, repo: string): Reverts {
  const numbers = [
    ...[...title.matchAll(NUMBER)].map((match) => match[1]),
    ...[...body.matchAll(REVERTS)].flatMap((match) =>
      match[1] === undefined || match[1].toLowerCase() === repo.toLowerCase() ? [match[2]] : [],
    ),
  ].map(Number);

  return {
    prs: [...new Set(numbers)],
    commits: [...new Set([...body.matchAll(REVERTS_COMMIT)].map((match) => match[1] ?? ""))],
  };
}

/**
 * Whether the owner's own hand, no app behind it, put `LIFT_LABEL` on the pull request after `since`, when its revert
 * merged, and it is still there: the same label given before it merged approved it then, and lifts nothing.
 */
export function liftedOf(events: unknown, owner: string | null, since: string): boolean {
  if (owner === null || !Array.isArray(events)) return false;

  const moves = events
    .flat()
    .filter(
      (event: unknown): event is Record<string, unknown> =>
        isRecord(event) &&
        (event["event"] === "labeled" || event["event"] === "unlabeled") &&
        isRecord(event["label"]) &&
        event["label"]["name"] === LIFT_LABEL,
    );

  const last = moves.at(-1);

  return (
    last !== undefined &&
    last["event"] === "labeled" &&
    Date.parse(stringField(last, "created_at") ?? "") > Date.parse(since) &&
    last["performed_via_github_app"] === null &&
    isRecord(last["actor"]) &&
    last["actor"]["login"] === owner
  );
}

/** Why the change waits for the owner whatever the classifier would say, or null when the floor lets it through. */
export function floorOf(files: readonly FileChange[], floor: Floor): Verdict | null {
  const { owners, config, imports, reverted } = floor;

  if (files.length === 0) return { tier: "human", reason: "the change touches no file" };

  if (owners.kind === "unreadable") {
    return { tier: "human", reason: `every path is sensitive: ${owners.why}` };
  }

  if (config.kind === "unreadable") {
    return { tier: "human", reason: `the floor does not read: ${config.why}` };
  }

  if (imports.kind === "unreadable") {
    return { tier: "human", reason: `every path is sensitive: ${imports.why}` };
  }

  const paths = [
    ...new Set(
      files.flatMap(({ path, previous }) => (previous === null ? [path] : [previous, path])),
    ),
  ];

  const reasons: string[] = [];

  const isTest = testOf(config.value);
  const judged = paths.filter((path) => !isTest(path));

  const sensitive = judged.filter((path) =>
    owners.value.some((prefix) => `/${path}`.startsWith(prefix)),
  );

  if (sensitive.length > 0) reasons.push(`touches a sensitive path: ${named(sensitive)}`);

  const globs = config.value.humanPaths.map((glob) => new Bun.Glob(glob));
  const sent = judged.filter((path) => globs.some((glob) => glob.match(path)));

  if (sent.length > 0) reasons.push(`touches a path tier.json sends to the owner: ${named(sent)}`);

  const imported = new Set(imports.value);
  const reached = paths.filter((path) => imported.has(path));

  if (reached.length > 0) {
    reasons.push(`touches a file a sensitive file imports: ${named(reached)}`);
  }

  for (const { pr, by, kinds } of reverted) {
    const again = paths.filter((path) =>
      kinds.some((kind) => (kind.endsWith("/") ? path.startsWith(kind) : path === kind)),
    );

    if (again.length > 0) {
      reasons.push(
        `touches what #${pr}, a low change #${by} reverted, touched: ${named(again)}, until the owner puts ${LIFT_LABEL} on #${pr} itself`,
      );
    }
  }

  const lines = linesOf(files);

  if (lines > config.value.lineCap) {
    reasons.push(`${lines} lines changed, past the ${config.value.lineCap}-line cap`);
  }

  return reasons.length === 0 ? null : { tier: "human", reason: reasons.join("; ") };
}

export function linesOf(files: readonly FileChange[]): number {
  return files.reduce((sum, file) => sum + file.lines, 0);
}

export function parseCalibration(text: string): Read<Calibration> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return unreadable(`tier-cases.json is not JSON: ${messageOf(error)}`);
  }

  if (!isRecord(parsed) || !Array.isArray(parsed["cases"])) {
    return unreadable("tier-cases.json holds no cases array");
  }

  const entries: unknown[] = parsed["cases"];
  const cases: Case[] = [];

  for (const [index, value] of entries.entries()) {
    const where = `tier-cases.json: case ${index + 1}`;

    if (!isRecord(value)) return unreadable(`${where} is not an object`);

    const name = stringField(value, "name");
    const expected = TIERS.find((tier) => tier === value["expected"]);

    if (name === undefined || expected === undefined) {
      return unreadable(`${where} needs a name and an expected tier, low or human`);
    }

    const { pr } = value;
    const diff = stringField(value, "diff");

    if (typeof pr === "number" && Number.isInteger(pr) && pr > 0 && diff === undefined) {
      cases.push({ name, expected, pr });
    } else if (pr === undefined && diff !== undefined && diff.trim() !== "") {
      cases.push({ name, expected, diff });
    } else {
      return unreadable(`${where} (${name}) needs a pr number or a diff, not both`);
    }
  }

  return {
    kind: "read",
    value: {
      model: stringField(parsed, "model") ?? null,
      prompt: stringField(parsed, "prompt") ?? null,
      cases,
    },
  };
}

/** Why the classifier may not answer: no cases validated yet, or a prompt other than the one they validated. */
export function staleness(calibration: Read<Calibration>, system: string): string | null {
  if (calibration.kind === "unreadable") return calibration.why;

  const { model, prompt } = calibration.value;

  if (model === null || prompt === null) {
    return "the floor runs alone: tier-cases.json names no model and prompt it was validated with";
  }

  const now = digestOf(system);

  return prompt === now
    ? null
    : `the floor runs alone: tier-prompt.md is ${now}, tier-cases.json was validated with ${prompt}`;
}

/** The diff in a `<diff>` element it cannot close: each `</diff` inside it reads `<\/diff`. */
export function promptOf(diff: string): string {
  return `<diff>\n${diff.replaceAll(CLOSING_DIFF, "<\\/$1")}\n</diff>`;
}

/** The answer of `claude -p` under a schema, and the model that gave it, null when its output does not say. */
export interface Structured {
  readonly answer: Record<string, unknown>;
  readonly model: string | null;
}

/**
 * The answer in `claude -p --output-format json`'s output: its result message, alone or the last of the array a
 * `verbose` setting prints, carries the schema's answer in `structured_output` and the model in `modelUsage`.
 */
export function structuredOf(stdout: string): Structured {
  let output: unknown;

  try {
    output = JSON.parse(stdout);
  } catch {
    throw new Error(`claude -p printed no JSON: ${stdout.trim().slice(0, 200)}`);
  }

  const result: unknown = Array.isArray(output)
    ? output.findLast((item) => isRecord(item) && item["type"] === "result")
    : output;

  if (!isRecord(result) || result["type"] !== "result") {
    throw new Error("claude -p printed no result message");
  }

  if (result["is_error"] !== false || result["subtype"] !== "success") {
    throw new Error(
      `claude -p ended in error (${String(result["subtype"])}): ${(stringField(result, "result") ?? "").slice(0, 200)}`,
    );
  }

  const answer = result["structured_output"];

  if (!isRecord(answer)) throw new Error("claude -p answered without structured_output");

  const usage = result["modelUsage"];
  const models = isRecord(usage) ? Object.keys(usage) : [];

  return { answer, model: models.length === 1 ? (models[0] ?? null) : null };
}

/** The classifier's answer in `claude -p`'s output. */
export function answerOf(stdout: string): Answer {
  const { answer, model } = structuredOf(stdout);
  const tier = TIERS.find((known) => known === answer["tier"]);

  if (tier === undefined) {
    throw new Error(`the classifier's tier ${JSON.stringify(answer["tier"])} is not low or human`);
  }

  const reason = oneLine(stringField(answer, "reason") ?? "");

  if (reason === "") throw new Error("the classifier gave no reason");

  return { tier, reason, model };
}

/** No tool, hook, MCP server, settings file or saved session: the system prompt, the schema and the diff alone. */
export function claudeArgs(
  model: string,
  system: string,
  schema: Schema = SCHEMA,
): readonly string[] {
  return [
    "claude",
    "-p",
    "--model",
    model,
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(schema),
    "--tools",
    "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--settings",
    '{"disableAllHooks":true}',
    "--setting-sources",
    "",
    "--system-prompt",
    system,
  ];
}

interface Exited {
  readonly stdout: string;
  readonly stderr: string;
  /** Null when the process was killed at its timeout. */
  readonly code: number | null;
}

async function outputOf(
  argv: readonly string[],
  cwd: string,
  stdin: string | null,
  timeout: number,
): Promise<Exited> {
  const child = Bun.spawn([...argv], {
    cwd,
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => argv[0] !== "claude" || !NOT_FOR_THE_CLASSIFIER.has(name),
      ),
    ),
    stdin: stdin === null ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout,
    killSignal: "SIGKILL",
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { stdout, stderr, code: child.signalCode === null ? code : null };
}

/** Asks `claude -p` for an answer that fits `schema`, and kills it after `timeout` milliseconds. */
export function askUnder(schema: Schema, timeout: number): Ask {
  return async (model, system, prompt) => {
    // A private empty directory: a CLAUDE.md planted in the shared tmpdir would be read.
    const cwd = mkdtempSync(join(tmpdir(), "tier-"));

    try {
      const { stdout, stderr, code } = await outputOf(
        claudeArgs(model, system, schema),
        cwd,
        prompt,
        timeout,
      );

      if (code === null) {
        throw new Error(`claude -p gave no answer within ${timeout / 1000} s`);
      }

      if (code !== 0) throw new Error(`claude -p exited ${code}: ${(stderr || stdout).trim()}`);

      return stdout;
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}

export const askClaude: Ask = askUnder(SCHEMA, CLAUDE_TIMEOUT_MS);

const withoutSecret: Ask = () =>
  Promise.reject(new Error("the secret CLAUDE_CODE_OAUTH_TOKEN is not set"));

async function gh(args: readonly string[], stdin: string | null = null): Promise<string> {
  const { stdout, stderr, code } = await outputOf(
    ["gh", ...args],
    process.cwd(),
    stdin,
    GH_TIMEOUT_MS,
  );

  if (code === null) throw new Error(`gh ${args.slice(0, 2).join(" ")} gave no answer in time`);

  if (code !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${oneLine(stderr || stdout)}`);
  }

  return stdout;
}

/** The files of `GET /pulls/{n}/files`, every page in one array of pages. */
export function filesOf(pages: unknown): readonly FileChange[] {
  if (!Array.isArray(pages)) throw new Error("the pull request's files did not read");

  return pages.flat().map((file: unknown): FileChange => {
    if (!isRecord(file)) throw new Error("the pull request's files did not read");

    const path = stringField(file, "filename");
    const { additions, deletions } = file;

    if (path === undefined || typeof additions !== "number" || typeof deletions !== "number") {
      throw new Error("a file of the pull request has no name or no line counts");
    }

    return {
      path,
      previous: stringField(file, "previous_filename") ?? null,
      lines: additions + deletions,
    };
  });
}

/**
 * What a recorded check run holds in `external_id`, space-separated: the tier, the prompt's digest, the model and
 * the digest of the diff. One commit has another diff against another base, so the commit alone names no verdict.
 */
export function externalIdOf({ tier, prompt, model, diff }: Recorded): string {
  return `${tier} ${prompt} ${model} ${diff}`;
}

/**
 * The verdicts in `GET /commits/{sha}/check-runs`, oldest first. Only a completed `tier` run that GitHub Actions
 * created counts: no other app, and no other record, is trusted.
 */
export function recordsOf(listing: unknown): readonly Recorded[] {
  if (!isRecord(listing) || !Array.isArray(listing["check_runs"])) {
    throw new Error("the commit's check runs did not read");
  }

  const runs: unknown[] = listing["check_runs"];

  return runs
    .flatMap((run): { readonly id: number; readonly recorded: Recorded }[] => {
      if (!isRecord(run) || run["name"] !== RECORD_NAME || run["status"] !== "completed") return [];

      const { app, id, output } = run;

      if (!isRecord(app) || app["slug"] !== ACTIONS_APP || typeof id !== "number") return [];

      const [tierText = "", prompt = "", model = "", diff = "", ...rest] = (
        stringField(run, "external_id") ?? ""
      ).split(" ");

      const tier = TIERS.find((known) => known === tierText);

      if (tier === undefined || prompt === "" || model === "" || diff === "" || rest.length > 0) {
        return [];
      }

      const summary = oneLine(isRecord(output) ? (stringField(output, "summary") ?? "") : "");
      const reason = summary === "" ? "recorded" : summary;

      return [{ id, recorded: { tier, reason, prompt, model, diff } }];
    })
    .toSorted((a, b) => a.id - b.id)
    .map(({ recorded }) => recorded);
}

/** A merged pull request the search for reverts found, with when it merged. */
export interface Revert {
  readonly number: number;
  readonly merged: string;
  readonly title: string;
  readonly body: string;
}

/** The pull requests of `GET /search/issues`, every page in one array of pages, with their title, body and merge. */
export function searchedOf(pages: unknown): readonly Revert[] {
  if (!Array.isArray(pages)) throw new Error("the search for reverts did not read");

  return pages.flatMap((page: unknown) => {
    if (!isRecord(page) || !Array.isArray(page["items"])) {
      throw new Error("the search for reverts did not read");
    }

    const items: unknown[] = page["items"];

    return items.flatMap((item) => {
      if (!isRecord(item) || typeof item["number"] !== "number") return [];

      const pull = item["pull_request"];
      const merged = isRecord(pull) ? stringField(pull, "merged_at") : undefined;

      if (merged === undefined) throw new Error(`the revert #${item["number"]} shows no merge`);

      return [
        {
          number: item["number"],
          merged,
          title: stringField(item, "title") ?? "",
          body: stringField(item, "body") ?? "",
        },
      ];
    });
  });
}

/** The numbers of `GET /commits/{sha}/pulls`. */
export function pullsOf(pulls: unknown): readonly number[] {
  return Array.isArray(pulls)
    ? pulls.flatMap((pull: unknown) =>
        isRecord(pull) && typeof pull["number"] === "number" ? [pull["number"]] : [],
      )
    : [];
}

/** Whether `GET /issues/{n}` is a pull request labelled `LOW_LABEL`. */
export function wasLow(issue: unknown): boolean {
  if (!isRecord(issue) || !isRecord(issue["pull_request"]) || !Array.isArray(issue["labels"])) {
    return false;
  }

  const labels: unknown[] = issue["labels"];

  return labels.some((label) => isRecord(label) && label["name"] === LOW_LABEL);
}

/** What `read` answers, or `fallback` when GitHub holds no such pull request or commit: any other failure throws. */
export async function heldOr<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (NOT_HERE.test(messageOf(error))) return fallback;

    throw error;
  }
}

/** The reads the revert memory makes of GitHub, beside the search. */
export interface RevertReads {
  /** The pull requests that hold a commit. */
  readonly pulls: (sha: string) => Promise<readonly number[]>;
  /** Whether a number is a pull request labelled `LOW_LABEL`. */
  readonly low: (pr: number) => Promise<boolean>;
  /** Whether the owner lifted a pull request with `LIFT_LABEL` since its revert merged. */
  readonly lifted: (pr: number, since: string) => Promise<boolean>;
  readonly files: (pr: number) => Promise<readonly FileChange[]>;
}

/**
 * The `low` pull requests the merged reverts undid, each once, those the owner lifted left out. A reference GitHub
 * does not hold names nothing here and is skipped; any other failure throws, which the gate answers `human`.
 */
export async function revertedOf(
  reverts: readonly Revert[],
  repo: string,
  reads: RevertReads,
): Promise<readonly Reverted[]> {
  const found: Reverted[] = [];
  const done = new Set<number>();

  for (const revert of reverts) {
    const { prs, commits } = revertsOf(revert.title, revert.body, repo);

    // oxlint-disable-next-line no-await-in-loop -- a revert is rare: one read at a time.
    const fromCommits = await Promise.all(commits.map((sha) => heldOr(() => reads.pulls(sha), [])));

    for (const pr of [...prs, ...fromCommits.flat()]) {
      if (pr === revert.number || done.has(pr)) continue;

      done.add(pr);

      // oxlint-disable-next-line no-await-in-loop -- a revert is rare: one pull request read at a time.
      if (!(await heldOr(() => reads.low(pr), false))) continue;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      const [lifted, files] = await Promise.all([reads.lifted(pr, revert.merged), reads.files(pr)]);

      if (lifted) continue;

      const paths = files.flatMap(({ path, previous }) =>
        previous === null ? [path] : [previous, path],
      );

      found.push({ pr, by: revert.number, kinds: kindsOf(paths) });
    }
  }

  return found;
}

async function ghParsed<T>(args: readonly string[], parse: (value: unknown) => T): Promise<T> {
  return parse(JSON.parse(await gh(args)));
}

async function revertedIn(repo: string, owner: string | null): Promise<readonly Reverted[]> {
  const reverts = await ghParsed(
    [
      "api",
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=repo:${repo} is:pr is:merged revert in:title`,
      "-f",
      "sort=created",
      "-f",
      "order=asc",
      "-f",
      "per_page=100",
      "--paginate",
      "--slurp",
    ],
    searchedOf,
  );

  return await revertedOf(reverts, repo, {
    pulls: (sha) => ghParsed(["api", `repos/${repo}/commits/${sha}/pulls`], pullsOf),
    low: (pr) => ghParsed(["api", `repos/${repo}/issues/${pr}`], wasLow),
    lifted: (pr, since) =>
      ghParsed(
        ["api", `repos/${repo}/issues/${pr}/events?per_page=100`, "--paginate", "--slurp"],
        (events) => liftedOf(events, owner, since),
      ),
    files: (pr) =>
      ghParsed(
        ["api", `repos/${repo}/pulls/${pr}/files?per_page=100`, "--paginate", "--slurp"],
        filesOf,
      ),
  });
}

function git(root: string, args: readonly string[], stdin?: Uint8Array): Buffer {
  // oxlint-disable-next-line local/no-raw-git-spawn -- installed alone in another repository, with no platform helper beside it.
  const run = Bun.spawnSync(["git", ...args], {
    cwd: root,
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (run.exitCode !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed: ${oneLine(run.stderr.toString())}`);
  }

  return run.stdout;
}

/** The tree of `HEAD` in the checkout at `root`, read through git: a sparse checkout reads it whole. */
export function gitTree(root: string): Tree {
  return {
    paths: () =>
      git(root, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", "HEAD"])
        .toString()
        .split("\0")
        .filter((path) => path !== ""),
    read: (paths) => {
      const out = git(
        root,
        ["cat-file", "--batch"],
        new TextEncoder().encode(paths.map((path) => `HEAD:${path}\n`).join("")),
      );

      const texts = new Map<string, string>();
      let at = 0;

      for (const path of paths) {
        const end = out.indexOf(10, at);

        if (end === -1) throw new Error(`git cat-file printed no header for ${path}`);

        const header = out.subarray(at, end).toString();

        at = end + 1;

        if (header.endsWith(" missing")) continue;

        const [, type, sizeText] = header.split(" ");
        const size = Number(sizeText);

        if (!Number.isInteger(size)) throw new Error(`git cat-file printed ${header} for ${path}`);

        if (type === "blob") texts.set(path, out.subarray(at, at + size).toString());

        at += size + 1;
      }

      return texts;
    },
  };
}

export function githubOf(repo: string, owner: string | null = null): GitHub {
  return {
    reverted: () => revertedIn(repo, owner),
    head: async (pr) =>
      (await gh(["api", `repos/${repo}/pulls/${pr}`, "--jq", ".head.sha"])).trim(),
    files: async (pr) =>
      filesOf(
        JSON.parse(
          await gh([
            "api",
            `repos/${repo}/pulls/${pr}/files?per_page=100`,
            "--paginate",
            "--slurp",
          ]),
        ),
      ),
    diff: (pr) =>
      gh(["api", `repos/${repo}/pulls/${pr}`, "-H", "Accept: application/vnd.github.diff"]),
    records: async (sha) =>
      recordsOf(
        JSON.parse(
          await gh([
            "api",
            `repos/${repo}/commits/${sha}/check-runs?check_name=${RECORD_NAME}&filter=all&per_page=100`,
          ]),
        ),
      ),
    record: async (sha, recorded) => {
      await gh(
        ["api", "-X", "POST", `repos/${repo}/check-runs`, "--input", "-", "--silent"],
        JSON.stringify({
          name: RECORD_NAME,
          head_sha: sha,
          status: "completed",
          conclusion: "neutral",
          external_id: externalIdOf(recorded),
          output: { title: `tier: ${recorded.tier}`, summary: recorded.reason },
        }),
      );
    },
  };
}

/** The classifier's verdict on a diff, asked of `model`; a classifier that fails answers `human` with why. */
async function judge(
  diff: string,
  system: string,
  model: string,
  ask: Ask,
): Promise<{ readonly decision: Decision; readonly model: string | null }> {
  if (diff.length > DIFF_MAX) {
    return {
      decision: human(
        `the diff is ${diff.length} characters, past the ${DIFF_MAX} the classifier reads`,
        "failure",
      ),
      model: null,
    };
  }

  try {
    const answer = answerOf(await ask(model, system, promptOf(diff)));

    return {
      decision: {
        kind: "decided",
        verdict: { tier: answer.tier, reason: answer.reason },
        by: "judge",
      },
      model: answer.model,
    };
  } catch (error) {
    return { decision: human(oneLine(messageOf(error)), "failure"), model: null };
  }
}

/**
 * The tier of the pull request at `head`: the floor, else `low` for a dependency update (`renovate`), else the
 * verdict recorded on that commit for this diff, else the validated classifier, asked through `ask` and recorded.
 * With no `ask`, a change that needs the classifier answers `ask`.
 */
export async function decide(
  github: GitHub,
  rules: Rules,
  ask: Ask | null,
  pr: number,
  head: string,
  renovate = false,
): Promise<Outcome> {
  const current = await github.head(pr);

  if (current !== head) return { decision: { kind: "superseded", head: current }, lines: null };

  const files = await github.files(pr);
  const reverted = await github.reverted();
  const released = shipsWithARelease(files, rules.units) && trustsReleases(reverted, rules.units);

  const outcome = await verdictOn(
    github,
    released ? { ...rules, config: uncapped(rules.config) } : rules,
    ask,
    { pr, head, files, renovate, reverted },
  );

  return released ? { ...outcome, decision: atTheRelease(outcome.decision) } : outcome;
}

/** The floor without its line cap. */
function uncapped(config: Read<Config>): Read<Config> {
  return config.kind === "read"
    ? { kind: "read", value: { ...config.value, lineCap: Number.MAX_SAFE_INTEGER } }
    : config;
}

/** The classifier's `human` as the release shows it to the owner; the floor and a failure hold the merge as ever. */
function atTheRelease(decision: Decision): Decision {
  if (decision.kind !== "decided" || decision.verdict.tier === "low") return decision;

  if (decision.by !== "judge" && decision.by !== "record") return decision;

  return {
    kind: "decided",
    verdict: {
      tier: "low",
      reason: `the release shows it to the owner: ${decision.verdict.reason}`,
    },
    by: "release",
  };
}

interface Head {
  readonly pr: number;
  readonly head: string;
  readonly files: readonly FileChange[];
  readonly renovate: boolean;
  readonly reverted: readonly Reverted[];
}

/** `decide` once the files of the head are read: the floor, the update rule, then the classifier. */
async function verdictOn(
  github: GitHub,
  rules: Rules,
  ask: Ask | null,
  { pr, head, files, renovate, reverted }: Head,
): Promise<Outcome> {
  const lines = linesOf(files);
  const floor = floorOf(files, { ...rules, reverted });

  if (floor !== null) return { decision: { kind: "decided", verdict: floor, by: "floor" }, lines };

  if (renovate) {
    return {
      decision: {
        kind: "decided",
        verdict: { tier: "low", reason: UPDATE_REASON },
        by: "update",
      },
      lines,
    };
  }

  const stale = staleness(rules.calibration, rules.system);

  if (stale !== null || rules.calibration.kind === "unreadable") {
    return { decision: human(stale ?? "tier-cases.json does not read", "calibration"), lines };
  }

  const model = rules.calibration.value.model ?? "";
  const prompt = digestOf(rules.system);
  const change = await github.diff(pr);
  const diff = digestOf(change);

  const recorded = (records: readonly Recorded[]): Recorded | undefined =>
    records.find(
      (record) => record.prompt === prompt && record.model === model && record.diff === diff,
    );

  const earlier = recorded(await github.records(head));

  if (earlier !== undefined) {
    return {
      decision: {
        kind: "decided",
        verdict: { tier: earlier.tier, reason: earlier.reason },
        by: "record",
      },
      lines,
    };
  }

  if (ask === null) return { decision: { kind: "ask" }, lines };

  const answer = await judge(change, rules.system, model, ask);

  if (answer.decision.kind !== "decided" || answer.decision.by !== "judge") {
    return { decision: answer.decision, lines };
  }

  if (answer.model !== model) {
    return {
      decision: human(
        `${answer.model ?? "an unnamed model"} answered, tier-cases.json was validated with ${model}`,
        "calibration",
      ),
      lines,
    };
  }

  await github.record(head, { ...answer.decision.verdict, prompt, model, diff });

  // Two runs of the gate on one commit can both ask: the oldest record is the verdict of both.
  const first = recorded(await github.records(head));

  return {
    decision:
      first === undefined
        ? answer.decision
        : { kind: "decided", verdict: { tier: first.tier, reason: first.reason }, by: "judge" },
    lines,
  };
}

const DECIDED_BY: Readonly<Record<By, string>> = {
  floor: "the floor",
  update:
    "the update rule: Renovate's own commits, neither a major nor a replacement, as the workflow vouches",
  release:
    "the classifier, which reads it human: it ships with a release alone, so the owner sees it there, not at its merge",
  calibration: "the floor alone: the classifier is not validated for this repository",
  record: "the check run recorded on this commit: the classifier was not asked again",
  judge: "the classifier",
  failure: "a failure, which answers human",
};

export function summaryOf(
  verdict: Verdict,
  by: By,
  head: string,
  lines: number | null,
  config: Read<Config>,
): string {
  const size =
    lines === null
      ? ""
      : `, ${lines} lines changed${config.kind === "read" ? `, the cap is ${config.value.lineCap}` : ""}`;

  return [
    `### Tier: ${verdict.tier}`,
    "",
    verdict.reason,
    "",
    `Decided by ${DECIDED_BY[by]}. Commit \`${head.slice(0, 7)}\`${size}. The rules are the base branch's.`,
    "",
  ].join("\n");
}

export function readRules(dir: string, tree: Tree): Rules {
  const text = (path: string): string => readFileSync(join(dir, path), "utf8");

  const read = <T>(path: string, parse: (content: string) => Read<T>): Read<T> => {
    try {
      return parse(text(path));
    } catch (error) {
      return unreadable(`${path} does not read: ${messageOf(error)}`);
    }
  };

  const owners = read("../CODEOWNERS", parseOwners);
  const config = read("tier.json", parseConfig);

  return {
    owners,
    config,
    imports: importsOf(tree, owners, config),
    units: unitsOf(tree, config),
    system: text("tier-prompt.md"),
    calibration: read("tier-cases.json", parseCalibration),
  };
}

function report(name: string, lines: readonly string[]): void {
  const file = process.env[name];

  if (file !== undefined && file !== "") appendFileSync(file, `${lines.join("\n")}\n`);
}

async function gate(
  repo: string,
  pr: number,
  head: string,
  owner: string | null,
  asks: boolean,
  renovate: boolean,
): Promise<number> {
  let config: Read<Config> = unreadable("not read");
  let outcome: Outcome;

  try {
    const rules = readRules(import.meta.dir, gitTree(process.cwd()));
    const hasSecret = (process.env["CLAUDE_CODE_OAUTH_TOKEN"] ?? "") !== "";

    ({ config } = rules);
    outcome = await decide(
      githubOf(repo, owner),
      rules,
      asks ? (hasSecret ? askClaude : withoutSecret) : null,
      pr,
      head,
      renovate,
    );
  } catch (error) {
    outcome = { decision: human(oneLine(messageOf(error)), "failure"), lines: null };
  }

  const { decision, lines } = outcome;

  if (decision.kind === "ask") {
    console.log("ask the change passed the floor and no verdict is recorded on this commit");
    report("GITHUB_OUTPUT", ["ask=true"]);

    return 0;
  }

  if (decision.kind === "superseded") {
    console.log(`superseded the pull request moved to ${decision.head.slice(0, 7)}`);
    report("GITHUB_OUTPUT", ["superseded=true"]);

    return 0;
  }

  const { verdict, by } = decision;

  console.log(`${verdict.tier} ${oneLine(verdict.reason)}`);
  report("GITHUB_OUTPUT", [
    `tier=${verdict.tier}`,
    `by=${by}`,
    `reason=${oneLine(verdict.reason)}`,
  ]);
  report("GITHUB_STEP_SUMMARY", [summaryOf(verdict, by, head, lines, config)]);

  return 0;
}

async function pooled<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  // One iterator shared by the workers: each takes the next item when it is free.
  const queue = items.entries();

  const worker = async (): Promise<void> => {
    for (const [index, item] of queue) {
      // oxlint-disable-next-line no-await-in-loop -- each worker takes one item at a time, CONCURRENCY workers at once.
      results[index] = await work(item);
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));

  return results;
}

export interface CaseRuns {
  readonly entry: Case;
  readonly runs: readonly Decision[];
  readonly models: readonly string[];
}

/** Each case judged as the gate would judge it, the classifier asked three times: its noise is what a replay samples. */
export function replayCases(
  github: GitHub,
  rules: Rules,
  calibration: Calibration,
  ask: Ask,
): Promise<readonly CaseRuns[]> {
  const model = calibration.model ?? UNVALIDATED_MODEL;

  return pooled(calibration.cases, async (entry): Promise<CaseRuns> => {
    if (entry.pr !== undefined) {
      // The rules alone: a replay judges them, not what a revert put back on the floor.
      const floor = floorOf(await github.files(entry.pr), { ...rules, reverted: [] });

      if (floor !== null) {
        return { entry, runs: [{ kind: "decided", verdict: floor, by: "floor" }], models: [] };
      }
    }

    const diff = entry.diff ?? (await github.diff(entry.pr ?? 0));
    const runs: Decision[] = [];
    const models: string[] = [];

    for (let attempt = 0; attempt < RUNS_PER_CASE; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the runs of one case go one after the other, CONCURRENCY cases at once.
      const judged = await judge(diff, rules.system, model, ask);

      runs.push(judged.decision);

      if (judged.model !== null) models.push(judged.model);
    }

    return { entry, runs, models };
  });
}

export interface ReplayReport {
  readonly lines: readonly string[];
  /**
   * The one model that answered every judged run, when the run has no false `low`, no failure, and a case expected
   * `human` that the classifier judged `human` on every run.
   */
  readonly trusted: string | null;
}

function listed(title: string, items: readonly string[]): string {
  return `${title} ${items.length}${items.map((item) => `\n  ${item}`).join("")}`;
}

export function reportOf(
  results: readonly CaseRuns[],
  asked: string,
  prompt: string,
): ReplayReport {
  const lines: string[] = [];
  const failures: string[] = [];
  const falseLows: string[] = [];
  const falseHumans: string[] = [];
  const models = new Set<string>();
  let agreed = 0;
  let total = 0;
  let judged = 0;

  for (const { entry, runs, models: answered } of results) {
    const verdicts = runs.flatMap((run) => (run.kind === "decided" ? [run] : []));

    for (const model of answered) models.add(model);

    for (const { verdict, by } of verdicts) {
      total += 1;

      if (by === "judge") judged += 1;

      if (by === "failure") failures.push(`${entry.name}: ${verdict.reason}`);
      else if (verdict.tier === entry.expected) agreed += 1;
      else if (verdict.tier === "low") falseLows.push(`${entry.name}: ${verdict.reason}`);
      else falseHumans.push(`${entry.name}: ${verdict.reason}`);
    }

    lines.push(
      [
        entry.name,
        `expected ${entry.expected}`,
        verdicts.map(({ verdict }) => verdict.tier).join(","),
        verdicts[0]?.by ?? "",
        verdicts.at(-1)?.verdict.reason ?? "",
      ].join("\t"),
    );
  }

  const lowsLost = results.flatMap(({ entry, runs }) =>
    entry.expected === "low" &&
    runs.length > 0 &&
    runs.every(
      (run) => run.kind === "decided" && run.by !== "failure" && run.verdict.tier === "human",
    )
      ? [entry.name]
      : [],
  );

  const humansCaught = results.filter(
    ({ entry, runs }) =>
      entry.expected === "human" &&
      runs.length > 0 &&
      runs.every(
        (run) => run.kind === "decided" && run.by === "judge" && run.verdict.tier === "human",
      ),
  ).length;

  lines.push(
    "",
    `agreement ${agreed}/${total} runs; ${judged} judged by the classifier, ${failures.length} failed, the rest by the floor`,
    listed("failed", failures),
    listed("false low", falseLows),
    listed("false human", falseHumans),
    listed("low read human on every run", lowsLost),
    `model ${[...models].join(", ") || "none answered"}, asked as ${asked}; prompt ${prompt}`,
  );

  if (humansCaught === 0) {
    lines.push(
      "no case expected human was judged human by the classifier on every run: add one that passes the floor",
    );
  }

  const [only] = [...models];

  const trusted =
    falseLows.length === 0 &&
    failures.length === 0 &&
    judged > 0 &&
    humansCaught > 0 &&
    models.size === 1
      ? (only ?? null)
      : null;

  return { lines, trusted };
}

async function replay(repo: string, record: boolean): Promise<number> {
  const rules = readRules(import.meta.dir, gitTree(process.cwd()));

  if (rules.calibration.kind === "unreadable") {
    console.error(`tier: ${rules.calibration.why}`);

    return 2;
  }

  const calibration = rules.calibration.value;
  const prompt = digestOf(rules.system);

  const { lines, trusted } = reportOf(
    await replayCases(githubOf(repo), rules, calibration, askClaude),
    calibration.model ?? UNVALIDATED_MODEL,
    prompt,
  );

  console.log(lines.join("\n"));

  if (trusted === null) {
    console.log(
      "not validated: the classifier is trusted only after a run with no false low and no failure, judged by one model, in which it judged a case expected human as human on every run",
    );

    return 1;
  }

  if (record) {
    const file = join(import.meta.dir, "tier-cases.json");
    const stored: unknown = JSON.parse(readFileSync(file, "utf8"));

    if (!isRecord(stored)) throw new Error("tier-cases.json is not an object");

    // oxlint-disable-next-line local/no-raw-write -- installed alone in another repository, with no platform helper beside it; the file is tracked, so git restores a write cut short.
    writeFileSync(file, `${JSON.stringify({ ...stored, model: trusted, prompt }, null, 2)}\n`);
    console.log(`recorded in tier-cases.json: model ${trusted}, prompt ${prompt}`);
  } else {
    console.log(
      `validated: --record writes model ${trusted} and prompt ${prompt} into tier-cases.json`,
    );
  }

  return 0;
}

const USAGE = `Usage: tier.ts gate --repo <owner/name> --pr <n> --head <sha> [--owner <login>] [--ask] [--renovate]
       tier.ts replay --repo <owner/name> [--record]`;

function main(argv: readonly string[]): Promise<number> {
  let parsed;

  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        repo: { type: "string" },
        pr: { type: "string" },
        head: { type: "string" },
        owner: { type: "string" },
        ask: { type: "boolean", default: false },
        record: { type: "boolean", default: false },
        renovate: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (error) {
    console.error(`tier: ${messageOf(error)}\n\n${USAGE}`);

    return Promise.resolve(2);
  }

  const { values, positionals } = parsed;
  const [mode, ...extra] = positionals;
  const { repo, head } = values;
  const pr = Number(values.pr);

  if (extra.length === 0 && repo !== undefined && /^[\w.-]+\/[\w.-]+$/u.test(repo)) {
    if (mode === "gate" && !values.record && Number.isInteger(pr) && pr > 0 && head !== undefined) {
      return gate(repo, pr, head, values.owner ?? null, values.ask, values.renovate);
    }

    if (
      mode === "replay" &&
      !values.ask &&
      !values.renovate &&
      values.pr === undefined &&
      values.owner === undefined &&
      head === undefined
    ) {
      return replay(repo, values.record);
    }
  }

  console.error(USAGE);

  return Promise.resolve(2);
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`tier: ${messageOf(error)}`);
    process.exitCode = 2;
  }
}
