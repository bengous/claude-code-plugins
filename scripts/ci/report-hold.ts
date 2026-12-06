#!/usr/bin/env bun

/**
 * The hold on a report: a pull request that answers an exploratory issue carries a report for the owner to read, not
 * a change to land, so the factory never merges it unless he says so. Two commands, both run from `dev`:
 *
 *   bun ./scripts/ci/report-hold.ts gate --repo <owner/name> --pr <number> --owner <login>
 *   bun ./scripts/ci/report-hold.ts close --repo <owner/name> --pr <number> --owner <login>
 *
 * A pull request is held once it, or an issue its body closes (`Closes #N`), was ever labelled `exploratory`: a label
 * removed since, by anyone, still counts, so the hold is set once and stays. Only the owner lifts it, with the label
 * `merge-report` added under his login without an app, as `human-approved` counts.
 *
 * `gate`, the owner gate's first judgement, reads no diff: a pull request it holds gets the label `exploratory`, which
 * says why, loses any tier label, and fails the gate; a released one or one that is no report passes on to the tier.
 *
 * `close`, when a pull request closes without a merge: a held one closed under the owner's login without an app, on
 * which he commented under his login without an app since it was last marked ready or reopened, closes each open issue
 * its body closes, which a merge alone would have done, and takes their `in-progress` off, since a close by the workflow's own token starts no `unclaim.yml`. An
 * owner gesture is proven by a label addition or a comment, never by a removal, a closing or a reopening.
 */

import { $ } from "bun";

import { type Gh, pagesOf, RELEASE_LABEL, REPORT_LABEL } from "./owner-mention.ts";

const TIERS = ["tier:low", "tier:human"];

/** An event of an issue or a pull request, as `GET /repos/{repo}/issues/{n}/events` returns it, the fields read here. */
export interface ApiEvent {
  readonly event: string;
  readonly created_at?: string;
  readonly actor: { readonly login: string } | null;
  readonly label?: { readonly name: string };
  /** The app the event came through, `null` when a person acted. */
  readonly performed_via_github_app: { readonly slug: string } | null;
}

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiPull {
  readonly body: string | null;
  readonly merged_at: string | null;
  readonly labels: readonly { readonly name: string }[];
}

/** An issue as `GET /repos/{repo}/issues/{n}` returns it, the fields read here. */
export interface ApiIssue {
  readonly state: string;
  readonly labels: readonly { readonly name: string }[];
  /** Present when the issue is a pull request. */
  readonly pull_request?: unknown;
}

/** The issues of this repository a body closes on merge, by GitHub's closing keywords, each once. */
export function closingRefs(body: string | null): number[] {
  const refs = (body ?? "").matchAll(
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/giu,
  );

  return [...new Set([...refs].map((ref) => Number(ref[1])))];
}

/** Whether the events show the `exploratory` label added once, whoever added it and whatever came since. */
export function marked(events: readonly ApiEvent[]): boolean {
  return events.some((event) => event.event === "labeled" && event.label?.name === REPORT_LABEL);
}

/** Whether the owner's `merge-report` stands: its last move is his adding it, under his login with no app. */
export function released(events: readonly ApiEvent[], owner: string): boolean {
  const last = events
    .filter(
      (event) =>
        (event.event === "labeled" || event.event === "unlabeled") &&
        event.label?.name === RELEASE_LABEL,
    )
    .at(-1);

  return (
    last?.event === "labeled" &&
    last.actor?.login === owner &&
    last.performed_via_github_app === null
  );
}

export type Verdict =
  | { readonly kind: "free" }
  | { readonly kind: "released" }
  | { readonly kind: "held"; readonly why: string };

/** Whether the pull request's last close is the owner's, under his login with no app: his word that he read it. */
export function closedByOwner(events: readonly ApiEvent[], owner: string): boolean {
  const last = events.filter((event) => event.event === "closed").at(-1);

  return last?.actor?.login === owner && last.performed_via_github_app === null;
}

