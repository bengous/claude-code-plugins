#!/usr/bin/env bun

/**
 * The owner's `ok`, worth his `human-approved` label on a pull request: a comment on his brief (`owner-brief.ts`)
 * approves the pull requests it lists, and so does his label put on the brief; a comment on a pull request approves
 * that one, a release's included. `dispatch.yml` runs this from `dev` on each of them, and `owner-gate.yml` runs its
 * `gate` on each pull request:
 *
 *   bun ./scripts/ci/owner-decision.ts decide --repo <owner/name> --owner <login> --comment <id>
 *   bun ./scripts/ci/owner-decision.ts decide --repo <owner/name> --owner <login> --label <brief>
 *   bun ./scripts/ci/owner-decision.ts withdraw --repo <owner/name> --owner <login> --comment <id> --on <number>
 *   bun ./scripts/ci/owner-decision.ts gate --repo <owner/name> --owner <login> --pr <number> --head <sha>
 *
 * `decide` acts only on what the owner wrote with no app (an agent writes with his account, through the Claude GitHub
 * App). What it approves gets an `APPROVAL` check run on its head, from `github-actions`, naming the comment or the
 * label, and the factory's App puts `RESTART_LABEL` on it, whose `labeled` event starts a new run of its owner gate, as
 * `dev` holds it, which verifies what the check run names.
 *
 * On a brief, an issue labelled `brief` that `github-actions[bot]` opened, a first word of `ACCEPT` approves the pull
 * requests; each `#<number>` the comment names leaves that one waiting. The brief's body can be edited, so a pull
 * request counts only when GitHub, read now, shows it as the brief would have listed it: at the head the brief lists,
 * it waits on the owner alone (`waitsOnLabel`) both now and by the checks that had ended when the brief was posted. The
 * brief's body then ends with what he decided, and with what he takes back.
 *
 * On a pull request, a comment of his may ask for a change, so only a word of `ACCEPT` alone approves (`isBare`), its
 * checks ended or not, as his label does. It holds for the head he could see: one GitHub received after he wrote is not
 * approved (`sawHead`).
 *
 * An `ok` that approves nothing, or leaves a pull request of the brief unapproved, gets a reply that says why.
 *
 * It counts as it was posted, and until he takes it back: once he edits or deletes the comment, or takes the label off
 * the brief, `withdraw` ends what it approved and starts the owner gate of each pull request again.
 *
 * `gate` exits 0 when an `APPROVAL` check run on the head names a comment or a label that, read again, still approves
 * that pull request at that head.
 */

import { $ } from "bun";

import { appEnv, call, type Env, type Fetch, withAppToken } from "./arm-auto-merge.ts";
import { ACCEPT, type ApiIssue } from "./owner-brief.ts";
import {
  APPROVAL,
  APPROVED_LABEL,
  type ApiCheckRun,
  type ApiCheckRunPage,
  type ApiPull,
  approvalsIn,
  BOT,
  BRIEF_LABEL,
  type Gh,
  type Item,
  itemsOf,
  pagesOf,
  stateOf,
  waitsOnLabel,
} from "./owner-mention.ts";

/** A comment as `GET /repos/{repo}/issues/comments/{id}` returns it, the fields read here. */
export interface ApiDecisionComment {
  readonly id: number;
  readonly html_url: string;
  readonly issue_url: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly body: string | null;
  readonly user: { readonly login: string } | null;
  /** The app the comment was posted through, `null` when a person posted it. */
  readonly performed_via_github_app: { readonly slug: string } | null;
}

/** An event of an issue as `GET /repos/{repo}/issues/events/{id}` returns it, the fields read here. */
export interface ApiLabelEvent {
  readonly id: number;
  readonly event: string;
  readonly created_at: string;
  readonly label?: { readonly name: string };
  readonly actor: { readonly login: string } | null;
  readonly performed_via_github_app: { readonly slug: string } | null;
  readonly issue: { readonly url: string; readonly html_url: string };
}

/** What the owner did: a comment, or `human-approved` put on an issue, read as a comment there that says `ok`. */
export interface Gesture extends ApiDecisionComment {
  readonly kind: "comment" | "label";
}

