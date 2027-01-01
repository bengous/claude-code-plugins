#!/usr/bin/env bun

/**
 * The trial of another tier: what it would have decided on a pull request merged into `dev`, beside what the owner
 * gate decided. It merges nothing and labels nothing, and no gate reads it.
 *
 *   bun ./scripts/ci/tier-trial.ts --repo <owner/name> --commit <sha>
 *
 * `tier-trial.yml` runs it on each push to `dev`, in a checkout of the commit and its parent. The trial asks what a
 * mistake in the change would cost, never whether the change holds one. Each file goes through one of three doors:
 *
 * - `HELD`, what approves, merges, publishes, grants rights or instructs an agent, and what those files import: the
 *   owner. So does a plugin's manifest or the catalog, when more than its words changes.
 * - A plugin's directory: the release, which the owner approves (`released` in `tier.json`).
 * - The rest, a lint setting or a single check included: two readings of Opus, which see those files' diff alone and
 *   answer `tier-trial.prompt.md`. The code draws the verdict from their answers (`isEasy`), and one reading that
 *   hesitates, or fails, holds the change. A dependency update of Renovate is freed unread, the root's too, which the
 *   gate holds: `test` judges it.
 *
 * The verdict is a neutral check run on the commit, `tier-trial`, which `scripts/reports/tier-trial.ts` counts. It
 * holds the answers, not the sentence that explains them: the repository is public.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  type Ask,
  askUnder,
  digestOf,
  type FileChange,
  floorOf,
  gitTree,
  importsOf,
  promptOf,
  type Read,
  shipsWithARelease,
  type Structured,
  structuredOf,
  type Tier,
  type Tree,
  unitsOf,
} from "../../.github/factory/tier.ts";
import { gitReadSync } from "../../tools/platform/git.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import { ghCli } from "../releasing/ci-wait.ts";
import type { Gh } from "./owner-mention.ts";

export const CHECK = "tier-trial";

export const MODEL = "claude-opus-5-6";

const READINGS = 2;

/** Past it, tests aside, the files left to the model are too much for one reading to judge. */
const LINE_CAP = 1000;

const DIFF_MAX = 400_000;

const TIMEOUT_MS = 300_000;

const PROMPT = readFileSync(join(import.meta.dir, "tier-trial.prompt.md"), "utf8");

/** Globs of the files the owner approves whatever a model says. */
const HELD: readonly string[] = [
  // What judges a change, approves it, merges it or publishes it.
  ".github/**",
  "scripts/ci/**",
  "scripts/release.ts",
  "scripts/releasing/**",
  "scripts/gates/affected.ts",
  "scripts/gates/run-gates.ts",
  "lefthook.yml",
  ".lefthook/**",
  "renovate.json",
  ".gitattributes",
  ".gitmodules",
  // What grants rights, runs by itself on a machine, or tells an agent what it may do.
  "**/.claude/**",
  "**/CLAUDE.md",
  "**/AGENTS.md",
  "**/.mcp.json",
  "*/hooks/hooks.json",
  "git-sweep/scripts/**",
  "github-flow/skills/pr/**",
  "github-flow/skills/dispatch/**",
  "github-flow/skills/shift/**",
  "factory/templates/**",
  "factory/scripts/github.ts",
  "factory/scripts/settings.ts",
];

const TESTS: readonly string[] = ["**/*.test.ts", "**/*.test.tsx"];

const MANIFEST = "*/.claude-plugin/plugin.json";

const CATALOG = ".claude-plugin/marketplace.json";

/** The keys of a manifest or of the catalog that only describe a plugin. */
const WORDS: ReadonlySet<string> = new Set(["description", "keywords", "tags"]);

const MAJOR: ReadonlySet<string> = new Set(["major", "replacement"]);

const HARMS = ["none", "limited", "serious"] as const;

const SEEN = ["at-once", "at-use", "silent"] as const;

const UNDO = ["revert", "beyond"] as const;

