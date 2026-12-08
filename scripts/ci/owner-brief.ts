#!/usr/bin/env bun

/**
 * The owner's brief: at the hours he chose, one issue from `github-actions[bot]` lists what waits on him and what
 * merged without him, so he looks once per brief instead of once per pull request. `owner-brief.yml` runs this
 * twice an hour, from `dev`:
 *
 *   bun ./scripts/ci/owner-brief.ts --repo <owner/name> --owner <login> --base <branch> --hours <h,h> --tz <zone> [--now]
 *
 * A run posts only when the hour in the owner's time zone is one of `--hours` and no brief was posted since that
 * hour began, so a delayed or repeated schedule posts once. With `--now` it posts at any hour, once a pull request
 * waits on his label: a batch of pull requests that are ready together gets one brief, and one comment of his, as
 * soon as it is ready. The brief lists:
 *
 * - each ready pull request against the base labelled `tier:human`, without `human-approved` or `needs-human`,
 *   whose newest `test` and `review` runs are green, whose `owner-gate` has ended on its head and whose review
 *   threads are all resolved: its link, its head commit, the reason the gate gave (the `Tier human` notice of its
 *   run) and the diagrams of its body (`diagramsOf`);
 * - each pull request merged into the base since the previous brief without his `human-approved` label, nor his
 *   own merge of a Renovate `major`;
 * - each open issue he wrote labelled `proposed` that no `ready` or `in-progress` label moves yet: the issues an
 *   agent proposes he start, at most `MAX_STARTS` of which one comment starts; his other open issues are a count;
 * - each ready pull request against the base labelled `exploratory` without `merge-report`: a report
 *   `report-hold.ts` holds for him to read, comment and close, which no comment of his on the brief approves.
 *
 * A brief with nothing to list is not posted. A posted brief mentions him once, says how his comments decide it
 * (`owner-decision.ts`): one word approves the pull requests, another starts the issues. It closes the previous
 * one. Each
 * item ends with a marker, `<!-- brief:<kind> <number> [<sha>] -->`, which `itemsOf` reads back. Nothing of a pull
 * request's code runs: everything is read through GitHub's REST API, and the titles are quoted so none mentions.
 */

import { $ } from "bun";

import {
  type ApiCheckRun,
  type ApiCheckRunPage,
  BRIEF_LABEL,
  type Gh,
  hourBeganOf,
  localOf,
  newestOf,
  pagesOf,
  parseHours,
  previousBriefOf,
  RELEASE_LABEL,
  REPORT_LABEL,
  reviewStateOf,
  waitsOnLabel,
} from "./owner-mention.ts";

/**
 * The first words of an owner's comment on a brief that accept it (`owner-decision.ts`): the brief prints them, so he
 * need not guess them in a language not his own.
 */
export const ACCEPT: readonly string[] = ["ok", "oui", "yes"];

/** The first words of an owner's comment on a brief that start its proposed issues, and approve no pull request. */
export const START: readonly string[] = ["go", "lance"];

/** The label of an issue an agent proposes the owner start: his brief lists it, his `go` starts it. */
export const PROPOSED_LABEL = "proposed";

/** The most issues one comment starts: past it, `owner-decision.ts` starts none. */
export const MAX_STARTS = 2;

/** GitHub refuses an issue body past 65536 characters: past this, the brief drops its diagrams. */
export const MAX_BODY = 60_000;

/** An open pull request as `GET /repos/{repo}/pulls` returns it, the fields read here. */
export interface ApiOpenPull {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly draft: boolean;
  readonly body: string | null;
  readonly head: { readonly sha: string };
  readonly labels: readonly { readonly name: string }[];
}

/** A closed pull request as `GET /repos/{repo}/pulls?state=closed` returns it, the fields read here. */
export interface ApiClosedPull {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly updated_at: string;
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
  readonly labels: readonly { readonly name: string }[];
}

/** An issue as `GET /repos/{repo}/issues` returns it, the fields read here. */
export interface ApiIssue {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly state: string;
  readonly created_at: string;
  readonly labels: readonly { readonly name: string }[];
  readonly user: { readonly login: string } | null;
  /** Present when the issue is a pull request. */
  readonly pull_request?: unknown;
}

/** An annotation as `GET /repos/{repo}/check-runs/{id}/annotations` returns it, the fields read here. */
export interface ApiAnnotation {
  readonly title: string | null;
  readonly message: string;
}

