#!/usr/bin/env bun

/**
 * The owner's brief: one issue from `github-actions[bot]` lists what waits on him and what merged without him, so he
 * looks once a day instead of once per pull request. `owner-brief.yml` runs this from `dev`, each time CI, the
 * review or the owner gate ends and on a schedule, first with `--settle`, then without:
 *
 *   bun ./scripts/ci/owner-brief.ts --repo <owner/name> --owner <login> --base <branch> --hours <h,h> --tz <zone> [--settle | --now]
 *
 * GitHub serves a schedule when it can, so no run is counted on at the owner's hour. With `--settle` it prints
 * `post=true` once his hour passed with no brief since (`due`), whichever run comes first, that evening or the next
 * morning. Before his hour, a pull request that waits on his label keeps the run waiting until then, `MAX_WAIT_MS` at
 * most; past that, or with nothing that waits, it prints `post=false` and leaves the brief to a later run.
 *
 * Without it, it reads GitHub again and posts, unless a brief already came since his hour. With `--now`, which he asks
 * for, it posts then too, once a pull request the newest brief does not list waits on his label. The brief lists:
 *
 * - each ready pull request against the base labelled `tier:human`, without `human-approved` or `needs-human`,
 *   whose newest `test` and `review` runs are green, whose `owner-gate` has ended on its head and whose review
 *   threads are all resolved: its link, its head commit, the reason the gate gave (the `Tier human` notice of its
 *   run), each choice its body leaves to him (`ownersCallsOf`) and its diagrams (`diagramsOf`);
 * - each pull request merged into the base since the previous brief without his approval, by label or on a brief, nor
 *   his own merge of a Renovate `major`, with each such choice of its body.
 *
 * His open issues that no `ready` or `in-progress` label moves yet are a count, which no comment starts. A brief with
 * nothing to list is not posted. A posted brief mentions him once, says how his comment approves the pull requests
 * (`owner-decision.ts`), and closes the previous one. Each item ends with a marker,
 * `<!-- brief:<kind> <number> [<sha>] -->`, which `itemsOf` reads back. Nothing of a pull request's code runs:
 * everything is read through GitHub's REST API, and the titles are quoted so none mentions.
 */

import { $ } from "bun";

import {
  type ApiBriefIssue,
  type ApiCheckRun,
  type ApiCheckRunPage,
  type ApiComment,
  BRIEF_LABEL,
  type Gh,
  listsPull,
  newestOf,
  pagesOf,
  previousBriefOf,
  reviewStateOf,
  waitsOnLabel,
} from "./owner-mention.ts";

/**
 * The first words of an owner's comment on a brief that accept it (`owner-decision.ts`): the brief prints them, so he
 * need not guess them in a language not his own.
 */
export const ACCEPT: readonly string[] = ["ok", "oui", "yes"];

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
  readonly body: string | null;
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
  readonly labels: readonly { readonly name: string }[];
}

/** An issue as `GET /repos/{repo}/issues` returns it, the fields read here. */
export interface ApiIssue {
  readonly number: number;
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
  /** The choices an agent made in his place, which his approval accepts: no later page shows them. */
  readonly calls: readonly string[];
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
  /** The choices an agent made in his place, which the pull request's body leaves to him. */
  readonly calls: readonly string[];
}