/** A comment on a pull request's issue, as `GET /repos/{repo}/issues/{n}/comments` returns it, the fields read here. */
export interface ApiComment {
  readonly created_at: string;
  readonly user: { readonly login: string } | null;
  /** The app the comment was posted through, `null` when a person posted it. */
  readonly performed_via_github_app: { readonly slug: string } | null;
}

/**
 * Whether the owner commented himself on the report as it stands: under his login, with no app behind the comment,
 * since the pull request was last marked ready or reopened. A comment he made before, which the report answered with
 * a new round, goes with that round and not with the close.
 */
export function commentedByOwner(
  comments: readonly ApiComment[],
  events: readonly ApiEvent[],
  owner: string,
): boolean {
  const since =
    events
      .filter((event) => event.event === "ready_for_review" || event.event === "reopened")
      .at(-1)?.created_at ?? "";

  return comments.some(
    (comment) =>
      comment.user?.login === owner &&
      comment.performed_via_github_app === null &&
      Date.parse(comment.created_at) > (since === "" ? -Infinity : Date.parse(since)),
  );
}

/** The hold of a pull request from its events and those of each issue it closes, keyed by number. */
export function judge(
  pull: readonly ApiEvent[],
  issues: ReadonlyMap<number, readonly ApiEvent[]>,
  owner: string,
): Verdict {
  const from = [...issues].flatMap(([number, events]) => (marked(events) ? [`#${number}`] : []));

  if (!marked(pull) && from.length === 0) return { kind: "free" };

  if (released(pull, owner)) return { kind: "released" };

  const source =
    from.length === 0
      ? "it was labelled exploratory"
      : `it answers the exploratory ${from.join(", ")}`;

  return {
    kind: "held",
    why: `a report, held for ${owner} to read: ${source}. He comments on it and closes it once read, or adds ${RELEASE_LABEL} himself to land it`,
  };
}

/** What `read` answers, or `missing` where GitHub answers 404: an issue the body names that does not exist. */
async function orMissing<T>(read: Promise<T>, missing: T): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof Error && error.message.includes("HTTP 404")) return missing;
    throw error;
  }
}

async function json<T>(gh: Gh, path: string): Promise<T> {
  // SAFETY: the caller names as `T` the shape GitHub's REST API documents for `path`.
  return JSON.parse(await gh(["api", path])) as T;
}

async function eventsOf(gh: Gh, repo: string, number: number): Promise<ApiEvent[]> {
  return (
    await pagesOf<ApiEvent[]>(gh, `repos/${repo}/issues/${number}/events?per_page=100`)
  ).flat();
}

/** The events of each issue the body closes; one that does not exist has none. */
async function issuesOf(
  gh: Gh,
  repo: string,
  refs: readonly number[],
): Promise<Map<number, ApiEvent[]>> {
  const issues = new Map<number, ApiEvent[]>();

  for (const ref of refs) issues.set(ref, await orMissing(eventsOf(gh, repo, ref), []));

  return issues;
}

async function removeLabel(gh: Gh, repo: string, number: number, label: string): Promise<void> {
  await orMissing(
    gh([
      "api",
      "-X",
      "DELETE",
      `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`,
      "--silent",
    ]),
    "",
  );
}

export interface Outcome {
  readonly pass: boolean;
  readonly message: string;
}

/** The owner gate's first judgement: whether the pull request goes on to its tier, and why. */
export async function gate(gh: Gh, repo: string, pr: number, owner: string): Promise<Outcome> {
  const pull = await json<ApiPull>(gh, `repos/${repo}/pulls/${pr}`);
  const refs = closingRefs(pull.body);
  const verdict = judge(await eventsOf(gh, repo, pr), await issuesOf(gh, repo, refs), owner);
  const labels = pull.labels.map((label) => label.name);

  if (verdict.kind === "free") return { pass: true, message: "not a report: the tier judges it" };

  if (!labels.includes(REPORT_LABEL)) {
    await gh([
      "api",
      "-X",
      "POST",
      `repos/${repo}/issues/${pr}/labels`,
      "-f",
      `labels[]=${REPORT_LABEL}`,
      "--silent",
    ]);
  }

  if (verdict.kind === "released") {
    return {
      pass: true,
      message: `a report ${owner} released with ${RELEASE_LABEL}: the tier judges it`,
    };
  }

  // A tier label would read as a verdict on a pull request no tier judges while it is held.
  for (const tier of TIERS.filter((name) => labels.includes(name))) {
    await removeLabel(gh, repo, pr, tier);
  }

  return { pass: false, message: verdict.why };
}