/** A pull request that waits on the owner's label alone, as the brief lists it. */
export interface Waiting {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly head: string;
  readonly reason: string | null;
  readonly diagrams: readonly Diagram[];
}

/** A Mermaid diagram of a pull request's body, with its `**Before**` or `**After**` label when it has one. */
export interface Diagram {
  readonly label: "Before" | "After" | null;
  readonly text: string;
}

export interface Merged {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly sha: string;
}

export interface Unready {
  readonly number: number;
  readonly title: string;
  readonly url: string;
}

/** A pull request held as a report, for the owner to read. */
export interface Report {
  readonly number: number;
  readonly title: string;
  readonly url: string;
}

export interface Brief {
  readonly waiting: readonly Waiting[];
  readonly merged: readonly Merged[];
  readonly proposed: readonly Unready[];
  /** The owner's other open issues that wait on his `ready`: a count, which no comment starts. */
  readonly others: number;
  readonly reports: readonly Report[];
}

const namesOf = (labels: readonly { readonly name: string }[]): string[] =>
  labels.map((label) => label.name);

/** The newest run of GitHub Actions named `owner-gate`, whose annotations carry the gate's reason. */
export function gateRunOf(runs: readonly ApiCheckRun[]): ApiCheckRun | null {
  return newestOf("owner-gate", runs);
}

/** The reason of the owner gate's `Tier human` notice, `null` when its run gave none. */
export function reasonOf(annotations: readonly ApiAnnotation[]): string | null {
  return annotations.find((annotation) => annotation.title === "Tier human")?.message ?? null;
}

/** Each Mermaid block of a body, with the label of the paragraph before it: `**Before**`, `**After**` or none. */
function blocksOf(body: string): Diagram[] {
  const blocks =
    /(?:^(\*\*(Before|After)\*\*)[^\n]*\n+)?^```mermaid[ \t]*\n([\s\S]*?)^```[ \t]*$/gmu;

  return [...body.replaceAll("\r\n", "\n").matchAll(blocks)].flatMap((match) => {
    const text = match[3]?.trimEnd() ?? "";

    // SAFETY: the pattern's second group is one of the two labels, or absent.
    const label = (match[2] ?? null) as Diagram["label"];

    return text === "" ? [] : [{ label, text }];
  });
}

/**
 * The diagrams the brief shows of a pull request's body. The `pr` skill writes a moved flow as a `**Before**`
 * diagram then an `**After**` one: the brief shows both. Any other body shows its first diagram, if it has one.
 */
export function diagramsOf(body: string | null): Diagram[] {
  const blocks = blocksOf(body ?? "");
  const [first] = blocks;

  if (first === undefined) return [];

  if (first.label === "Before") {
    const after = blocks.find((block) => block.label === "After");

    return after === undefined ? [first] : [first, after];
  }

  return [first];
}

/**
 * The labels of a merged pull request the owner took part in: his approval, or a Renovate major, which nothing
 * arms and he merges himself.
 */
const OWNERS_MERGE = ["human-approved", "major"];

/** The pull requests merged into the base after `since` that the owner neither approved nor merged. */
export function mergedSince(pulls: readonly ApiClosedPull[], since: Date): Merged[] {
  return pulls.flatMap((pull) =>
    pull.merged_at !== null &&
    new Date(pull.merged_at) > since &&
    !namesOf(pull.labels).some((name) => OWNERS_MERGE.includes(name))
      ? [
          {
            number: pull.number,
            title: pull.title,
            url: pull.html_url,
            sha: pull.merge_commit_sha ?? "",
          },
        ]
      : [],
  );
}

/** The labels that already move an issue: it no longer waits on the owner's `ready`. */
const MOVING = ["ready", "in-progress", BRIEF_LABEL];

/** The open issues of the owner that wait on his `ready`, pull requests aside. */
export function unreadyOf(issues: readonly ApiIssue[]): Unready[] {
  return issues.flatMap((issue) =>
    issue.pull_request === undefined &&
    issue.state === "open" &&
    !namesOf(issue.labels).some((name) => MOVING.includes(name))
      ? [{ number: issue.number, title: issue.title, url: issue.html_url }]
      : [],
  );
}