export interface Brief {
  readonly waiting: readonly Waiting[];
  readonly merged: readonly Merged[];
  /** The owner's open issues that wait on his `ready`: a count, which no comment starts. */
  readonly unready: number;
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

/** A fenced block, a diagram or an example: what it shows is no statement of the body. */
const FENCED = /^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1[ \t]*\r?$/gmu;

const linesOf = (body: string | null): string[] =>
  (body ?? "")
    .replaceAll(FENCED, "")
    .split(/\r?\n/u)
    .map((line) => line.trim());

const OWNERS_CALL = /^(?:[-*]\s+)?(?:\*\*)?Owner['’]s call:?(?:\*\*)?:?\s+(.+)$/u;

const NOT_PLAYED = /\bNot played(?: here)?(?:\*\*)?:(?:\*\*)?\s+([^|]+)/iu;

/** The choices an agent made in the owner's place, each on its line of the body: `Owner's call: <the choice>`. */
export function ownersCallsOf(body: string | null): string[] {
  return linesOf(body).flatMap((line) => OWNERS_CALL.exec(line)?.[1] ?? []);
}

/** The `Not played: <what>` lines of a text, each by its `<what>`. */
const partsNamedIn = (text: string | null): string[] =>
  linesOf(text)
    .filter((line) => !line.startsWith("|"))
    .flatMap((line) => NOT_PLAYED.exec(line)?.[1]?.trim() ?? []);

/** What the body says no one saw run: `Not played: <what>`, or that it says so in a form this does not read. */
export function notPlayedOf(body: string | null): string[] {
  const named = partsNamedIn(body);

  return named.length === 0 && linesOf(body).some((line) => /\bnot played\b/iu.test(line))
    ? ["what its page names under Proof"]
    : named;
}

/** A line of a comment that says a part was seen since, with the run that shows it: `Played: <link>`. */
const PLAYED = /^[-*\s]*Played\**:.*https:\/\//u;

/** The accounts that write to the repository, as GitHub names them on a comment. */
const WRITERS = ["OWNER", "COLLABORATOR"];

/** GitHub gives an app none of these names. One comments here only where the owner installed it, his agents' bot too. */
const byWriter = ({ user, author_association }: ApiComment): boolean =>
  WRITERS.includes(author_association ?? "") || user?.login.endsWith("[bot]") === true;

/**
 * What no one has seen run yet. The newest comment with a `Played: <link>` line takes the body's place: a part still
 * unseen is a `Not played: <what>` line of that comment.
 */
export function unplayedOf(body: string | null, comments: readonly ApiComment[]): string[] {
  const played = comments.findLast(
    (comment) => byWriter(comment) && linesOf(comment.body).some((line) => PLAYED.test(line)),
  );

  return played === undefined ? notPlayedOf(body) : partsNamedIn(played.body);
}

/** `unplayedOf` a pull request on GitHub. Its comments are read only when its body names a part. */
export async function unplayedIn(
  gh: Gh,
  repo: string,
  pull: { readonly number: number; readonly body: string | null },
): Promise<string[]> {
  if (notPlayedOf(pull.body).length === 0) return [];

  const comments = await pagesOf<ApiComment[]>(
    gh,
    `repos/${repo}/issues/${pull.number}/comments?per_page=100`,
  );

  return unplayedOf(pull.body, comments.flat());
}

/**
 * The labels of a merged pull request the owner took part in: his approval, by hand or by his comment on a brief, which
 * a push takes off, or a Renovate major, which nothing arms and he merges himself.
 */
const OWNERS_MERGE = ["human-approved", "brief-approved", "major"];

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
            calls: ownersCallsOf(pull.body),
          },
        ]
      : [],
  );
}

/** The labels that already move an issue: it no longer waits on the owner's `ready`. */
const MOVING = ["ready", "in-progress", BRIEF_LABEL];

/** The open issues of the owner that wait on his `ready`, pull requests aside. */
export function unreadyOf(issues: readonly ApiIssue[]): ApiIssue[] {
  return issues.filter(
    (issue) =>
      issue.pull_request === undefined &&
      issue.state === "open" &&
      !namesOf(issue.labels).some((name) => MOVING.includes(name)),
  );
}

const DAY_S = 24 * 60 * 60;

/** The owner's hours and his time zone, at which his brief is due. */
export interface BriefHours {
  readonly hours: readonly number[];
  readonly tz: string;
}

/** The date of a moment in a time zone, as `YYYY-MM-DD`, and its hour, minute and second there. */
interface Local {
  readonly date: string;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** `now` in the time zone. */
function localOf(now: Date, tz: string): Local {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );

  return {
    date: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    hour: Number(parts["hour"]),
    minute: Number(parts["minute"]),
    second: Number(parts["second"]),
  };
}

/** `date` and `hour` as a text that sorts by time. */
const slotOf = (date: string, hour: number): string => `${date} ${String(hour).padStart(2, "0")}`;

/** The owner's last hour at `now`: today's, or yesterday's last one before today's first. */
function lastHourOf(now: Date, { hours, tz }: BriefHours): string {
  const local = localOf(now, tz);
  const past = hours.filter((hour) => hour <= local.hour);

  if (past.length > 0) return slotOf(local.date, Math.max(...past));

  const yesterday = new Date(`${local.date}T00:00:00Z`);

  yesterday.setUTCDate(yesterday.getUTCDate() - 1);

  return slotOf(yesterday.toISOString().slice(0, 10), Math.max(...hours));
}

/**
 * Whether a brief is due: none came since the owner's last hour. A run that comes late still finds it due, hours after
 * or the next morning, so a day GitHub serves no run in time loses no brief.
 */
export function due(
  now: Date,
  hours: readonly number[],
  tz: string,
  previous: Date | null,
): boolean {
  if (previous === null) return true;

  const came = localOf(previous, tz);

  return slotOf(came.date, came.hour) < lastHourOf(now, { hours, tz });
}

