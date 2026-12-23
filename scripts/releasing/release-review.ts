/**
 * What the owner looks at before he approves a release: the pull requests it ships that merged without him, with what
 * was left for him to see. The gate lets a change inside a plugin merge without his approval even when its classifier
 * calls it his (`shipsWithARelease` in `.github/factory/tier.ts`), because the release waits for him: this puts in the
 * release's page the classifier's reason, the choices an agent made in his place and what no one saw run.
 */

import { ownersCallsOf, quote, unplayedIn } from "../ci/owner-brief.ts";
import { ACTIONS_APP, type ApiCheckRun, approvedOnBrief } from "../ci/owner-mention.ts";
import type { Gh } from "./ci-wait.ts";

/** The check run the gate records its classifier's verdict in (`tier.ts`). */
const TIER_CHECK = "tier";

const APPROVED_LABEL = "human-approved";

/** The number GitHub ends a squash commit's subject with. */
const SQUASHED = /\(#(\d+)\)$/u;

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiShipped {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly body: string | null;
  readonly head: { readonly sha: string };
  readonly labels: readonly { readonly name: string }[];
}

/** A check run, with what the gate writes in its own (`externalIdOf` in `tier.ts`). */
export interface ApiGateRun extends ApiCheckRun {
  readonly external_id?: string | null;
  readonly output?: { readonly summary: string | null };
}

/** A pull request a release ships. */
export interface Shipped {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** Whether the owner approved its merge. */
  readonly approved: boolean;
  /** Why the classifier called it the owner's, null when it did not. */
  readonly flagged: string | null;
  readonly calls: readonly string[];
  readonly notPlayed: readonly string[];
}

/** The pull requests the squash commits of these subjects came from, each once, in their order. */
export function numbersOf(subjects: readonly string[]): readonly number[] {
  return [
    ...new Set(
      subjects.flatMap((subject) => {
        const number = SQUASHED.exec(subject)?.[1];

        return number === undefined ? [] : [Number(number)];
      }),
    ),
  ];
}

/** The classifier's reason on a head it called the owner's once: its `external_id` opens with the tier. */
function flaggedBy(runs: readonly ApiGateRun[]): string | null {
  const human = runs.find(
    ({ name, app, external_id }) =>
      name === TIER_CHECK &&
      app?.slug === ACTIONS_APP &&
      external_id?.startsWith("human ") === true,
  );

  return human === undefined ? null : (human.output?.summary ?? "it gave no reason");
}

async function shippedPull(gh: Gh, number: number): Promise<Shipped> {
  // SAFETY: `GET /repos/{repo}/pulls/{n}` returns a pull request, whose documented shape holds the fields of ApiShipped.
  const pull = JSON.parse(await gh(["api", `repos/{owner}/{repo}/pulls/${number}`])) as ApiShipped;

  // SAFETY: `--paginate --slurp` wraps each page of the documented `{total_count, check_runs}` in one array.
  const pages = JSON.parse(
    await gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/{owner}/{repo}/commits/${pull.head.sha}/check-runs?per_page=100`,
    ]),
  ) as { readonly check_runs: readonly ApiGateRun[] }[];

  const runs = pages.flatMap((page) => page.check_runs);

  return {
    number,
    title: pull.title,
    url: pull.html_url,
    approved: pull.labels.some(({ name }) => name === APPROVED_LABEL) || approvedOnBrief(runs),
    flagged: flaggedBy(runs),
    calls: ownersCallsOf(pull.body),
    notPlayed: await unplayedIn(gh, "{owner}/{repo}", pull),
  };
}

/** Each pull request of `subjects`, read on GitHub. */
export async function shippedPulls(
  gh: Gh,
  subjects: readonly string[],
): Promise<readonly Shipped[]> {
  return await Promise.all(numbersOf(subjects).map((number) => shippedPull(gh, number)));
}

const unplayedPoints = ({ notPlayed }: Shipped): readonly string[] =>
  notPlayed.map((what) => `Not played: ${quote(what)}`);

/** What a pull request that merged without the owner leaves for him to see. */
function openPoints(pull: Shipped): readonly string[] {
  return [
    ...(pull.flagged === null ? [] : [`The gate's classifier: ${quote(pull.flagged)}`]),
    ...pull.calls.map((call) => `Your call: ${quote(call)}`),
    ...unplayedPoints(pull),
  ];
}

interface Listed {
  readonly pull: Shipped;
  readonly points: readonly string[];
}

const linesOf = (listed: readonly Listed[]): readonly string[] =>
  listed.flatMap(({ pull, points }) => [
    `- [#${pull.number}](${pull.url}) ${quote(pull.title)}`,
    ...points.map((point) => `  - ${point}`),
  ]);

/**
 * The lines of the release's page that say what to look at first, then what else it ships. What he approved already,
 * he is not asked again: its parts no one saw run are folded under the rest.
 */
export function reviewOf(pulls: readonly Shipped[]): readonly string[] {
  const read = pulls.map((pull) => ({
    pull,
    points: pull.approved ? unplayedPoints(pull) : openPoints(pull),
  }));

  const open = read.filter(({ points }) => points.length > 0);
  const first = open.filter(({ pull }) => !pull.approved);
  const approved = open.filter(({ pull }) => pull.approved);

  const rest = read.flatMap(({ pull, points }) =>
    points.length === 0
      ? [`[#${pull.number}](${pull.url})${pull.approved ? " (approved)" : ""}`]
      : [],
  );

  return [
    `## Look at first (${first.length})`,
    "",
    ...(first.length === 0
      ? [
          `Nothing: of the ${pulls.length} pull request(s) it ships, none that merged without you left you anything to see.`,
        ]
      : linesOf(first)),
    ...(approved.length === 0
      ? []
      : [
          "",
          `<details><summary>You approved these, with a part no one has seen run since (${approved.length})</summary>`,
          "",
          ...linesOf(approved),
          "",
          "</details>",
        ]),
    ...(open.length === 0 || rest.length === 0
      ? []
      : ["", `Also shipped, with nothing left to see: ${rest.join(", ")}.`]),
  ];
}