/** The issues of the owner proposed to start: those that wait on his `ready`, labelled `proposed`. */
export function proposedOf(issues: readonly ApiIssue[]): Unready[] {
  return unreadyOf(issues.filter((issue) => namesOf(issue.labels).includes(PROPOSED_LABEL)));
}

/** The ready pull requests held as reports: labelled `exploratory`, without the owner's `merge-report`. */
export function reportsOf(pulls: readonly ApiOpenPull[]): Report[] {
  return pulls.flatMap((pull) => {
    const names = namesOf(pull.labels);

    return !pull.draft && names.includes(REPORT_LABEL) && !names.includes(RELEASE_LABEL)
      ? [{ number: pull.number, title: pull.title, url: pull.html_url }]
      : [];
  });
}

/** Whether a brief is due: the owner's hour is one of `hours`, and the previous brief came before it began. */
export function due(
  now: Date,
  hours: readonly number[],
  tz: string,
  previous: Date | null,
): boolean {
  if (!hours.includes(localOf(now, tz).hour)) return false;

  return previous === null || previous < hourBeganOf(now, tz);
}

/** The brief's title, from the owner's date and hour. */
export function titleOf(now: Date, tz: string): string {
  const local = localOf(now, tz);

  return `Brief ${local.date} ${String(local.hour).padStart(2, "0")}:00`;
}

/** The longest title or reason the brief quotes: GitHub caps a title at 256 characters, a reason has no cap. */
const MAX_QUOTE = 300;

/**
 * A title or reason from GitHub, quoted so that an `@` mentions nobody, a `<` opens no comment that could read as an
 * item's marker, and a line break ends nothing.
 */
function quote(text: string): string {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  const cut = line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE)}…` : line;

  return cut.replaceAll("&", "&amp;").replaceAll("@", "&#64;").replaceAll("<", "&lt;");
}

/** A fence longer than any run of backticks in the diagram, so no line of it closes the block. */
function fenceOf(diagram: string): string {
  const longest = Math.max(0, ...[...diagram.matchAll(/`+/gu)].map((run) => run[0].length));

  return "`".repeat(Math.max(3, longest + 1));
}

const short = (sha: string): string => sha.slice(0, 7);

const words = (list: readonly string[]): string => list.map((word) => `\`${word}\``).join(", ");

export function isEmpty(listed: Brief): boolean {
  return (
    listed.waiting.length === 0 &&
    listed.merged.length === 0 &&
    listed.proposed.length === 0 &&
    listed.reports.length === 0
  );
}

/** The brief's body: one mention, then each list, each item with its marker. */
export function render(listed: Brief, owner: string, since: Date, diagrams = true): string {
  const lines: string[] = [
    `@${owner} what waits on you, and what merged without you since ${since.toISOString()}.`,
  ];

  if (listed.waiting.length > 0) {
    lines.push(
      "",
      `## Ready to merge, waits on your \`human-approved\` (${listed.waiting.length})`,
      "",
      `Comment ${words(ACCEPT)} on this brief: it approves each pull request below at the head it shows, and starts no issue. Name one to leave it waiting: \`${ACCEPT[0]} #123\`.`,
    );

    for (const pull of listed.waiting) {
      lines.push(
        "",
        `### [#${pull.number}](${pull.url}) ${quote(pull.title)}`,
        "",
        `Head \`${short(pull.head)}\`. ${pull.reason === null ? "The gate gave no reason." : `Gate: ${quote(pull.reason)}`}`,
        "",
        `\`${ACCEPT[0]}\` approves it at \`${short(pull.head)}\`; \`#${pull.number}\` in your comment leaves it waiting.`,
      );

      for (const diagram of diagrams ? pull.diagrams : []) {
        const fence = fenceOf(diagram.text);

        if (diagram.label !== null) lines.push("", `**${diagram.label}**`);

        lines.push("", `${fence}mermaid`, diagram.text, fence);
      }

      lines.push("", `<!-- brief:pull ${pull.number} ${pull.head} -->`);
    }
  }

  if (listed.merged.length > 0) {
    lines.push("", `## Merged without you (${listed.merged.length})`, "");

    for (const pull of listed.merged) {
      lines.push(
        `- [#${pull.number}](${pull.url}) ${quote(pull.title)}, \`${short(pull.sha)}\` <!-- brief:merged ${pull.number} ${pull.sha} -->`,
      );
    }
  }

  if (listed.proposed.length > 0) {
    lines.push(
      "",
      `## Issues proposed to start (${listed.proposed.length})`,
      "",
      listed.proposed.length > MAX_STARTS
        ? `More than ${MAX_STARTS} are proposed: a comment starts at most ${MAX_STARTS}, so ${words(START)} starts none. Name the ones to leave until ${MAX_STARTS} remain: \`${START[0]} #123\`.`
        : `Comment ${words(START)} on this brief, apart from your \`${ACCEPT[0]}\`: it labels each issue below \`ready\`, which starts a session on it. Name one to leave it: \`${START[0]} #123\`.`,
      "",
    );

    for (const issue of listed.proposed) {
      lines.push(
        `- [#${issue.number}](${issue.url}) ${quote(issue.title)} <!-- brief:issue ${issue.number} -->`,
      );
    }
  }

  if (listed.reports.length > 0) {
    lines.push("", `## Reports to read (${listed.reports.length})`, "");

    for (const pull of listed.reports) {
      lines.push(
        `- [#${pull.number}](${pull.url}) ${quote(pull.title)}: read it, then comment on it and close it; no comment here approves it, your \`${RELEASE_LABEL}\` label lands it. <!-- brief:report ${pull.number} -->`,
      );
    }
  }

  if (listed.others > 0) {
    lines.push(
      "",
      `Your other open issues that wait on \`ready\`: ${listed.others}. No comment here starts them.`,
    );
  }

  const body = lines.join("\n");

  return diagrams && body.length > MAX_BODY ? render(listed, owner, since, false) : body;
}

