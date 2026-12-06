#!/usr/bin/env bun

/**
 * The owner's answer on his brief (`owner-brief.ts`): one comment decides one kind of item the brief lists, its
 * pull requests or its proposed issues. `dispatch.yml` runs this from `dev` on each comment on a brief, and
 * `owner-gate.yml` runs its `gate` on each pull request:
 *
 *   bun ./scripts/ci/owner-decision.ts decide --repo <owner/name> --owner <login> --comment <id>
 *   bun ./scripts/ci/owner-decision.ts gate --repo <owner/name> --owner <login> --pr <number> --head <sha>
 *
 * `decide` reads the comment and acts only when the owner wrote it with no app (an agent writes with his account,
 * through the Claude GitHub App), on an issue labelled `brief` that `github-actions[bot]` opened. Its first word
 * decides one kind of item: one of `ACCEPT` approves the pull requests and starts no issue, one of `START` starts
 * the issues and approves no pull request. Each `#<number>` it names leaves that item waiting. The brief's body can be edited, so
 * an item counts only when GitHub, read now, shows it as the brief would have listed it, before the brief was
 * posted and still now:
 *
 * - a pull request still waits on the owner alone (`waitsOnLabel`) at the head the brief lists, and its newest
 *   `test`, `review` and `owner-gate` ended before the brief was posted. It gets an `APPROVAL` check run on that
 *   head, from `github-actions`, naming the comment, and the factory's App puts `RESTART_LABEL` on it, whose
 *   `labeled` event starts a new run of its owner gate, as `dev` holds it, which verifies the comment;
 * - an issue of the owner's still proposed that waits on his `ready` alone (`proposedOf`), opened before the brief,
 *   is labelled `ready`, and its number is printed on stdout, one per line, for the workflow to fire the routine on
 *   it. When more than `MAX_STARTS` issues would start, none is labelled and the decision says why.
 *
 * The brief's body then ends with what the comment decided. `gate` exits 0 when an `APPROVAL` check run on the
 * head names a comment that, read again, still approves that pull request at that head on a brief that lists it.
 */

import { $ } from "bun";

import { appEnv, call, type Env, type Fetch, withAppToken } from "./arm-auto-merge.ts";
import {
  ACCEPT,
  type ApiIssue,
  type Item,
  itemsOf,
  MAX_STARTS,
  proposedOf,
  START,
} from "./owner-brief.ts";
import {
  ACTIONS_APP,
  APPROVAL,
  type ApiCheckRun,
  type ApiCheckRunPage,
  type ApiPull,
  BOT,
  BRIEF_LABEL,
  type Gh,
  newestOf,
  pagesOf,
  waitsOnLabel,
} from "./owner-mention.ts";

/** A comment as `GET /repos/{repo}/issues/comments/{id}` returns it, the fields read here. */
export interface ApiDecisionComment {
  readonly id: number;
  readonly html_url: string;
  readonly issue_url: string;
  readonly created_at: string;
  readonly body: string | null;
  readonly user: { readonly login: string } | null;
  /** The app the comment was posted through, `null` when a person posted it. */
  readonly performed_via_github_app: { readonly slug: string } | null;
}

/** A brief as `GET /repos/{repo}/issues/{n}` returns it, the fields read here. */
export interface ApiBrief extends ApiIssue {
  readonly body: string | null;
}

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiListedPull extends Pick<ApiPull, "number" | "draft" | "head" | "labels"> {
  readonly state: string;
}

/** A check run with the `external_id` its creator gave it: the `APPROVAL` run carries the comment's id. */
export interface ApiApprovalRun extends ApiCheckRun {
  readonly external_id?: string | null;
}

/**
 * What a comment says: whether its first word approves the pull requests or starts the issues, and the numbers it
 * names, which stay waiting.
 */
export interface Answer {
  readonly accepts: boolean;
  readonly starts: boolean;
  readonly left: readonly number[];
}