/** How long from `now` to the owner's next hour. */
export function untilNextHour(now: Date, { hours, tz }: BriefHours): number {
  const local = localOf(now, tz);
  const seconds = (local.hour * 60 + local.minute) * 60 + local.second;
  const waits = hours.map((hour) => (hour * 3600 - seconds + DAY_S) % DAY_S || DAY_S);

  return Math.min(...waits) * 1000;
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
 * item's marker, and a line break ends nothing. Past `max` characters it is cut.
 */
export function quote(text: string, max = MAX_QUOTE): string {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  const cut = line.length > max ? `${line.slice(0, max)}…` : line;

  return cut.replaceAll("&", "&amp;").replaceAll("@", "&#64;").replaceAll("<", "&lt;");
}

/** A fence longer than any run of backticks in the diagram, so no line of it closes the block. */
function fenceOf(diagram: string): string {
  const longest = Math.max(0, ...[...diagram.matchAll(/`+/gu)].map((run) => run[0].length));

  return "`".repeat(Math.max(3, longest + 1));
}

const short = (sha: string): string => sha.slice(0, 7);

const callsIn = (calls: readonly string[], indent = ""): string[] =>
  calls.map((call) => `${indent}- Your call: ${quote(call)}`);

const words = (list: readonly string[]): string => list.map((word) => `\`${word}\``).join(", ");

export function isEmpty(listed: Brief): boolean {
  return listed.waiting.length === 0 && listed.merged.length === 0;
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
      `Comment ${words(ACCEPT)} on this brief: it approves each pull request below at the head it shows. Name one to leave it waiting: \`${ACCEPT[0]} #123\`.`,
    );

    for (const pull of listed.waiting) {
      lines.push(
        "",
        `### [#${pull.number}](${pull.url}) ${quote(pull.title)}`,
        "",
        `Head \`${short(pull.head)}\`. ${pull.reason === null ? "The gate gave no reason." : `Gate: ${quote(pull.reason)}`}`,
        "",
        ...(pull.calls.length === 0 ? [] : [...callsIn(pull.calls), ""]),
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
        ...callsIn(pull.calls, "  "),
      );
    }
  }

  if (listed.unready > 0) {
    lines.push(
      "",
      `Your open issues that wait on \`ready\`: ${listed.unready}. No comment here starts them.`,
    );
  }

  const body = lines.join("\n");

  return diagrams && body.length > MAX_BODY ? render(listed, owner, since, false) : body;
}

async function json<T>(gh: Gh, path: string): Promise<T> {
  // SAFETY: the caller names as `T` the shape GitHub's REST API documents for `path`.
  return JSON.parse(await gh(["api", path])) as T;
}

/** The closed pull requests against the base updated after `since`, newest first, page by page. */
export async function closedSince(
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

async function openPulls(gh: Gh, repo: string, base: string): Promise<ApiOpenPull[]> {
  return (
    await pagesOf<ApiOpenPull[]>(gh, `repos/${repo}/pulls?state=open&base=${base}&per_page=100`)
  ).flat();
}

/** The open pull requests that wait on the owner's label at their head, open review threads aside, with its checks. */
async function waitingPulls(
  gh: Gh,
  repo: string,
  open: readonly ApiOpenPull[],
): Promise<{ readonly pull: ApiOpenPull; readonly runs: readonly ApiCheckRun[] }[]> {
  const waiting: { pull: ApiOpenPull; runs: ApiCheckRun[] }[] = [];

  for (const pull of open) {
    if (pull.draft || !namesOf(pull.labels).includes("tier:human")) continue;

    const runs = (
      await pagesOf<ApiCheckRunPage>(
        gh,
        `repos/${repo}/commits/${pull.head.sha}/check-runs?filter=all&per_page=100`,
      )
    ).flatMap((page) => page.check_runs);

    if (waitsOnLabel(pull, runs)) waiting.push({ pull, runs });
  }

  return waiting;
}

/** What the brief lists now, read from GitHub. */
export async function gather(
  gh: Gh,
  repo: string,
  owner: string,
  base: string,
  since: Date,
): Promise<Brief> {
  const open = await openPulls(gh, repo, base);
  const waiting: Waiting[] = [];

  for (const { pull, runs } of await waitingPulls(gh, repo, open)) {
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
      calls: ownersCallsOf(pull.body),
      diagrams: diagramsOf(pull.body),
    });
  }

  const merged = mergedSince(await closedSince(gh, repo, base, since), since);

  const issues = (
    await pagesOf<ApiIssue[]>(gh, `repos/${repo}/issues?state=open&creator=${owner}&per_page=100`)
  ).flat();

  return { waiting, merged, unready: unreadyOf(issues).length };
}

/** A day back, when no brief was ever posted. */
const FIRST_SINCE_MS = 24 * 60 * 60 * 1000;

/** Whether a brief is due now, `previous` being the newest one posted. */
function dueAfter(previous: ApiBriefIssue | null, args: Args, now: Date): boolean {
  return due(now, args.hours, args.tz, previous === null ? null : new Date(previous.created_at));
}

/**
 * The longest a run waits for the owner's hour: GitHub ends a job after 6 hours. A pull request that waits earlier in
 * the day is left to a later run, which finds the brief due whenever it comes.
 */
export const MAX_WAIT_MS = 5.5 * 60 * 60 * 1000;

/**
 * Whether a brief is to post now. A pull request that waits on the owner's label has the run wait for his hour, so his
 * brief comes at that hour without a run GitHub would have to serve then. One whose review threads are still open
 * counts too: `brief` reads them again and leaves it out when one still is.
 */
export async function settle(
  gh: Gh,
  args: Args,
  now: Date,
  sleep: (ms: number) => Promise<void>,
): Promise<{ readonly post: boolean; readonly why: string }> {
  if (dueAfter(await previousBriefOf(gh, args.repo), args, now)) {
    return { post: true, why: "no brief since the owner's last hour" };
  }

  const wait = untilNextHour(now, args);

  if (wait > MAX_WAIT_MS) return { post: false, why: "the owner's hour is too far to wait for" };

  const waiting = await waitingPulls(gh, args.repo, await openPulls(gh, args.repo, args.base));

  if (waiting.length === 0) return { post: false, why: `nothing waits on ${args.owner}'s label` };

  await sleep(wait);

  return {
    post: true,
    why: `the owner's hour, with ${waiting.map(({ pull }) => `#${pull.number}`).join(", ")}`,
  };
}

/** Posts the brief when it lists something the owner has to see now, closes the previous one, and says what it did. */
export async function brief(gh: Gh, args: Args, now: Date): Promise<string> {
  const previous = await previousBriefOf(gh, args.repo);
  const isDue = dueAfter(previous, args, now);

  // Two runs that found the brief due reach this one after the other: the second finds it posted.
  if (!isDue && !args.now) return "a brief came since the owner's last hour: no brief";

  const since =
    previous === null ? new Date(now.getTime() - FIRST_SINCE_MS) : new Date(previous.created_at);

  const listed = await gather(gh, args.repo, args.owner, args.base, since);

  if (isEmpty(listed)) return `nothing to list since ${since.toISOString()}: no brief`;

  // Before the owner's hour a brief is asked for his approval: with nothing that waits on it, it would only notify him.
  if (!isDue && listed.waiting.length === 0) return `nothing waits on ${args.owner}: no brief`;

  // The newest brief that lists every one at its head is enough, closed too: he left there what still waits.
  if (
    !isDue &&
    previous !== null &&
    listed.waiting.every(({ number, head }) => listsPull(previous, number, head))
  ) {
    return `every pull request that waits is in #${previous.number} already: no brief`;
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

  return `posted #${created.number}: ${listed.waiting.length} waiting, ${listed.merged.length} merged, ${listed.unready} issues that wait on ready`;
}

export interface Args {
  readonly repo: string;
  readonly owner: string;
  readonly base: string;
  readonly hours: readonly number[];
  readonly tz: string;
  /** Say whether a brief is to post, after a wait for the owner's hour, instead of posting it. */
  readonly settle: boolean;
  /** The owner asked for a brief now: post it before his hour too. */
  readonly now: boolean;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, owner, f3, base, f4, hours, f5, tz, ...extra] = args;
  const [mode] = extra;

  if (
    f1 !== "--repo" ||
    f2 !== "--owner" ||
    f3 !== "--base" ||
    f4 !== "--hours" ||
    f5 !== "--tz" ||
    extra.length > 1 ||
    (mode !== undefined && mode !== "--settle" && mode !== "--now")
  ) {
    return null;
  }

  if (repo === undefined || owner === undefined || base === undefined) return null;

  const parsed = parseHours(hours, tz);

  return parsed === null
    ? null
    : { repo, owner, base, ...parsed, settle: mode === "--settle", now: mode === "--now" };
}

function validZone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

/** `--hours <h,h> --tz <zone>` as the brief reads them: hours of a day, in a zone `Intl` knows. */
export function parseHours(hours: string | undefined, tz: string | undefined): BriefHours | null {
  if (hours === undefined || tz === undefined || !validZone(tz)) return null;

  if (!/^\d{1,2}(,\d{1,2})*$/u.test(hours)) return null;

  const list = hours.split(",").map(Number);

  return list.some((hour) => hour > 23) ? null : { hours: list, tz };
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-brief.ts --repo <owner/name> --owner <login> --base <branch> --hours <h,h> --tz <zone> [--settle | --now]",
    );
    process.exit(2);
  }

  if (parsed.settle) {
    const { post, why } = await settle(ghCli, parsed, new Date(), async (ms) => {
      await Bun.sleep(ms);
    });

    // The workflow keeps stdout as the step's output.
    console.error(`owner-brief: ${why}`);
    console.log(`post=${post}`);
  } else {
    console.log(`owner-brief: ${await brief(ghCli, parsed, new Date())}`);
  }
}