export interface Item {
  readonly kind: "pull" | "merged" | "issue";
  readonly number: number;
  readonly sha: string | null;
}

/** The items a brief's body lists, read back from their markers: a diagram's text is no marker. */
export function itemsOf(body: string): Item[] {
  const outside = body.replaceAll(/^(`{3,})mermaid\n[\s\S]*?^\1$/gmu, "");

  return [...outside.matchAll(/<!-- brief:(pull|merged|issue) (\d+)(?: ([0-9a-f]*))? -->/gu)].map(
    (match) => ({
      // SAFETY: the pattern's first group is one of the three kinds.
      kind: match[1] as Item["kind"],
      number: Number(match[2]),
      sha: match[3] ?? null,
    }),
  );
}

async function json<T>(gh: Gh, path: string): Promise<T> {
  // SAFETY: the caller names as `T` the shape GitHub's REST API documents for `path`.
  return JSON.parse(await gh(["api", path])) as T;
}

/** The closed pull requests against the base updated after `since`, newest first, page by page. */
async function closedSince(
  gh: Gh,
  repo: string,
  base: string,
  since: Date,
): Promise<ApiClosedPull[]> {
  const pulls: ApiClosedPull[] = [];

  for (let page = 1; ; page += 1) {
    const batch = await json<ApiClosedPull[]>(
      gh,
      `repos/${repo}/pulls?state=closed&base=${base}&sort=updated&direction=desc&per_page=100&page=${page}`,
    );

    pulls.push(...batch);

    const last = batch.at(-1);

    if (batch.length < 100 || last === undefined || new Date(last.updated_at) <= since)
      return pulls;
  }
}

/** What the brief lists now, read from GitHub. */
export async function gather(
  gh: Gh,
  repo: string,
  owner: string,
  base: string,
  since: Date,
): Promise<Brief> {
  const open = (
    await pagesOf<ApiOpenPull[]>(gh, `repos/${repo}/pulls?state=open&base=${base}&per_page=100`)
  ).flat();

  const waiting: Waiting[] = [];

  for (const pull of open) {
    if (pull.draft || !namesOf(pull.labels).includes("tier:human")) continue;

    const runs = (
      await pagesOf<ApiCheckRunPage>(
        gh,
        `repos/${repo}/commits/${pull.head.sha}/check-runs?filter=all&per_page=100`,
      )
    ).flatMap((page) => page.check_runs);

    if (!waitsOnLabel(pull, runs)) continue;

    // Not ready to merge: GitHub merges it only once each thread is resolved, whatever his label says.
    if ((await reviewStateOf(gh, repo, pull.number)).threads > 0) continue;

    const gate = gateRunOf(runs);

    const annotations =
      gate === null
        ? []
        : await json<ApiAnnotation[]>(
            gh,
            `repos/${repo}/check-runs/${gate.id}/annotations?per_page=100`,
          );

    waiting.push({
      number: pull.number,
      title: pull.title,
      url: pull.html_url,
      head: pull.head.sha,
      reason: reasonOf(annotations),
      diagrams: diagramsOf(pull.body),
    });
  }

  const reports = reportsOf(open);

  const merged = mergedSince(await closedSince(gh, repo, base, since), since);

  const issues = (
    await pagesOf<ApiIssue[]>(gh, `repos/${repo}/issues?state=open&creator=${owner}&per_page=100`)
  ).flat();

  const proposed = proposedOf(issues);

  return {
    waiting,
    merged,
    proposed,
    others: unreadyOf(issues).length - proposed.length,
    reports,
  };
}

/** A day back, when no brief was ever posted. */
const FIRST_SINCE_MS = 24 * 60 * 60 * 1000;

/** Posts the brief when it is due and lists something, closes the previous one, and says what it did. */
export async function brief(gh: Gh, args: Args, now: Date): Promise<string> {
  const previous = await previousBriefOf(gh, args.repo);
  const previousAt = previous === null ? null : new Date(previous.created_at);

  const isDue = due(now, args.hours, args.tz, previousAt);

  if (!isDue && !args.now) {
    return `not due: ${titleOf(now, args.tz)} (${args.tz}), hours ${args.hours.join(",")}, previous ${previous?.created_at ?? "none"}`;
  }

  const since = previousAt ?? new Date(now.getTime() - FIRST_SINCE_MS);
  const listed = await gather(gh, args.repo, args.owner, args.base, since);

  if (isEmpty(listed)) return `nothing to list since ${since.toISOString()}: no brief`;

  // A brief asked off the owner's hours is for his approval: with nothing that waits on it, it would only notify him.
  // At one of his hours the brief is due whoever asked, and `now` never stops it.
  if (!isDue && listed.waiting.length === 0) return `nothing waits on ${args.owner}: no brief`;

  // Two agents can each ask for the batch they finished: a brief still open that lists every one at its head is enough.
  if (!isDue && previous !== null && previous.state === "open") {
    const there = itemsOf(previous.body ?? "");

    const shown = listed.waiting.every(({ number, head }) =>
      there.some((item) => item.kind === "pull" && item.number === number && item.sha === head),
    );

    if (shown) return `every pull request that waits is in #${previous.number} already: no brief`;
  }

  // SAFETY: `POST /repos/{repo}/issues` answers the created issue, whose `number` is a number.
  const created = JSON.parse(
    await gh([
      "api",
      "-X",
      "POST",
      `repos/${args.repo}/issues`,
      "-f",
      `title=${titleOf(now, args.tz)}`,
      "-f",
      `body=${render(listed, args.owner, since)}`,
      "-f",
      `labels[]=${BRIEF_LABEL}`,
    ]),
  ) as { number: number };

  if (previous !== null && previous.state === "open") {
    await gh([
      "api",
      "-X",
      "PATCH",
      `repos/${args.repo}/issues/${previous.number}`,
      "--silent",
      "-f",
      "state=closed",
    ]);
  }

  return `posted #${created.number}: ${listed.waiting.length} waiting, ${listed.merged.length} merged, ${listed.proposed.length} proposed, ${listed.others} other issues, ${listed.reports.length} reports`;
}

export interface Args {
  readonly repo: string;
  readonly owner: string;
  readonly base: string;
  readonly hours: readonly number[];
  readonly tz: string;
  /** Post at any hour, once a pull request waits on the owner's label. */
  readonly now: boolean;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, owner, f3, base, f4, hours, f5, tz, ...extra] = args;
  const now = extra.length === 1 && extra[0] === "--now";

  if (
    f1 !== "--repo" ||
    f2 !== "--owner" ||
    f3 !== "--base" ||
    f4 !== "--hours" ||
    f5 !== "--tz" ||
    (extra.length > 0 && !now)
  ) {
    return null;
  }

  if (repo === undefined || owner === undefined || base === undefined) return null;

  const parsed = parseHours(hours, tz);

  return parsed === null ? null : { repo, owner, base, ...parsed, now };
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-brief.ts --repo <owner/name> --owner <login> --base <branch> --hours <h,h> --tz <zone> [--now]",
    );
    process.exit(2);
  }

  console.log(`owner-brief: ${await brief(ghCli, parsed, new Date())}`);
}
