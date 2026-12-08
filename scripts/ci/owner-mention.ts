#!/usr/bin/env bun

/**
 * The one mention of the owner on a pull request that waits on him alone: his `human-approved` label, his Approve
 * review that GitHub requires of the code owner on someone else's change to a path of `CODEOWNERS`, or a merge
 * nothing armed; or on the answers of its author to the review threads still open. No check of the gate runs when
 * `test` or `review` turns green, so `owner-mention.yml` runs this each time CI, the review or the owner gate ends,
 * from `dev`:
 *
 *   bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch> [--brief on|off [--hours <h,h> --tz <zone>]]
 *
 * It reads every open pull request against the base, a Worker's like a session's, as GitHub's REST API returns
 * them, and decides here, never in a `--jq` filter. A ready one labelled `tier:human`, without `human-approved` or
 * `needs-human`, whose `test` and `review` of GitHub Actions on its head are green and whose `owner-gate` has
 * ended on that head, gets one comment. Each check is judged as GitHub's merge gate judges it: by its newest
 * workflow run, so a re-run of an older run that turns green does not hide a newer run that is red. So does a ready `tier:low` one, without `needs-human`,
 * whose `test`, `review` and `owner-gate` are green and whose auto-merge is not armed, such as a major update
 * Renovate leaves for the owner, and a `tier:human` one he labelled `human-approved` in that state: nothing else
 * would merge it, and nothing else would tell him. So does one GitHub holds for his review (`waitsOnReview`), once
 * its checks are green: his label does not lift that hold, and a mention of the label alone would hide it. A
 * release's, from a `release/` branch, waits on `scripts/release.ts` for its merge, never on his. The
 * comment carries `<!-- factory:owner-waits <head> -->`, or
 * `<!-- factory:owner-merge <head> -->` for a merge, `<!-- factory:owner-review <head> -->` for his review alone and
 * `<!-- factory:threads-open <head> -->` for open threads, so the label's mention does not stand for the others':
 * a check that runs again on the same head finds it and posts none. It comes from `github-actions[bot]`, which
 * notifies the owner; one under his own login, as the Worker and his sessions write, would not.
 *
 * With `--brief on --hours <h,h> --tz <zone>`, the owner's brief (`owner-brief.ts`) lists each pull request that
 * waits on his label, and this posts no mention for it; the mention of a merge nothing armed stays. Unless the brief
 * did not come: when no brief was posted since the start of the owner's last hour that has ended (`missedBrief`), the
 * label's mention comes back and says which brief is missing, so a pull request that waits on him never goes silent
 * while the brief does not run. `--brief off`, the default, mentions both.
 */

import { $ } from "bun";

export const BOT = "github-actions[bot]";

/** The app whose check runs count: a run another app reports under the same name does not. */
export const ACTIONS_APP = "github-actions";

/**
 * The check run `owner-decision.ts` adds on a pull request's head when the owner's comment on his brief approved
 * it there: the owner gate verifies the comment it names, and a push leaves it on a commit that is no longer the head.
 */
export const APPROVAL = "approved on the brief";

/**
 * The branch prefix of a release pull request, `RELEASE_BRANCH` of `scripts/release.ts`, which merges it itself once
 * it has checked what `dev` gained meanwhile: nothing arms it, and it never waits on the owner's merge. The workflow
 * checks out this file alone, so it cannot import it.
 */
export const RELEASE_BRANCH = "release/";

/** A pull request as `GET /repos/{repo}/pulls` returns it, the fields read here. */
export interface ApiPull {
  readonly number: number;
  readonly draft: boolean;
  readonly head: { readonly sha: string; readonly ref: string };
  readonly labels: readonly { readonly name: string }[];
  /** The armed auto-merge, `null` while none is. */
  readonly auto_merge: { readonly merge_method: string } | null;
  /** Who opened it. */
  readonly user: { readonly login: string } | null;
  /** The reviews GitHub still awaits: it requests the code owner's on a change to a path of `CODEOWNERS`. */
  readonly requested_reviewers: readonly { readonly login: string }[];
}