/** A brief as `GET /repos/{repo}/issues/{n}` returns it, the fields read here. */
export interface ApiBrief extends ApiIssue {
  readonly body: string | null;
}

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiListedPull extends Pick<ApiPull, "number" | "draft" | "head" | "labels"> {
  readonly state: string;
  readonly base: { readonly ref: string; readonly repo: { readonly default_branch: string } };
}

/** The runs of a workflow as `GET /repos/{repo}/actions/workflows/{file}/runs` returns them, the fields read here. */
export interface ApiWorkflowRuns {
  readonly workflow_runs: readonly {
    readonly head_branch: string | null;
    readonly created_at: string;
  }[];
}

/** A check run with the `external_id` its creator gave it: the `APPROVAL` run carries the comment's id. */
export interface ApiApprovalRun extends ApiCheckRun {
  readonly external_id?: string | null;
}

/** What a comment says: whether its first word approves the pull requests, and the numbers it names, which stay waiting. */
export interface Answer {
  readonly accepts: boolean;
  readonly left: readonly number[];
}

/** What a comment says itself, the lines it quotes aside. */
const saidIn = (body: string | null): string => (body ?? "").replaceAll(/^[ \t]*>.*$/gmu, "");

/** What adds nothing to the word it stands around: a space, a full stop, Markdown's marks, a thumbs up. */
const DRESS = /[\s.!*_`]|👍|👌|✅|\p{Emoji_Modifier}|\uFE0F/gu;

export function answerOf(body: string | null): Answer {
  const first = /^[^\p{L}\p{N}]*(\p{L}+)/u.exec(saidIn(body))?.[1]?.toLowerCase() ?? "";
  // A line he quotes names a pull request as one he types does: `ok but` and the line of the brief leaves it waiting.
  const named = (body ?? "").matchAll(/#(\d+)/gu);
  const left = [...new Set([...named].map((match) => Number(match[1])))];

  return { accepts: ACCEPT.includes(first), left };
}

/** Whether the comment says one word of `ACCEPT` and nothing more: `Ok.` does, `ok?` and `ok, but rename it` do not. */
export function isBare(body: string | null): boolean {
  return ACCEPT.includes(saidIn(body).replaceAll(DRESS, "").toLowerCase());
}

/** Whether the owner wrote the comment himself: under his login, and through no app, as an agent of his writes. */
export function isOwners(comment: ApiDecisionComment, owner: string): boolean {
  return comment.user?.login === owner && comment.performed_via_github_app === null;
}

/** Whether the comment reads as it was posted: an approval is what he posted, and an edit says something else. */
const isAsPosted = ({ created_at, updated_at }: ApiDecisionComment): boolean =>
  created_at === updated_at;

/** Whether the issue is a brief: labelled `brief` and opened by `github-actions[bot]`, which no agent writes as. */
export function isBrief(issue: ApiIssue): boolean {
  return (
    issue.pull_request === undefined &&
    issue.user?.login === BOT &&
    issue.labels.some((label) => label.name === BRIEF_LABEL)
  );
}

/** What the comment does to one pull request: approved, left waiting by name, or not as the brief listed it. */
export type Verdict = "accepted" | "left" | "already" | "stale" | "late";

/** The words of `ACCEPT`, as a reply quotes them. */
const WORDS = ACCEPT.map((word) => `\`${word}\``).join(", ");

/**
 * Whether the owner approved the head these check runs are on: by an `ok`, whose gate may still run, or by his label,
 * which the gate tells from one an agent put.
 */
const isApproved = (pull: ApiListedPull, runs: readonly ApiCheckRun[]): boolean =>
  approvalsIn(runs).length > 0 ||
  (pull.labels.some((label) => label.name === APPROVED_LABEL) &&
    stateOf("owner-gate", runs) === "completed/success");

/**
 * A pull request the brief lists at `item.sha`: accepted when it waits on the owner alone at that head now, and did by
 * the checks that had ended there when the brief was posted, so the brief listed it. `already` when he approved that
 * head before, `stale` when it moved or no longer waits, `late` when it waited only after the brief was posted.
 *
 * The owner gate runs again on the same head without a push, as when he takes an approval back: a run of it that ended
 * after the brief, or has not ended yet, leaves a pull request that waited waiting.
 */