const SCHEMA = {
  type: "object",
  properties: {
    harm: { type: "string", enum: HARMS },
    seen: { type: "string", enum: SEEN },
    undo: { type: "string", enum: UNDO },
    why: { type: "string" },
  },
  required: ["harm", "seen", "undo", "why"],
  additionalProperties: false,
};

/** The settings of the trial in one digest: a verdict given under others counts for nothing in the report. */
export const RULES = digestOf(
  JSON.stringify([
    MODEL,
    READINGS,
    LINE_CAP,
    DIFF_MAX,
    HELD,
    TESTS,
    [...WORDS],
    [...MAJOR],
    SCHEMA,
    HARMS.flatMap((harm) =>
      SEEN.flatMap((seen) => UNDO.map((undo) => isEasy({ harm, seen, undo }))),
    ),
    PROMPT,
  ]),
);

/** What a mistake in the change would cost, how it would come to light, and what a revert puts right. */
export interface Answer {
  readonly harm: (typeof HARMS)[number];
  readonly seen: (typeof SEEN)[number];
  readonly undo: (typeof UNDO)[number];
}

/** A commit of `dev` against its parent. */
export interface Change {
  readonly files: readonly FileChange[];
  /** The file's text before and after the commit, null where it does not exist. */
  readonly before: (path: string) => string | null;
  readonly after: (path: string) => string | null;
  readonly diff: (files: readonly FileChange[]) => string;
}

/** The pull request a commit of `dev` came from. */
export interface Merged {
  readonly pr: number;
  /** The gate's tier, as its label shows it; null when the pull request carries none. */
  readonly gate: Tier | null;
  /** A dependency update whose every commit is Renovate's own, neither a major nor a replacement. */
  readonly update: boolean;
}

export type Route =
  | { readonly kind: "decided"; readonly tier: Tier; readonly reason: string }
  | { readonly kind: "ask"; readonly files: readonly FileChange[] };

export interface Verdict {
  readonly tier: Tier;
  readonly reason: string;
  /** The answers of the readings, none when a rule decided. */
  readonly answers: readonly Answer[];
}

/** Whether a mistake in the change would be cheap enough to merge unseen: it shows, and a revert undoes it. */
export function isEasy({ harm, seen, undo }: Answer): boolean {
  return undo === "revert" && (harm === "none" || (harm === "limited" && seen !== "silent"));
}

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** What `text` holds beside the words that describe a plugin, or null when it is absent or no JSON. */
function beyondWords(text: string | null): string | null {
  if (text === null) return null;

  try {
    return JSON.stringify(
      JSON.parse(text, (key, value: Json) => (WORDS.has(key) ? undefined : value)),
    );
  } catch {
    return null;
  }
}

const globOf = (globs: readonly string[]): ((path: string) => boolean) => {
  const matchers = globs.map((glob) => new Bun.Glob(glob));

  return (path) => matchers.some((glob) => glob.match(path));
};

const isCatalog = globOf([CATALOG, MANIFEST]);

const isTest = globOf(TESTS);

const held = (reason: string): Route => ({ kind: "decided", tier: "human", reason });

const free = (reason: string): Route => ({ kind: "decided", tier: "low", reason });

/** The door the change takes, before any model reads it. */
export function routeOf(change: Change, tree: Tree, update: boolean): Route {
  const { files } = change;

  const config = {
    kind: "read",
    value: {
      lineCap: Number.MAX_SAFE_INTEGER,
      humanPaths: HELD,
      tests: TESTS,
      released: [MANIFEST],
    },
  } as const;

  const owners: Read<readonly string[]> = { kind: "read", value: [] };
  const imports = importsOf(tree, owners, config);
  const floor = floorOf(files, { owners, config, imports, reverted: [] });

  if (floor !== null) return held(floor.reason);

  const rewritten = files.find(({ path, previous }) => {
    if (!isCatalog(path) && (previous === null || !isCatalog(previous))) return false;

    const before = beyondWords(change.before(path));

    return before === null || before !== beyondWords(change.after(path));
  });

  if (rewritten !== undefined) return held(`changes more than the words of ${rewritten.path}`);

  const units = unitsOf(tree, config);
  const rest = files.filter((file) => file.path !== CATALOG && !shipsWithARelease([file], units));

  if (rest.length === 0) return free("ships with a release, which the owner approves");

  if (update) return free("a dependency update, which the tests judge");

  const lines = rest.filter(({ path }) => !isTest(path)).reduce((sum, file) => sum + file.lines, 0);

  return lines > LINE_CAP
    ? held(`${lines} lines outside the plugins, past the ${LINE_CAP} a reading judges`)
    : { kind: "ask", files: rest };
}