/** On a pull request closed without a merge: closes the issues a held one answers, and takes their claim off. */
export async function close(gh: Gh, repo: string, pr: number, owner: string): Promise<string> {
  const pull = await json<ApiPull>(gh, `repos/${repo}/pulls/${pr}`);

  if (pull.merged_at !== null) return `#${pr} merged: its Closes closed its issues`;

  const refs = closingRefs(pull.body);
  const issues = await issuesOf(gh, repo, refs);

  const events = await eventsOf(gh, repo, pr);

  if (judge(events, issues, owner).kind === "free") {
    return `#${pr} is no report: its issues stay as they are`;
  }

  // A Worker, an app or anyone else who closes it leaves its issue to the owner.
  if (!closedByOwner(events, owner)) {
    return `#${pr}, a report, was not closed by ${owner} without an app: its issues stay as they are`;
  }

  const comments = (
    await pagesOf<ApiComment[]>(gh, `repos/${repo}/issues/${pr}/comments?per_page=100`)
  ).flat();

  if (!commentedByOwner(comments, events, owner)) {
    return `#${pr}, a report, carries no comment of ${owner} without an app: its issues stay as they are`;
  }

  const closed: string[] = [];

  for (const ref of refs) {
    const issue = await orMissing(json<ApiIssue | null>(gh, `repos/${repo}/issues/${ref}`), null);

    if (issue === null || issue.pull_request !== undefined) continue;

    if (issue.state === "open") {
      await gh([
        "api",
        "-X",
        "PATCH",
        `repos/${repo}/issues/${ref}`,
        "-f",
        "state=closed",
        "-f",
        "state_reason=completed",
        "--silent",
      ]);
      closed.push(`#${ref}`);
    }

    if (issue.labels.some((label) => label.name === "in-progress")) {
      await removeLabel(gh, repo, ref, "in-progress");
    }
  }

  return closed.length === 0
    ? `#${pr}, a report closed unmerged, leaves no open issue`
    : `#${pr}, a report closed unmerged, closes ${closed.join(", ")}`;
}

export type Args =
  | { readonly command: "gate"; readonly repo: string; readonly pr: number; readonly owner: string }
  | {
      readonly command: "close";
      readonly repo: string;
      readonly pr: number;
      readonly owner: string;
    };

export function parseArgs(args: readonly string[]): Args | null {
  const [command, f1, repo, f2, pr, f3, owner, ...extra] = args;

  if (f1 !== "--repo" || repo === undefined || f2 !== "--pr" || !/^\d+$/u.test(pr ?? ""))
    return null;

  if (
    (command === "gate" || command === "close") &&
    f3 === "--owner" &&
    owner !== undefined &&
    extra.length === 0
  ) {
    return { command, repo, pr: Number(pr), owner };
  }

  return null;
}

/** `gh`, whose failure carries its stderr, where GitHub's `HTTP 404` reads. */
async function ghCli(args: readonly string[]): Promise<string> {
  const out = await $`gh ${args}`.quiet().nothrow();

  if (out.exitCode !== 0) throw new Error(`gh ${args.join(" ")}: ${out.stderr.toString().trim()}`);

  return out.text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/report-hold.ts gate --repo <owner/name> --pr <number> --owner <login>\n" +
        "       bun ./scripts/ci/report-hold.ts close --repo <owner/name> --pr <number> --owner <login>",
    );
    process.exit(2);
  }

  if (parsed.command === "close") {
    console.log(`report-hold: ${await close(ghCli, parsed.repo, parsed.pr, parsed.owner)}`);
  } else {
    const outcome = await gate(ghCli, parsed.repo, parsed.pr, parsed.owner);

    if (!outcome.pass) {
      console.log(`::error title=Report held::${outcome.message}`);
      process.exit(1);
    }

    console.log(`report-hold: ${outcome.message}`);
  }
}