/** A check run as `GET /repos/{repo}/commits/{sha}/check-runs` returns it, the fields read here. */
export interface ApiCheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly app: { readonly slug: string } | null;
  /** When the run ended, `null` while it runs. */
  readonly completed_at?: string | null;
  /** The check suite of the workflow run that reported it: a re-run adds a check run to the same suite. */
  readonly check_suite: { readonly id: number };
}

/** A page of `GET /repos/{repo}/commits/{sha}/check-runs`. */
export interface ApiCheckRunPage {
  readonly check_runs: readonly ApiCheckRun[];
}

/** A comment as `GET /repos/{repo}/issues/{n}/comments` returns it, the fields read here. */
export interface ApiComment {
  readonly user: { readonly login: string } | null;
  readonly body: string | null;
}

/** An issue as `GET /repos/{repo}/issues` returns it, the fields the brief's lookup reads. */
export interface ApiBriefIssue {
  readonly number: number;
  readonly state: string;
  readonly created_at: string;
  readonly user: { readonly login: string } | null;
  readonly body?: string | null;
}

/** The label of the owner's brief, an issue `owner-brief.ts` opens. */
export const BRIEF_LABEL = "brief";

/**
 * The label of a pull request that carries a report for the owner to read: `report-hold.ts` holds it, so it never waits
 * on his `human-approved`, and the brief lists it apart.
 */
export const REPORT_LABEL = "exploratory";

/** The owner's label that lifts a report's hold: it lands as any pull request, from its tier. */
export const RELEASE_LABEL = "merge-report";

/** The owner's hours and his time zone, at which his brief is due. */
export interface BriefHours {
  readonly hours: readonly number[];
  readonly tz: string;
}

/**
 * What the brief does for a pull request that waits on the owner's label: `off`, it is turned off; `listed`, it
 * came at its last hour and lists it; `missed`, no brief came since that hour began, which the mention names.
 */
export type BriefState = "off" | "listed" | { readonly missed: Date };