function oneOf<T extends string>(
  known: readonly T[],
  answer: Structured["answer"],
  key: string,
): T {
  const found = known.find((item) => item === answer[key]);

  if (found === undefined) throw new Error(`the answer's ${key} is none of ${known.join(", ")}`);

  return found;
}

export function answerOf(stdout: string): Answer {
  const { answer, model } = structuredOf(stdout);

  if (model !== MODEL) throw new Error(`${model ?? "an unnamed model"} answered, not ${MODEL}`);

  return {
    harm: oneOf(HARMS, answer, "harm"),
    seen: oneOf(SEEN, answer, "seen"),
    undo: oneOf(UNDO, answer, "undo"),
  };
}

const wordsOf = ({ harm, seen, undo }: Answer): string => `${harm}, ${seen}, ${undo}`;

/** One reading: Claude Code, held to the trial's answers. */
export const askTrial: Ask = askUnder(SCHEMA, TIMEOUT_MS);

/** The trial's verdict on the change: a rule's, or the one its readings give. */
export async function judge(
  change: Change,
  tree: Tree,
  update: boolean,
  ask: Ask,
): Promise<Verdict> {
  const route = routeOf(change, tree, update);

  if (route.kind === "decided") return { tier: route.tier, reason: route.reason, answers: [] };

  const diff = change.diff(route.files);

  if (diff.length > DIFF_MAX) {
    return {
      tier: "human",
      reason: `a diff of ${diff.length} characters, past the ${DIFF_MAX} a reading takes`,
      answers: [],
    };
  }

  try {
    const answers = await Promise.all(
      Array.from({ length: READINGS }, async () =>
        answerOf(await ask(MODEL, PROMPT, promptOf(diff))),
      ),
    );

    const hesitant = answers.find((answer) => !isEasy(answer));

    return {
      tier: hesitant === undefined ? "low" : "human",
      reason:
        hesitant === undefined
          ? "a mistake would show, and a revert would undo it"
          : `a mistake could cost: ${wordsOf(hesitant)}`,
      answers,
    };
  } catch (error) {
    return { tier: "human", reason: `no verdict: ${messageOf(error).slice(0, 200)}`, answers: [] };
  }
}

/** The files of `git diff --numstat -z -M`; a binary file counts no line. */
export function filesOf(numstat: string): readonly FileChange[] {
  const fields = numstat.split("\0");
  const files: FileChange[] = [];

  for (let at = 0; at < fields.length - 1; at += 1) {
    const [added = "", removed = "", path = ""] = (fields[at] ?? "").split("\t");
    const lines = (Number(added) || 0) + (Number(removed) || 0);

    if (path === "") {
      files.push({ path: fields[at + 2] ?? "", previous: fields[at + 1] ?? "", lines });
      at += 2;
    } else {
      files.push({ path, previous: null, lines });
    }
  }

  return files;
}

/** The commit against its parent, read through git in the checkout at `cwd`. */
export function changeOf(cwd: string, commit: string): Change {
  const range = [`${commit}^`, commit];

  const textAt =
    (ref: string) =>
    (path: string): string | null => {
      const listed = gitReadSync(["ls-tree", "--name-only", ref, "--", path], { cwd });

      return listed === "" ? null : gitReadSync(["show", `${ref}:${path}`], { cwd });
    };

  return {
    files: filesOf(gitReadSync(["diff", "--numstat", "-z", "-M", ...range], { cwd })),
    before: textAt(`${commit}^`),
    after: textAt(commit),
    diff: (files) =>
      gitReadSync(
        [
          "diff",
          "-M",
          ...range,
          "--",
          ...files.flatMap(({ path, previous }) => (previous === null ? [path] : [previous, path])),
        ],
        { cwd },
      ),
  };
}