export function judgePull(
  item: Item,
  pull: ApiListedPull,
  runs: readonly ApiCheckRun[],
  posted: Date,
  answer: Answer,
): Verdict {
  if (answer.left.includes(item.number)) return "left";

  if (pull.head.sha === item.sha && !waitsOnLabel(pull, runs) && isApproved(pull, runs)) {
    return "already";
  }

  const now = runs.filter((run) => run.name !== "owner-gate" || run.status === "completed");

  if (pull.state !== "open" || pull.head.sha !== item.sha || !waitsOnLabel(pull, now)) {
    return "stale";
  }

  const then = runs.filter(
    ({ completed_at: at }) => at !== null && at !== undefined && new Date(at) <= posted,
  );

  return waitsOnLabel(pull, then) ? "accepted" : "late";
}

export interface Judged {
  readonly item: Item;
  readonly verdict: Verdict;
  /** Why the owner gate of an approved pull request did not start again, `null` when it did. */
  readonly unstarted?: string | null;
}

const WHAT: Readonly<Record<Verdict, string>> = {
  accepted: "Approved at the head listed",
  left: "Refused, left waiting",
  already: "Approved already",
  stale: "Not approved: it moved or no longer waits on you",
  late: "Not approved: it waited on you only after this brief",
};

/** A line per verdict, with its pull requests. */
const verdictLines = (judged: readonly Judged[], verdicts: readonly Verdict[]): string[] =>
  verdicts.flatMap((verdict) => {
    const numbers = judged.flatMap((one) =>
      one.verdict === verdict ? [`#${one.item.number}`] : [],
    );

    return numbers.length > 0 ? [`- ${WHAT[verdict]}: ${numbers.join(", ")}`] : [];
  });

const unstartedLines = (judged: readonly Judged[]): string[] =>
  judged.flatMap((one) =>
    one.unstarted === undefined || one.unstarted === null
      ? []
      : [
          `- #${one.item.number}: its owner gate did not start again, so it stays red and comes back in the next brief: ${one.unstarted}`,
        ],
  );