export function answerOf(body: string | null): Answer {
  const text = (body ?? "").trim();
  const first = /^\p{L}+/u.exec(text)?.[0].toLowerCase() ?? "";
  const left = [...new Set([...text.matchAll(/#(\d+)/gu)].map((match) => Number(match[1])))];

  return { accepts: ACCEPT.includes(first), starts: START.includes(first), left };
}

/** Whether the owner wrote the comment himself: under his login, and through no app, as an agent of his writes. */
export function isOwners(comment: ApiDecisionComment, owner: string): boolean {
  return comment.user?.login === owner && comment.performed_via_github_app === null;
}

/** Whether the issue is a brief: labelled `brief` and opened by `github-actions[bot]`, which no agent writes as. */
export function isBrief(issue: ApiIssue): boolean {
  return (
    issue.pull_request === undefined &&
    issue.user?.login === BOT &&
    issue.labels.some((label) => label.name === BRIEF_LABEL)
  );
}

/**
 * What the comment does to one item: approved or started, left waiting by name, not the brief's item now, or one of
 * more issues than one comment starts.
 */
export type Verdict = "accepted" | "left" | "stale" | "late" | "capped";

const CHECKS = ["test", "review", "owner-gate"];

/**
 * A pull request the brief lists at `item.sha`: accepted when it waits on the owner alone at that head now and its
 * checks had all ended there before the brief was posted, so the brief listed it. `stale` when it moved or no
 * longer waits, `late` when it waited only after the brief was posted.
 */
export function judgePull(
  item: Item,
  pull: ApiListedPull,
  runs: readonly ApiCheckRun[],
  posted: Date,
  answer: Answer,
): Verdict {
  if (answer.left.includes(item.number)) return "left";

  if (pull.state !== "open" || pull.head.sha !== item.sha || !waitsOnLabel(pull, runs)) {
    return "stale";
  }

  const ended = CHECKS.every((name) => {
    const at = newestOf(name, runs)?.completed_at;

    return at !== null && at !== undefined && new Date(at) <= posted;
  });

  return ended ? "accepted" : "late";
}

/** An issue the brief lists: accepted when it is the owner's, still proposed, waits on his `ready` alone, and predates the brief. */
export function judgeIssue(
  item: Item,
  issue: ApiIssue,
  posted: Date,
  owner: string,
  answer: Answer,
): Verdict {
  if (answer.left.includes(item.number)) return "left";

  if (issue.user?.login !== owner || proposedOf([issue]).length === 0) return "stale";

  return new Date(issue.created_at) <= posted ? "accepted" : "late";
}

export interface Judged {
  readonly item: Item;
  readonly verdict: Verdict;
  /** Why the owner gate of an approved pull request did not start again, `null` when it did. */
  readonly unstarted?: string | null;
}

const WHAT: Readonly<Record<Verdict, Readonly<Record<"pull" | "issue", string>>>> = {
  accepted: { pull: "Approved at the head listed", issue: "Started" },
  left: { pull: "Refused, left waiting", issue: "Refused, left waiting" },
  stale: {
    pull: "Not approved: it moved or no longer waits on you",
    issue: "Not started: it is no longer proposed, or no longer waits on `ready`",
  },
  late: {
    pull: "Not approved: it waited on you only after this brief",
    issue: "Not started: opened after this brief",
  },
  capped: {
    pull: "Not approved",
    issue: `Not started: more than ${MAX_STARTS} issues to start, so none started; name the ones to leave`,
  },
};

/** The section the brief's body ends with once the comment decided: no marker, so `itemsOf` reads none of it. */
export function decisionOf(comment: ApiDecisionComment, judged: readonly Judged[]): string {
  const lines = [`## Decision of [your comment](${comment.html_url})`, ""];

  for (const kind of ["pull", "issue"] as const) {
    for (const verdict of ["accepted", "left", "stale", "late", "capped"] as const) {
      const numbers = judged.flatMap((one) =>
        one.item.kind === kind && one.verdict === verdict ? [`#${one.item.number}`] : [],
      );

      if (numbers.length > 0) lines.push(`- ${WHAT[verdict][kind]}: ${numbers.join(", ")}`);
    }
  }

  for (const one of judged) {
    if (one.unstarted !== undefined && one.unstarted !== null) {
      lines.push(
        `- #${one.item.number}: its owner gate did not start again, so it stays red and comes back in the next brief: ${one.unstarted}`,
      );
    }
  }

  return lines.join("\n");
}

async function json<T>(gh: Gh, path: string): Promise<T> {
  // SAFETY: the caller names as `T` the shape GitHub's REST API documents for `path`.
  return JSON.parse(await gh(["api", path])) as T;
}

async function runsOf(gh: Gh, repo: string, sha: string): Promise<ApiApprovalRun[]> {
  return (
    await pagesOf<ApiCheckRunPage>(
      gh,
      `repos/${repo}/commits/${sha}/check-runs?filter=all&per_page=100`,
    )
  ).flatMap((page) => page.check_runs);
}

/** The brief the comment is on, `null` when the issue is no brief. */
async function briefOf(
  gh: Gh,
  repo: string,
  comment: ApiDecisionComment,
): Promise<ApiBrief | null> {
  const number = /\/issues\/(\d+)$/u.exec(comment.issue_url)?.[1];

  if (number === undefined) return null;

  const issue = await json<ApiBrief>(gh, `repos/${repo}/issues/${number}`);

  return isBrief(issue) ? issue : null;
}

/**
 * Starts a new run of the owner gate on the pull request, as `dev` holds it: a re-run of an earlier run would replay
 * the workflow of the commit that run started from. The workflow's own token starts no run, so the CLI does it as the
 * factory's App (`restartAsApp`).
 */
export type Restart = (pr: number) => Promise<void>;

export interface Outcome {
  readonly lines: readonly string[];
  readonly started: readonly number[];
}

/** Acts on the owner's comment on his brief, and says what it did. */
export async function decide(
  gh: Gh,
  restart: Restart,
  repo: string,
  owner: string,
  id: number,
): Promise<Outcome> {
  const comment = await json<ApiDecisionComment>(gh, `repos/${repo}/issues/comments/${id}`);

  if (!isOwners(comment, owner)) {
    return { lines: [`comment ${id}: not written by ${owner} without an app`], started: [] };
  }

  const answer = answerOf(comment.body);

  if (!answer.accepts && !answer.starts) {
    return {
      lines: [`comment ${id}: its first word is none of ${[...ACCEPT, ...START].join(", ")}`],
      started: [],
    };
  }

  const brief = await briefOf(gh, repo, comment);

  if (brief === null) return { lines: [`comment ${id}: not on a brief`], started: [] };

  const posted = new Date(brief.created_at);
  const judged: Judged[] = [];
  const lines: string[] = [];
  const starting: Item[] = [];

  for (const item of itemsOf(brief.body ?? "")) {
    if (answer.accepts && item.kind === "pull" && item.sha !== null) {
      const pull = await json<ApiListedPull>(gh, `repos/${repo}/pulls/${item.number}`);
      const verdict = judgePull(item, pull, await runsOf(gh, repo, item.sha), posted, answer);

      if (verdict !== "accepted") {
        judged.push({ item, verdict });
        lines.push(`#${item.number}: ${verdict}`);
        continue;
      }

      await gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/check-runs`,
        "--silent",
        "-f",
        `name=${APPROVAL}`,
        "-f",
        `head_sha=${item.sha}`,
        "-f",
        "status=completed",
        "-f",
        "conclusion=success",
        "-f",
        `external_id=${comment.id}`,
        "-f",
        `output[title]=Approved by ${owner} on brief #${brief.number}`,
        "-f",
        `output[summary]=${comment.html_url}`,
      ]);

      let unstarted: string | null = null;

      try {
        await restart(item.number);
      } catch (error) {
        unstarted = error instanceof Error ? error.message : String(error);
      }

      judged.push({ item, verdict, unstarted });
      lines.push(
        `#${item.number}: approved at ${item.sha}, ${unstarted === null ? "its owner gate starts again" : `its owner gate did not start again: ${unstarted}`}`,
      );
    } else if (answer.starts && item.kind === "issue") {
      const issue = await json<ApiIssue>(gh, `repos/${repo}/issues/${item.number}`);
      const verdict = judgeIssue(item, issue, posted, owner, answer);

      if (verdict === "accepted") {
        starting.push(item);
      } else {
        judged.push({ item, verdict });
        lines.push(`#${item.number}: ${verdict}`);
      }
    }
  }

  // Past the cap, nothing starts: a comment never sets `ready` on more issues than the owner runs at once.
  const capped = starting.length > MAX_STARTS;

  for (const item of starting) {
    if (capped) {
      judged.push({ item, verdict: "capped" });
      lines.push(`#${item.number}: capped, ${starting.length} issues past ${MAX_STARTS}`);
      continue;
    }

    await gh([
      "api",
      "-X",
      "POST",
      `repos/${repo}/issues/${item.number}/labels`,
      "--silent",
      "-f",
      "labels[]=ready",
    ]);
    judged.push({ item, verdict: "accepted" });
    lines.push(`#${item.number}: labelled ready`);
  }

  const started = capped ? [] : starting.map((item) => item.number);

  await gh([
    "api",
    "-X",
    "PATCH",
    `repos/${repo}/issues/${brief.number}`,
    "--silent",
    "-f",
    `body=${brief.body ?? ""}\n\n${decisionOf(comment, judged)}`,
  ]);

  return { lines, started };
}

/** Whether an `APPROVAL` check run on the head names a comment of the owner's that approves the pull request there. */
export async function gate(
  gh: Gh,
  repo: string,
  owner: string,
  pr: number,
  head: string,
): Promise<string | null> {
  const marks = (await runsOf(gh, repo, head)).filter(
    (run) =>
      run.name === APPROVAL &&
      run.app?.slug === ACTIONS_APP &&
      run.conclusion === "success" &&
      /^\d+$/u.test(run.external_id ?? ""),
  );

  for (const mark of marks) {
    const comment = await json<ApiDecisionComment>(
      gh,
      `repos/${repo}/issues/comments/${mark.external_id ?? ""}`,
    );

    const answer = answerOf(comment.body);

    if (!isOwners(comment, owner) || !answer.accepts || answer.left.includes(pr)) continue;

    const brief = await briefOf(gh, repo, comment);

    if (
      brief !== null &&
      new Date(comment.created_at) >= new Date(brief.created_at) &&
      itemsOf(brief.body ?? "").some(
        (item) => item.kind === "pull" && item.number === pr && item.sha === head,
      )
    ) {
      return comment.html_url;
    }
  }

  return null;
}

export type Args =
  | {
      readonly command: "decide";
      readonly repo: string;
      readonly owner: string;
      readonly comment: number;
    }
  | {
      readonly command: "gate";
      readonly repo: string;
      readonly owner: string;
      readonly pr: number;
      readonly head: string;
    };

const NUMBER = /^[1-9]\d*$/u;

export function parseArgs(args: readonly string[]): Args | null {
  const [command, f1, repo, f2, owner, f3, a, f4, b, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--owner" || repo === undefined || owner === undefined) return null;

  if (command === "decide" && f3 === "--comment" && f4 === undefined && a !== undefined) {
    return NUMBER.test(a) ? { command, repo, owner, comment: Number(a) } : null;
  }

  if (
    command === "gate" &&
    f3 === "--pr" &&
    f4 === "--head" &&
    extra.length === 0 &&
    a !== undefined &&
    b !== undefined &&
    NUMBER.test(a) &&
    /^[0-9a-f]{40}$/u.test(b)
  ) {
    return { command, repo, owner, pr: Number(a), head: b };
  }

  return null;
}

/** The label the factory's App puts back on an approved pull request, whose `labeled` event starts its owner gate. */
export const RESTART_LABEL = "brief-approved";

/** `Restart` as the factory's App: it takes the label off if it is on, then puts it on, which GitHub reports as `labeled`. */
export function restartAsApp(fetch: Fetch, env: Env, repo: string): Restart {
  return (pr) =>
    withAppToken(fetch, env, repo, async (app) => {
      const labels = `${env.api}/repos/${repo}/issues/${pr}/labels`;

      try {
        await call(fetch, `${labels}/${RESTART_LABEL}`, { method: "DELETE", headers: app });
      } catch {
        // Not on: GitHub answers 404, and the label goes on below.
      }

      await call(fetch, labels, {
        method: "POST",
        headers: app,
        body: JSON.stringify({ labels: [RESTART_LABEL] }),
      });
    });
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-decision.ts decide --repo <owner/name> --owner <login> --comment <id>\n" +
        "       bun ./scripts/ci/owner-decision.ts gate --repo <owner/name> --owner <login> --pr <number> --head <sha>",
    );
    process.exit(2);
  }

  if (parsed.command === "decide") {
    const outcome = await decide(
      ghCli,
      restartAsApp(fetch, appEnv(), parsed.repo),
      parsed.repo,
      parsed.owner,
      parsed.comment,
    );

    for (const line of outcome.lines) console.error(`owner-decision: ${line}`);

    for (const issue of outcome.started) console.log(issue);
  } else {
    const approved = await gate(ghCli, parsed.repo, parsed.owner, parsed.pr, parsed.head);

    console.log(
      approved === null
        ? `owner-decision: no comment of ${parsed.owner} on a brief approves #${parsed.pr} at ${parsed.head}`
        : `owner-decision: approved by ${parsed.owner} on the brief, ${approved}`,
    );
    process.exit(approved === null ? 1 : 0);
  }
}