/** A pull request of `GET /repos/{repo}/commits/{sha}/pulls`, the fields read here. */
interface ApiPull {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly merge_commit_sha: string | null;
  readonly user: { readonly login: string } | null;
  readonly labels: readonly { readonly name: string }[];
}

/** The pull request whose merge wrote `commit`, as GitHub holds it, or null when none did. */
export async function pullOf(gh: Gh, repo: string, commit: string): Promise<ApiPull | null> {
  // SAFETY: GET /repos/{repo}/commits/{sha}/pulls returns pull requests, whose documented shape holds ApiPull's fields.
  const pulls = JSON.parse(
    await gh(["api", `repos/${repo}/commits/${commit}/pulls`]),
  ) as readonly ApiPull[];

  return pulls.find(({ merge_commit_sha }) => merge_commit_sha === commit) ?? null;
}

const RENOVATE = "renovate[bot]";

/** What the trial reads of the pull request whose merge wrote `commit`, or null when none did. */
export async function mergedBy(gh: Gh, repo: string, commit: string): Promise<Merged | null> {
  const pull = await pullOf(gh, repo, commit);

  if (pull === null) return null;

  const labels = new Set(pull.labels.map(({ name }) => name));

  // Anyone with write access can push to a branch Renovate opened.
  const ownCommits = async (): Promise<boolean> => {
    const authors = await gh([
      "api",
      "--paginate",
      `repos/${repo}/pulls/${pull.number}/commits?per_page=100`,
      "--jq",
      ".[].author.login",
    ]);

    return authors
      .trim()
      .split("\n")
      .every((login) => login === RENOVATE);
  };

  return {
    pr: pull.number,
    gate: labels.has("tier:low") ? "low" : labels.has("tier:human") ? "human" : null,
    update: pull.user?.login === RENOVATE && MAJOR.isDisjointFrom(labels) && (await ownCommits()),
  };
}

/** What the check run holds for the report: the pull request, the gate's tier, the trial's, and the rules it used. */
export function externalIdOf({ pr, gate }: Merged, tier: Tier): string {
  return `${pr} ${gate ?? "none"} ${tier} ${RULES}`;
}

/** Writes the trial's verdict on the commit; answers the line the log shows. */
export async function record(
  gh: Gh,
  { repo, commit }: { readonly repo: string; readonly commit: string },
  merged: Merged,
  { tier, reason, answers }: Verdict,
): Promise<string> {
  const title = `trial ${tier}, gate ${merged.gate ?? "none"}`;
  const summary = [reason, ...answers.map((answer) => `- ${wordsOf(answer)}`)].join("\n");

  await gh([
    "api",
    "-X",
    "POST",
    `repos/${repo}/check-runs`,
    "--silent",
    "-f",
    `name=${CHECK}`,
    "-f",
    `head_sha=${commit}`,
    "-f",
    "status=completed",
    "-f",
    "conclusion=neutral",
    "-f",
    `external_id=${externalIdOf(merged, tier)}`,
    "-f",
    `output[title]=${title}`,
    "-f",
    `output[summary]=${summary}`,
  ]);

  return `#${merged.pr}: ${title}\n${summary}`;
}

if (import.meta.main) {
  const { repo, commit } = parseArgs({
    options: { repo: { type: "string" }, commit: { type: "string" } },
  }).values;

  if (repo === undefined || commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) {
    console.error("usage: bun ./scripts/ci/tier-trial.ts --repo <owner/name> --commit <sha>");
    process.exit(2);
  }

  const cwd = process.cwd();
  const merged = await mergedBy(ghCli, repo, commit);

  if (merged === null) {
    console.log(`${commit}: no pull request wrote it`);
  } else {
    const verdict = await judge(changeOf(cwd, commit), gitTree(cwd), merged.update, askTrial);

    console.log(await record(ghCli, { repo, commit }, merged, verdict));
  }
}