/** The section the brief's body ends with once the owner decided: no marker, so `itemsOf` reads none of it. */
export function decisionOf(
  gesture: Pick<Gesture, "kind" | "html_url">,
  judged: readonly Judged[],
): string {
  return [
    `## Decision of [your ${gesture.kind}](${gesture.html_url})`,
    "",
    ...verdictLines(judged, ["accepted", "left", "already", "stale", "late"]),
    ...unstartedLines(judged),
  ].join("\n");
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

/** The comment, or the event that put `human-approved` on an issue, `null` for any other event. */
async function gestureOf(
  gh: Gh,
  repo: string,
  id: number,
  kind: Gesture["kind"],
): Promise<Gesture | null> {
  if (kind === "comment") {
    return {
      kind,
      ...(await json<ApiDecisionComment>(gh, `repos/${repo}/issues/comments/${id}`)),
    };
  }

  const event = await json<ApiLabelEvent>(gh, `repos/${repo}/issues/events/${id}`);

  return event.event === "labeled" && event.label?.name === APPROVED_LABEL
    ? {
        kind,
        id,
        html_url: `${event.issue.html_url}#event-${id}`,
        issue_url: event.issue.url,
        created_at: event.created_at,
        updated_at: event.created_at,
        body: ACCEPT[0] ?? null,
        user: event.actor,
        performed_via_github_app: event.performed_via_github_app,
      }
    : null;
}

/** The `external_id` of an `APPROVAL` check run, which names what approved the head: `gesturedBy` reads it back. */
const markOf = ({ kind, id }: Pick<Gesture, "kind" | "id">): string =>
  kind === "label" ? `label ${id}` : `${id}`;

/** The gesture a mark names, `null` when it names none or GitHub holds it no more, as a comment he deleted. */
async function gesturedBy(
  gh: Gh,
  repo: string,
  mark: string | null | undefined,
): Promise<Gesture | null> {
  const [, label, id] = /^(label )?(\d+)$/u.exec(mark ?? "") ?? [];

  if (id === undefined) return null;

  try {
    return await gestureOf(gh, repo, Number(id), label === undefined ? "comment" : "label");
  } catch (error) {
    // `gh` prints GitHub's answer on its stderr.
    if (error instanceof Error && "stderr" in error && String(error.stderr).includes("HTTP 404")) {
      return null;
    }

    throw error;
  }
}

/** The issue the gesture is on: a brief, or a pull request a comment is on; `null` for any other. */
async function placeOf(gh: Gh, repo: string, gesture: Gesture): Promise<ApiBrief | null> {
  const number = /\/issues\/(\d+)$/u.exec(gesture.issue_url)?.[1];

  if (number === undefined) return null;

  const issue = await json<ApiBrief>(gh, `repos/${repo}/issues/${number}`);
  const onPull = issue.pull_request !== undefined && gesture.kind === "comment";

  return onPull || isBrief(issue) ? issue : null;
}

/**
 * Whether the pull request was at its head when the owner wrote: GitHub had created a run of its owner gate there, which
 * each push to a pull request starts. GitHub dates a run itself; a commit carries the date its author gave it.
 */
async function sawHead(
  gh: Gh,
  repo: string,
  { head }: Pick<ApiListedPull, "head">,
  gesture: Gesture,
): Promise<boolean> {
  const { workflow_runs } = await json<ApiWorkflowRuns>(
    gh,
    `repos/${repo}/actions/workflows/owner-gate.yml/runs?head_sha=${head.sha}&per_page=100`,
  );

  return workflow_runs.some(
    (run) =>
      run.head_branch === head.ref && new Date(run.created_at) <= new Date(gesture.created_at),
  );
}

async function post(gh: Gh, repo: string, issue: number, body: string): Promise<void> {
  await gh([
    "api",
    "-X",
    "POST",
    `repos/${repo}/issues/${issue}/comments`,
    "--silent",
    "-f",
    `body=${body}`,
  ]);
}

/** Answers the gesture where it was made. */
const reply = (gh: Gh, repo: string, issue: number, gesture: Gesture, what: string) =>
  post(gh, repo, issue, `[This ${gesture.kind}](${gesture.html_url}) ${what}`);

/**
 * Starts a new run of the owner gate on the pull request, as `dev` holds it: a re-run of an earlier run would replay
 * the workflow of the commit that run started from. The workflow's own token starts no run, so the CLI does it as the
 * factory's App (`restartAsApp`).
 */
export type Restart = (pr: number) => Promise<void>;

/** Starts the owner gate of the pull request again: why it did not start, `null` when it did. */
async function unstartedBy(restart: Restart, number: number): Promise<string | null> {
  try {
    await restart(number);

    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Marks the head as approved by the gesture and starts its owner gate again: why it did not start, `null` when it did. */
async function approve(
  gh: Gh,
  restart: Restart,
  repo: string,
  gesture: Gesture,
  { number, sha }: { readonly number: number; readonly sha: string },
  place: string,
): Promise<string | null> {
  await gh([
    "api",
    "-X",
    "POST",
    `repos/${repo}/check-runs`,
    "--silent",
    "-f",
    `name=${APPROVAL}`,
    "-f",
    `head_sha=${sha}`,
    "-f",
    "status=completed",
    "-f",
    "conclusion=success",
    "-f",
    `external_id=${markOf(gesture)}`,
    "-f",
    `output[title]=Approved by ${gesture.user?.login ?? ""} on ${place}`,
    "-f",
    `output[summary]=${gesture.html_url}`,
  ]);

  return await unstartedBy(restart, number);
}

/** Acts on the owner's comment, or on the event of his label on a brief, and says what it did. */
export async function decide(
  gh: Gh,
  restart: Restart,
  repo: string,
  owner: string,
  id: number,
  kind: Gesture["kind"] = "comment",
): Promise<readonly string[]> {
  const gesture = await gesturedBy(gh, repo, markOf({ kind, id }));
  const what = `${kind} ${id}`;

  if (gesture === null) return [`${what}: GitHub holds it no more`];

  if (gesture.user?.login !== owner) return [`${what}: not ${owner}'s`];

  if (!answerOf(gesture.body).accepts) {
    return [`${what}: its first word is none of ${ACCEPT.join(", ")}`];
  }

  const place = await placeOf(gh, repo, gesture);

  if (place === null) return [`${what}: on no brief and no pull request`];

  if (!isOwners(gesture, owner)) {
    const app = gesture.performed_via_github_app?.slug ?? "";

    await reply(
      gh,
      repo,
      place.number,
      gesture,
      `approves nothing: it came through the app \`${app}\`, as an agent's does, and only what ${owner} posts on GitHub without an app approves.`,
    );

    return [`${what}: not written by ${owner} without an app`];
  }

  if (!isAsPosted(gesture)) {
    await reply(
      gh,
      repo,
      place.number,
      gesture,
      "approves nothing: it was edited after it was posted. Approve in a new comment.",
    );

    return [`${what}: edited since it was posted`];
  }

  return place.pull_request === undefined
    ? await decideOnBrief(gh, restart, repo, place, gesture)
    : [await decideOnPull(gh, restart, repo, place.number, gesture)];
}

/**
 * Ends what these comments or labels of the owner approved on the pull request, or on each one the brief lists: their
 * check runs stop saying success, and the owner gate starts again, which finds no approval but another that holds.
 */
export async function withdraw(
  gh: Gh,
  restart: Restart,
  repo: string,
  on: number,
  kind: Gesture["kind"],
  ids: readonly number[],
): Promise<readonly string[]> {
  const marks = ids.map((id) => markOf({ kind, id }));
  const place = await json<ApiBrief>(gh, `repos/${repo}/issues/${on}`);

  const listed =
    place.pull_request === undefined
      ? itemsOf(place.body ?? "").flatMap((item) => (item.kind === "pull" ? [item.number] : []))
      : [on];

  const ended: number[] = [];
  const lines: string[] = [];
  const unstarted: string[] = [];

  for (const number of listed) {
    const { state, head } = await json<ApiListedPull>(gh, `repos/${repo}/pulls/${number}`);

    if (state !== "open") continue;

    const taken = approvalsIn(await runsOf(gh, repo, head.sha)).filter((run) =>
      marks.includes(run.external_id ?? ""),
    );

    if (taken.length === 0) continue;

    for (const { id } of taken) {
      await gh([
        "api",
        "-X",
        "PATCH",
        `repos/${repo}/check-runs/${id}`,
        "--silent",
        "-f",
        "conclusion=neutral",
      ]);
    }

    const why = await unstartedBy(restart, number);

    ended.push(number);
    lines.push(`#${number}: the ${kind} approves ${head.sha} no more, ${gateLine(why)}`);

    if (why !== null) {
      unstarted.push(
        `- #${number}: its owner gate did not start again, so it can still merge: ${why}`,
      );
    }
  }

  if (ended.length === 0) return [`#${on}: the ${kind} approved no open pull request`];

  const numbers = ended.map((number) => `#${number}`).join(", ");

  if (place.pull_request === undefined) {
    await writeOnBrief(
      gh,
      repo,
      place,
      `## Your ${kind}, taken back\n\n- It approves no more: ${numbers}`,
    );
  }

  if (unstarted.length > 0) {
    await post(
      gh,
      repo,
      on,
      `The ${kind} you took back approves ${numbers} no more:\n\n${unstarted.join("\n")}`,
    );
  }

  return lines;
}

/** Acts on the owner's `human-approved` put on his brief, or taken off it. */
export async function decideOnLabel(
  gh: Gh,
  restart: Restart,
  repo: string,
  owner: string,
  brief: number,
): Promise<readonly string[]> {
  const events = (
    await pagesOf<Omit<ApiLabelEvent, "issue">[]>(
      gh,
      `repos/${repo}/issues/${brief}/events?per_page=100`,
    )
  )
    .flat()
    .filter(
      ({ event, label }) =>
        (event === "labeled" || event === "unlabeled") && label?.name === APPROVED_LABEL,
    );

  const last = events.at(-1);

  if (last?.event === "labeled") return await decide(gh, restart, repo, owner, last.id, "label");

  return await withdraw(
    gh,
    restart,
    repo,
    brief,
    "label",
    events.map(({ id }) => id),
  );
}

/** Why an `ok` on the pull request approves nothing, `null` when it approves it as the owner's label would. */
async function refusalOn(
  gh: Gh,
  repo: string,
  pull: ApiListedPull,
  gesture: Gesture,
): Promise<string | null> {
  const labels = pull.labels.map((label) => label.name);
  const trunk = pull.base.repo.default_branch;

  if (!isBare(gesture.body)) {
    return `it says more than ${WORDS}. One of these words alone, in a new comment, approves a pull request, or the label \`${APPROVED_LABEL}\``;
  }

  if (pull.state !== "open") return "this pull request is no longer open";

  if (pull.base.ref !== trunk) {
    return `this pull request is against \`${pull.base.ref}\`, and only one against \`${trunk}\` waits on an approval`;
  }

  if (labels.includes("needs-human")) {
    return "the factory stopped this pull request. It waits on a comment that says what to do, then on `needs-human` off, and on an approval after that";
  }

  if (!(await sawHead(gh, repo, pull, gesture))) {
    return `its last commit, \`${pull.head.sha.slice(0, 7)}\`, reached GitHub after it. Approve it again once you have seen that commit`;
  }

  // Until the owner gate has ended on the head, its tier label may still be an earlier head's.
  return labels.includes("tier:low") &&
    stateOf("owner-gate", await runsOf(gh, repo, pull.head.sha)).startsWith("completed/")
    ? "a `tier:low` pull request waits on no approval. It merges by itself once it is ready and green, or by your hand when its auto-merge is off, as on a major update"
    : null;
}

/** Acts on the owner's `ok` on a pull request. */
async function decideOnPull(
  gh: Gh,
  restart: Restart,
  repo: string,
  number: number,
  gesture: Gesture,
): Promise<string> {
  const pull = await json<ApiListedPull>(gh, `repos/${repo}/pulls/${number}`);
  const refusal = await refusalOn(gh, repo, pull, gesture);

  if (refusal !== null) {
    await reply(gh, repo, number, gesture, `approves nothing: ${refusal}.`);

    return `#${number}: not approved, ${refusal}`;
  }

  const { sha } = pull.head;
  const unstarted = await approve(gh, restart, repo, gesture, { number, sha }, "its pull request");

  if (unstarted !== null) {
    await reply(
      gh,
      repo,
      number,
      gesture,
      `approves \`${sha.slice(0, 7)}\`, but its owner gate did not start again, so it stays red until you add \`${APPROVED_LABEL}\`: ${unstarted}`,
    );
  }

  return approvedLine(number, sha, unstarted);
}

const gateLine = (unstarted: string | null): string =>
  unstarted === null
    ? "its owner gate starts again"
    : `its owner gate did not start again: ${unstarted}`;

const approvedLine = (number: number, sha: string, unstarted: string | null): string =>
  `#${number}: approved at ${sha}, ${gateLine(unstarted)}`;

/** Ends the brief's body with a section: no marker, so `itemsOf` reads none of it. */
async function writeOnBrief(gh: Gh, repo: string, brief: ApiBrief, section: string): Promise<void> {
  await gh([
    "api",
    "-X",
    "PATCH",
    `repos/${repo}/issues/${brief.number}`,
    "--silent",
    "-f",
    `body=${brief.body ?? ""}\n\n${section}`,
  ]);
}

/** Acts on the owner's `ok` on his brief. */
async function decideOnBrief(
  gh: Gh,
  restart: Restart,
  repo: string,
  brief: ApiBrief,
  gesture: Gesture,
): Promise<readonly string[]> {
  const answer = answerOf(gesture.body);
  const posted = new Date(brief.created_at);
  const judged: Judged[] = [];
  const lines: string[] = [];

  for (const item of itemsOf(brief.body ?? "")) {
    if (item.kind !== "pull" || item.sha === null) continue;

    const { number, sha } = item;
    const pull = await json<ApiListedPull>(gh, `repos/${repo}/pulls/${number}`);
    const verdict = judgePull(item, pull, await runsOf(gh, repo, sha), posted, answer);

    if (verdict !== "accepted") {
      judged.push({ item, verdict });
      lines.push(`#${number}: ${verdict}`);
      continue;
    }

    const unstarted = await approve(
      gh,
      restart,
      repo,
      gesture,
      { number, sha },
      `brief #${brief.number}`,
    );

    judged.push({ item, verdict, unstarted });
    lines.push(approvedLine(number, sha, unstarted));
  }

  if (judged.length === 0) {
    await reply(
      gh,
      repo,
      brief.number,
      gesture,
      "approves nothing: this brief lists no pull request that waits on you.",
    );

    return [`#${brief.number}: lists no pull request that waits`];
  }

  await writeOnBrief(gh, repo, brief, decisionOf(gesture, judged));

  // The body tells no one it changed: what he approved and did not get is worth a comment.
  const missed = [...verdictLines(judged, ["stale", "late"]), ...unstartedLines(judged)];

  if (missed.length > 0) {
    await reply(
      gh,
      repo,
      brief.number,
      gesture,
      `does not approve all this brief lists:\n\n${missed.join("\n")}`,
    );
  } else if (judged.every(({ verdict }) => verdict === "left")) {
    await reply(
      gh,
      repo,
      brief.number,
      gesture,
      "approves nothing: it names each pull request this brief lists, which leaves them all waiting.",
    );
  }

  return lines;
}

/** Whether an `APPROVAL` check run on the head names a comment of the owner's that approves the pull request there. */
export async function gate(
  gh: Gh,
  repo: string,
  owner: string,
  pr: number,
  head: string,
): Promise<string | null> {
  for (const mark of approvalsIn(await runsOf(gh, repo, head))) {
    const gesture = await gesturedBy(gh, repo, mark.external_id);

    if (gesture === null || !isOwners(gesture, owner) || !isAsPosted(gesture)) continue;

    const place = await placeOf(gh, repo, gesture);

    if (place === null) continue;

    const answer = answerOf(gesture.body);

    const holds =
      place.pull_request === undefined
        ? answer.accepts &&
          (gesture.kind === "comment" ||
            place.labels.some((label) => label.name === APPROVED_LABEL)) &&
          !answer.left.includes(pr) &&
          new Date(gesture.created_at) >= new Date(place.created_at) &&
          itemsOf(place.body ?? "").some(
            (item) => item.kind === "pull" && item.number === pr && item.sha === head,
          )
        : place.number === pr &&
          isBare(gesture.body) &&
          (await sawHead(
            gh,
            repo,
            await json<ApiListedPull>(gh, `repos/${repo}/pulls/${pr}`),
            gesture,
          ));

    if (holds) return gesture.html_url;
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
      readonly command: "decide";
      readonly repo: string;
      readonly owner: string;
      /** The brief he labelled. */
      readonly brief: number;
    }
  | {
      readonly command: "withdraw";
      readonly repo: string;
      readonly owner: string;
      readonly comment: number;
      /** The pull request or the brief the comment is on, or was. */
      readonly on: number;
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

  if (command === "decide" && f4 === undefined && a !== undefined && NUMBER.test(a)) {
    if (f3 === "--comment") return { command, repo, owner, comment: Number(a) };

    return f3 === "--label" ? { command, repo, owner, brief: Number(a) } : null;
  }

  if (extra.length > 0 || a === undefined || b === undefined || !NUMBER.test(a)) return null;

  if (command === "withdraw" && f3 === "--comment" && f4 === "--on" && NUMBER.test(b)) {
    return { command, repo, owner, comment: Number(a), on: Number(b) };
  }

  if (command === "gate" && f3 === "--pr" && f4 === "--head" && /^[0-9a-f]{40}$/u.test(b)) {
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
      "usage: bun ./scripts/ci/owner-decision.ts decide --repo <owner/name> --owner <login> (--comment <id> | --label <brief>)\n" +
        "       bun ./scripts/ci/owner-decision.ts withdraw --repo <owner/name> --owner <login> --comment <id> --on <number>\n" +
        "       bun ./scripts/ci/owner-decision.ts gate --repo <owner/name> --owner <login> --pr <number> --head <sha>",
    );
    process.exit(2);
  }

  const { repo, owner } = parsed;

  if (parsed.command === "gate") {
    const approved = await gate(ghCli, repo, owner, parsed.pr, parsed.head);

    console.log(
      approved === null
        ? `owner-decision: no ok of ${owner} approves #${parsed.pr} at ${parsed.head}`
        : `owner-decision: approved by ${owner}, ${approved}`,
    );
    process.exit(approved === null ? 1 : 0);
  }

  const restart = restartAsApp(fetch, appEnv(), repo);
  let lines: readonly string[];

  if (parsed.command === "withdraw") {
    lines = await withdraw(ghCli, restart, repo, parsed.on, "comment", [parsed.comment]);
  } else if ("comment" in parsed) {
    lines = await decide(ghCli, restart, repo, owner, parsed.comment);
  } else {
    lines = await decideOnLabel(ghCli, restart, repo, owner, parsed.brief);
  }

  for (const line of lines) console.log(`owner-decision: ${line}`);
}