/** The date of a moment in a time zone, as `YYYY-MM-DD`, and its hour, minute and second there. */
export interface Local {
  readonly date: string;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** `now` in the time zone. */
export function localOf(now: Date, tz: string): Local {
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

/** The moment the hour of `now` began, in the time zone: a zone off UTC by half an hour starts its hours at :30. */
export function hourBeganOf(now: Date, tz: string): Date {
  const local = localOf(now, tz);

  return new Date(
    now.getTime() - ((local.minute * 60 + local.second) * 1000 + now.getMilliseconds()),
  );
}

const HOUR_MS = 60 * 60 * 1000;

/** How far back the owner's last hour is looked for: a day and its next, whatever hours he chose. */
const LOOKBACK_HOURS = 48;

/**
 * The start of the owner's last hour that has ended, when no brief was posted since it began; `null` when one was,
 * or when none of his hours ended in the last two days. The hour running now is not judged: the brief may still come
 * in it, since the workflow runs twice an hour and GitHub may delay a scheduled run.
 */
export function missedBrief(now: Date, brief: BriefHours, previous: Date | null): Date | null {
  for (let back = 1; back <= LOOKBACK_HOURS; back += 1) {
    const then = new Date(now.getTime() - back * HOUR_MS);

    if (brief.hours.includes(localOf(then, brief.tz).hour)) {
      const began = hourBeganOf(then, brief.tz);

      return previous !== null && previous >= began ? null : began;
    }
  }

  return null;
}

export type Decision =
  | { readonly kind: "mention"; readonly body: string }
  | { readonly kind: "skip"; readonly why: string };

export type Gh = (args: readonly string[]) => Promise<string>;

/**
 * What the pull request waits on: the owner's `human-approved` label, his merge, or the answers of its author to the
 * review threads still open, which GitHub requires resolved before any merge.
 */
export type Wait = "label" | "merge" | "threads" | "review";

const MARKERS: Readonly<Record<Wait, string>> = {
  label: "owner-waits",
  merge: "owner-merge",
  threads: "threads-open",
  review: "owner-review",
};

/** Why the owner's review holds a pull request whose label he gave, or need not give. */
const CODE_OWNER =
  "GitHub requires it of the code owner when someone else's change touches a path of `CODEOWNERS`, whatever the labels say";

/**
 * Whether GitHub awaits the owner's own review, an Approve, before any merge: the ruleset requires the code owner's
 * review on a change to a path of `CODEOWNERS`. GitHub requests it when the pull request is someone else's, and
 * its `reviewDecision` stays `REVIEW_REQUIRED` while the review is missing, after a comment of his that took the
 * request away or a push that dismissed his approval too, and `CHANGES_REQUESTED` while he asks for changes. His own
 * pull requests never wait on it.
 */
export function waitsOnReview(
  pull: Pick<ApiPull, "user" | "requested_reviewers">,
  decision: string | null,
  owner: string,
): boolean {
  if (pull.user?.login === owner) return false;

  return (
    pull.requested_reviewers.some((reviewer) => reviewer.login === owner) ||
    decision === "REVIEW_REQUIRED" ||
    decision === "CHANGES_REQUESTED"
  );
}

export function markerOf(head: string, wait: Wait = "label"): string {
  return `<!-- factory:${MARKERS[wait]} ${head} -->`;
}

/**
 * The review threads of one pull request and GitHub's review decision on it, a page of `THREADS_QUERY` as
 * `gh api graphql --paginate --slurp` gives it.
 */
export interface ApiThreadPage {
  readonly data: {
    readonly repository: {
      readonly pullRequest: {
        readonly reviewDecision: string | null;
        readonly reviewThreads: { readonly nodes: readonly { readonly isResolved: boolean }[] };
      };
    };
  };
}

/** REST names no review thread, whether it is resolved, nor the review decision: GraphQL does, for the job's token. */
export const THREADS_QUERY = `query($owner: String!, $name: String!, $pr: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) { reviewDecision
    reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { isResolved } }
  } } }`;

/** What the reviews hold of a pull request: its threads not resolved, and GitHub's review decision. */
export interface ReviewState {
  /** Each one holds its merge, whatever its checks say. */
  readonly threads: number;
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or `null` when no review is required. */
  readonly decision: string | null;
}

/** The review state of the pull request, read through GraphQL. */
export async function reviewStateOf(gh: Gh, repo: string, pull: number): Promise<ReviewState> {
  const [owner, name] = repo.split("/");

  // SAFETY: `--slurp` wraps the pages of `THREADS_QUERY` in one array, each in the shape `ApiThreadPage` names.
  const pages = JSON.parse(
    await gh([
      "api",
      "graphql",
      "--paginate",
      "--slurp",
      "-F",
      `owner=${owner ?? ""}`,
      "-F",
      `name=${name ?? ""}`,
      "-F",
      `pr=${pull}`,
      "-f",
      `query=${THREADS_QUERY}`,
    ]),
  ) as ApiThreadPage[];

  return {
    threads: pages
      .flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes)
      .filter((thread) => !thread.isResolved).length,
    decision: pages[0]?.data.repository.pullRequest.reviewDecision ?? null,
  };
}

/** Whether `a` is newer than `b` for GitHub's merge gate: the newer workflow run's suite, then its latest attempt. */
function newer(a: ApiCheckRun, b: ApiCheckRun): boolean {
  return a.check_suite.id === b.check_suite.id ? a.id > b.id : a.check_suite.id > b.check_suite.id;
}

/**
 * `status/conclusion` of the check of GitHub Actions named `name`, `none` when there is none: the latest
 * attempt of its newest workflow run, which GitHub's merge gate holds, whatever a re-run of an older run says.
 */
export function stateOf(name: string, runs: readonly ApiCheckRun[]): string {
  const newest = newestOf(name, runs);

  return newest === null ? "none" : `${newest.status}/${newest.conclusion ?? ""}`;
}

/** The check run of GitHub Actions named `name` that GitHub's merge gate holds, `null` when there is none. */
export function newestOf(name: string, runs: readonly ApiCheckRun[]): ApiCheckRun | null {
  return runs
    .filter((run) => run.name === name && run.app?.slug === ACTIONS_APP)
    .reduce<ApiCheckRun | null>(
      (last, run) => (last === null || newer(run, last) ? run : last),
      null,
    );
}

/**
 * Whether the owner's comment on his brief approved the head these check runs are on (`APPROVAL`) and his gate took
 * it: one whose owner gate stayed red still waits on him, and the next brief lists it again.
 */
export function approvedOnBrief(runs: readonly ApiCheckRun[]): boolean {
  return (
    stateOf(APPROVAL, runs) === "completed/success" &&
    stateOf("owner-gate", runs) === "completed/success"
  );
}

/**
 * Whether the pull request, at its head, waits on the owner's `human-approved` label alone: ready, `tier:human`
 * without `human-approved` or `needs-human` nor his approval on the brief, `test` and `review` green, its
 * owner gate ended on that head.
 * `decide` and the owner's brief share it, so a pull request the brief leaves out keeps its mention.
 */
export function waitsOnLabel(
  pull: Pick<ApiPull, "draft" | "labels">,
  runs: readonly ApiCheckRun[],
): boolean {
  const labels = pull.labels.map((label) => label.name);

  return (
    !pull.draft &&
    labels.includes("tier:human") &&
    !labels.includes("human-approved") &&
    !labels.includes("needs-human") &&
    // A report held for him to read waits on his merge-report, not his human-approved; a released one waits as any.
    !(labels.includes(REPORT_LABEL) && !labels.includes(RELEASE_LABEL)) &&
    !approvedOnBrief(runs) &&
    stateOf("test", runs) === "completed/success" &&
    stateOf("review", runs) === "completed/success" &&
    // Until the owner gate has ended on the head, its tier label may still be an earlier head's.
    stateOf("owner-gate", runs).startsWith("completed/")
  );
}

/**
 * Whether the pull request at its head waits on the owner alone, for his label, his Approve review (`approval`, as
 * `waitsOnReview` reads it) or his merge, or, green, on the answers to its `threads` open review threads, and the
 * comment that says so.
 */
export function decide(
  pull: ApiPull,
  runs: readonly ApiCheckRun[],
  comments: readonly ApiComment[],
  owner: string,
  brief: BriefState = "off",
  threads = 0,
  approval = false,
): Decision {
  if (pull.draft) return { kind: "skip", why: "a draft" };

  const labels = pull.labels.map((label) => label.name);

  if (labels.includes("needs-human")) {
    return { kind: "skip", why: `labels [${labels.join(",")}]: the factory stopped it` };
  }

  const test = stateOf("test", runs);
  const review = stateOf("review", runs);
  // Until the owner gate has ended on the head, its tier label may still be an earlier head's.
  const gate = stateOf("owner-gate", runs);
  const checks = `test ${test}, review ${review}, owner-gate ${gate}`;
  const green = test === "completed/success" && review === "completed/success";
  const release = pull.head.ref.startsWith(RELEASE_BRANCH);

  let waits: string;
  let wait: Wait;

  if (threads > 0) {
    // A green pull request whose threads are open merges neither on his label nor on its auto-merge until its
    // author answers them. GitHub merges an armed one as the last thread is resolved, so his label need not wait.
    if (!green || !gate.startsWith("completed/")) {
      return { kind: "skip", why: `${checks}: ${threads} thread(s) open, not green yet` };
    }

    // A report held for him to read waits on his merge-report, which no resolution brings.
    if (labels.includes(REPORT_LABEL) && !labels.includes(RELEASE_LABEL)) {
      return {
        kind: "skip",
        why: `${threads} thread(s) open on a report held for ${RELEASE_LABEL}`,
      };
    }

    const label =
      labels.includes("tier:human") && !labels.includes("human-approved") && !approvedOnBrief(runs);

    let then = "it waits on your merge after that, since nothing armed its auto-merge";

    if (pull.auto_merge !== null)
      then = "its auto-merge is armed, so the last resolution merges it";
    else if (release) then = "the release script merges it after that, once it has checked dev";

    const yours = [label ? "`human-approved`" : "", approval ? "Approve review" : ""]
      .filter((gesture) => gesture !== "")
      .join(" and your ");

    const after =
      yours === ""
        ? `${then.charAt(0).toUpperCase()}${then.slice(1)}`
        : `Your ${yours} can come now: ${then}`;

    waits = `has ${threads} review thread(s) still open, and GitHub merges it only once each is resolved: its author replies in each in one line and resolves it. ${after}`;
    wait = "threads";
  } else if (
    labels.includes("tier:human") &&
    !labels.includes("human-approved") &&
    !approvedOnBrief(runs)
  ) {
    if (!waitsOnLabel(pull, runs)) {
      return { kind: "skip", why: `${checks}: not waiting on the label alone` };
    }

    // The brief asks for the label alone: a pull request that also waits on his review keeps its mention.
    if (brief === "listed" && !approval) {
      return { kind: "skip", why: "waits on the label alone: the owner's brief lists it" };
    }

    const gestures = approval
      ? `waits on your \`human-approved\` label and on your Approve review, which ${CODE_OWNER}`
      : "waits on your `human-approved` label alone";

    waits =
      brief === "off" || brief === "listed"
        ? gestures
        : `${gestures}, and no brief was posted since ${brief.missed.toISOString()}: this mention stands in for it`;
    wait = "label";
  } else if (approval) {
    // His label given, or none needed: GitHub still holds the merge until he approves.
    if (!green || gate !== "completed/success") {
      return { kind: "skip", why: `${checks}: not waiting on a review alone` };
    }

    const merge =
      pull.auto_merge === null && !release
        ? ", then on your merge, since nothing armed its auto-merge"
        : "";

    waits = `waits on your Approve review${merge === "" ? " alone" : merge}: ${CODE_OWNER}`;
    wait = "review";
  } else if (
    (labels.includes("tier:low") || labels.includes("tier:human")) &&
    pull.auto_merge === null &&
    !release
  ) {
    // A tier:low pull request, or a tier:human one he approved, by his label or on his brief: green, it merges once auto-merge is armed.
    if (!green || gate !== "completed/success") {
      return { kind: "skip", why: `${checks}: not waiting on a merge alone` };
    }

    waits = "has no auto-merge armed, so it waits on your merge alone";
    wait = "merge";
  } else {
    return {
      kind: "skip",
      why: `labels [${labels.join(",")}], auto-merge ${pull.auto_merge === null ? "off" : "on"}${release ? ", a release that scripts/release.ts merges" : ""}: waits on nothing of the owner's`,
    };
  }

  const head = pull.head.sha;
  const marker = markerOf(head, wait);

  if (
    comments.some((comment) => comment.user?.login === BOT && (comment.body ?? "").includes(marker))
  ) {
    return { kind: "skip", why: `${owner} was already mentioned on ${head}` };
  }

  return {
    kind: "mention",
    body: `@${owner} \`test\` and \`review\` are green on ${head}: this pull request ${waits}.\n\n${marker}`,
  };
}

/** Every page of a listing, as `gh api --paginate --slurp` gives them: one JSON array of the pages. */
export async function pagesOf<Page>(gh: Gh, path: string): Promise<Page[]> {
  // SAFETY: `--slurp` wraps the pages of `path` in one array, and each page has the shape GitHub's REST API
  // documents for that endpoint, which the caller names as `Page`.
  return JSON.parse(await gh(["api", "--paginate", "--slurp", path])) as Page[];
}

/** The newest brief `github-actions[bot]` posted, open or closed: an issue labelled `brief` by anyone else is none. */
export async function previousBriefOf(gh: Gh, repo: string): Promise<ApiBriefIssue | null> {
  // SAFETY: `GET /repos/{repo}/issues` answers an array of issues, of which `ApiBriefIssue` names the fields read.
  const issues = JSON.parse(
    await gh([
      "api",
      `repos/${repo}/issues?state=all&labels=${BRIEF_LABEL}&sort=created&direction=desc&per_page=100`,
    ]),
  ) as ApiBriefIssue[];

  return issues.find((issue) => issue.user?.login === BOT) ?? null;
}

/** What the brief does now for a pull request that waits on the label: off, listing it, or missed at its last hour. */
async function briefStateOf(
  gh: Gh,
  repo: string,
  brief: BriefHours | null,
  now: Date,
): Promise<BriefState> {
  if (brief === null) return "off";

  const previous = await previousBriefOf(gh, repo);
  const missed = missedBrief(now, brief, previous === null ? null : new Date(previous.created_at));

  return missed === null ? "listed" : { missed };
}

/** Mentions the owner on each pull request that waits on him alone, and says what it did with each. */
export async function mention(
  gh: Gh,
  repo: string,
  owner: string,
  base: string,
  brief: BriefHours | null = null,
  now: Date = new Date(),
): Promise<string[]> {
  const state = await briefStateOf(gh, repo, brief, now);

  const pulls = (
    await pagesOf<ApiPull[]>(gh, `repos/${repo}/pulls?state=open&base=${base}&per_page=100`)
  ).flat();

  const lines: string[] = [];

  for (const pull of pulls) {
    const runs = (
      await pagesOf<ApiCheckRunPage>(
        gh,
        `repos/${repo}/commits/${pull.head.sha}/check-runs?filter=all&per_page=100`,
      )
    ).flatMap((page) => page.check_runs);

    const comments = (
      await pagesOf<ApiComment[]>(gh, `repos/${repo}/issues/${pull.number}/comments?per_page=100`)
    ).flat();

    const reviews = pull.draft
      ? { threads: 0, decision: null }
      : await reviewStateOf(gh, repo, pull.number);

    const review = !pull.draft && waitsOnReview(pull, reviews.decision, owner);

    const decision = decide(pull, runs, comments, owner, state, reviews.threads, review);

    if (decision.kind === "mention") {
      await gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/issues/${pull.number}/comments`,
        "--silent",
        "-f",
        `body=${decision.body}`,
      ]);

      lines.push(`#${pull.number}: mentioned ${owner} on ${pull.head.sha}`);
    } else {
      lines.push(`#${pull.number}: ${decision.why}`);
    }
  }

  return lines;
}

export interface Args {
  readonly repo: string;
  readonly owner: string;
  readonly base: string;
  /** The owner's hours when his brief is on, `null` when it is off. */
  readonly brief: BriefHours | null;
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

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, owner, f3, base, f4, brief, f5, hours, f6, tz, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--owner" || f3 !== "--base" || extra.length > 0) return null;

  if (repo === undefined || owner === undefined || base === undefined) return null;

  if (f4 === undefined) return { repo, owner, base, brief: null };

  if (f4 !== "--brief" || (brief !== "on" && brief !== "off")) return null;

  if (f5 === undefined) return brief === "off" ? { repo, owner, base, brief: null } : null;

  if (f5 !== "--hours" || f6 !== "--tz") return null;

  const parsed = parseHours(hours, tz);

  if (parsed === null) return null;

  return { repo, owner, base, brief: brief === "on" ? parsed : null };
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch> [--brief on|off [--hours <h,h> --tz <zone>]]",
    );
    process.exit(2);
  }

  for (const line of await mention(ghCli, parsed.repo, parsed.owner, parsed.base, parsed.brief)) {
    console.log(`owner-mention: ${line}`);
  }
}
