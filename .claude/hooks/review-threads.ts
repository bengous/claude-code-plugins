#!/usr/bin/env bun

/**
 * Stop hook, run in the background with `asyncRewake`: wakes the session while a review thread of its branch's pull
 * request waits on its answer, since GitHub merges only once every thread is resolved and nothing else makes the
 * author answer one.
 *
 * A thread waits on the author while it is not resolved, unless it is an `**Important**` finding the author already
 * answered: that one stays open for the next round, as `CLAUDE.md` asks. A Nit answered and left open still waits.
 *
 * On the owner's machine the review lands minutes after the turn that pushed or marked the pull request ready has
 * ended, and nothing wakes an idle session: the hook waits for the round's recap on the head (`roundEnded`), then
 * reads the threads. A cloud session reads them once, at its Stop: auto-fix already wakes it on each review.
 *
 * Exit 2 wakes Claude with the list on stderr, even when the session is idle; it tells the same set of threads once,
 * so an answer the session chose not to give cannot wake it in a loop. Any other ending is silent.
 */

import { join } from "node:path";

import { writeAtomic } from "../../tools/platform/fs.ts";
import { gitRead } from "../../tools/platform/git.ts";
import { run } from "../../tools/platform/process.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import { checkoutRoot, gitDiscoveryEnv } from "./checkout.ts";
import { HOOK_EXIT, inCloudSession } from "./hook-io.ts";
import { parseStopInput } from "./stop-gates.ts";
import { FORK_FLAG, repoOf } from "./stop-publish.ts";

export type Gh = (args: readonly string[]) => Promise<string>;

/** One comment of a review thread, oldest first. */
export interface ThreadComment {
  readonly login: string;
  readonly body: string;
  readonly url: string;
}

/** A review thread, read through GraphQL on the owner's machine or through the cloud's REST route. */
export interface Thread {
  /** What resolves it: the thread's GraphQL id, or the id of its first comment in a cloud session. */
  readonly id: string;
  readonly resolved: boolean;
  readonly path: string;
  readonly comments: readonly ThreadComment[];
}

/** The open pull request of a branch, the fields read here. */
export interface Pull {
  readonly number: number;
  readonly draft: boolean;
  readonly sha: string;
}

const POLL_MS = 30_000;

/** How long the hook waits for the review on the owner's machine; settings give it 25 minutes in all. */
const WAIT_MS = 20 * 60_000;

/** The file, in the checkout's git directory, that holds the set of threads already told. */
const TOLD_FILE = "review-threads-told";

/**
 * Whether the thread waits on the author: not resolved, and either a Nit, which is answered and resolved, or one
 * whose last word is still its first author's.
 */
export function waitsOnAuthor(thread: Thread): boolean {
  if (thread.resolved) return false;

  const first = thread.comments[0];
  const last = thread.comments.at(-1);

  if (first === undefined || last === undefined) return false;

  if (!first.body.trimStart().startsWith("**Important**")) return true;

  return last.login === first.login;
}

/** The line that names a thread: its file, its first comment's link and its first line. */
function lineOf(thread: Thread): string {
  const first = thread.comments[0];
  const said = (first?.body ?? "").split("\n")[0]?.slice(0, 160) ?? "";

  return `- \`${thread.path}\` (thread ${thread.id}): ${first?.url ?? ""}\n  ${said}`;
}

/** How a thread is resolved where the session runs. */
export function resolveCommand(repo: string, pull: number, cloud: boolean): string {
  return cloud
    ? `gh api -X POST repos/${repo}/pulls/${pull}/ccr/comments/<thread>/resolve`
    : `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "<thread>"}) { thread { isResolved } } }'`;
}

/** What wakes the session: the threads that wait on it and what to do with each. */
export function wakeMessage(
  repo: string,
  pull: Pull,
  waiting: readonly Thread[],
  cloud: boolean,
): string {
  return [
    `Pull request #${pull.number} of ${repo} has ${waiting.length} review thread(s) waiting on your answer; GitHub merges it only once every thread is resolved.`,
    "Answer each one in its thread: fixed, with the commit that fixes it, pushed; or declined, with your reason in one line. A Nit that names a real defect of the change is fixed like an Important finding. Then resolve the thread, except an Important finding you dispute, which stays open for the next round.",
    `Resolve with: ${resolveCommand(repo, pull.number, cloud)}`,
    ...waiting.map((thread) => lineOf(thread)),
  ].join("\n");
}

/** The key of the set of threads told: the same key is not told twice. */
export function toldKey(pull: Pull, waiting: readonly Thread[]): string {
  return `#${pull.number} ${waiting
    .map((thread) => thread.id)
    .toSorted()
    .join(",")}`;
}

/** The open pull request of the branch, or null. */
export async function pullOf(gh: Gh, repo: string, branch: string): Promise<Pull | null> {
  const owner = repo.split("/")[0] ?? "";
  const head = encodeURIComponent(`${owner}:${branch}`);

  // SAFETY: `GET /repos/{repo}/pulls` answers an array of pull requests, of which these fields are read.
  const pulls = JSON.parse(await gh(["api", `repos/${repo}/pulls?state=open&head=${head}`])) as {
    number: number;
    draft: boolean;
    head: { sha: string };
  }[];

  const pull = pulls[0];

  return pull === undefined ? null : { number: pull.number, draft: pull.draft, sha: pull.head.sha };
}

/** When the pull request was last marked ready, or null when it never was a draft. */
async function readyAtOf(gh: Gh, repo: string, pull: number): Promise<string | null> {
  // SAFETY: `--slurp` wraps the pages of `GET .../issues/{n}/events` in one array of arrays of events.
  const pages = JSON.parse(
    await gh(["api", "--paginate", "--slurp", `repos/${repo}/issues/${pull}/events?per_page=100`]),
  ) as { event: string; created_at: string }[][];

  return (
    pages
      .flat()
      .filter((event) => event.event === "ready_for_review")
      .map((event) => event.created_at)
      .toSorted()
      .at(-1) ?? null
  );
}

/** The marker each round's recap carries: one review of `github-actions[bot]` per round, on the head it read. */
const ROUND_MARKER = "<!-- factory:round ";

const REVIEWER = "github-actions[bot]";

/**
 * Whether the round the head waits for has ended: the review posted its recap (`Tour n/3`) on that head since the pull
 * request was last marked ready. Its check runs tell less: a push to a draft leaves a `review` run that holds the draft,
 * a ready cancels the run it replaces, and both end before the round has posted anything. A round that fails before
 * its verdict posts no recap: the wait's budget bounds it.
 */
export async function roundEnded(gh: Gh, repo: string, pull: Pull): Promise<boolean> {
  // SAFETY: `--slurp` wraps the pages of `GET .../pulls/{n}/reviews` in one array of arrays of reviews.
  const pages = JSON.parse(
    await gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/${pull.number}/reviews?per_page=100`,
    ]),
  ) as {
    user: { login: string } | null;
    body: string | null;
    commit_id: string;
    submitted_at: string;
  }[][];

  const recaps = pages
    .flat()
    .filter(
      (review) =>
        review.user?.login === REVIEWER &&
        (review.body ?? "").includes(ROUND_MARKER) &&
        review.commit_id === pull.sha,
    );

  if (recaps.length === 0) return false;

  const readyAt = await readyAtOf(gh, repo, pull.number);

  return readyAt === null || recaps.some((review) => review.submitted_at > readyAt);
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $pr: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
    reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor }
      nodes { id isResolved path comments(first: 100) { nodes { author { login } body url } } } }
  } } }`;

interface GraphPage {
  readonly data: {
    readonly repository: {
      readonly pullRequest: {
        readonly reviewThreads: {
          readonly nodes: readonly {
            readonly id: string;
            readonly isResolved: boolean;
            readonly path: string;
            readonly comments: {
              readonly nodes: readonly {
                readonly author: { readonly login: string } | null;
                readonly body: string;
                readonly url: string;
              }[];
            };
          }[];
        };
      };
    };
  };
}

/** The threads through GraphQL, as on the owner's machine. */
async function graphThreads(gh: Gh, repo: string, pull: number): Promise<Thread[]> {
  const [owner, name] = repo.split("/");

  // SAFETY: `--slurp` wraps the pages of `THREADS_QUERY` in one array, each in the shape `GraphPage` names.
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
  ) as GraphPage[];

  return pages
    .flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes)
    .map((node) => ({
      id: node.id,
      resolved: node.isResolved,
      path: node.path,
      comments: node.comments.nodes.map((comment) => ({
        login: comment.author?.login ?? "",
        body: comment.body,
        url: comment.url,
      })),
    }));
}

/** The threads through the cloud's REST route, which names no body: the comments come from REST. */
async function cloudThreads(gh: Gh, repo: string, pull: number): Promise<Thread[]> {
  // SAFETY: the cloud's `ccr/review_threads` answers one entry per thread with these fields.
  const threads = JSON.parse(
    await gh(["api", `repos/${repo}/pulls/${pull}/ccr/review_threads`]),
  ) as { resolved: boolean; path: string; comment_ids: number[] }[];

  // SAFETY: `--slurp` wraps the pages of `GET .../pulls/{n}/comments` in one array of arrays of review comments.
  const pages = JSON.parse(
    await gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${pull}/comments?per_page=100`]),
  ) as { id: number; user: { login: string } | null; body: string; html_url: string }[][];

  const byId = new Map(pages.flat().map((comment) => [comment.id, comment]));

  return threads.map((thread) => ({
    id: String(thread.comment_ids[0] ?? ""),
    resolved: thread.resolved,
    path: thread.path,
    comments: thread.comment_ids.flatMap((id) => {
      const comment = byId.get(id);

      return comment === undefined
        ? []
        : [{ login: comment.user?.login ?? "", body: comment.body, url: comment.html_url }];
    }),
  }));
}

/** The review threads of the pull request, read the way the session's GitHub access allows. */
export function threadsOf(gh: Gh, repo: string, pull: number, cloud: boolean): Promise<Thread[]> {
  return cloud ? cloudThreads(gh, repo, pull) : graphThreads(gh, repo, pull);
}

export interface Wake {
  readonly key: string;
  readonly message: string;
}

/**
 * What wakes the session about its branch's pull request, or null. Off the cloud, while the pull request is ready
 * and the round of its head has not ended, it waits for it, up to `waitMs`; the head is read again each time.
 */
export async function wakeOf(
  gh: Gh,
  repo: string,
  branch: string,
  cloud: boolean,
  sleep: (ms: number) => Promise<void>,
  waitMs = WAIT_MS,
): Promise<Wake | null> {
  for (let waited = 0; ; waited += POLL_MS) {
    const pull = await pullOf(gh, repo, branch);

    if (pull === null) return null;

    const reviewing = !cloud && !pull.draft && !(await roundEnded(gh, repo, pull));

    if (!reviewing || waited >= waitMs) {
      const waiting = (await threadsOf(gh, repo, pull.number, cloud)).filter((thread) =>
        waitsOnAuthor(thread),
      );

      return waiting.length === 0
        ? null
        : { key: toldKey(pull, waiting), message: wakeMessage(repo, pull, waiting, cloud) };
    }

    await sleep(POLL_MS);
  }
}

/**
 * Whether `key` is told for the first time, and records it in `file`: the same set of threads, told once, cannot wake
 * the session in a loop over an answer it chose not to give.
 */
export async function firstTelling(file: string, key: string): Promise<boolean> {
  const told = Bun.file(file);

  if ((await told.exists()) && (await told.text()) === key) return false;

  await writeAtomic(file, key);

  return true;
}

async function ghCli(args: readonly string[]): Promise<string> {
  const call = await run(["gh", ...args]);

  if (call.kind !== "exited" || call.code !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed`);
  }

  return call.stdout;
}

if (import.meta.main) {
  const input = parseStopInput(await Bun.stdin.text());

  if (input === null || input.planMode || process.env[FORK_FLAG] === "1") {
    process.exit(HOOK_EXIT.ALLOW);
  }

  try {
    const projectDir = process.env["CLAUDE_PROJECT_DIR"] ?? process.cwd();
    const checkout = await checkoutRoot(input.cwd, projectDir);
    const env = await gitDiscoveryEnv();
    const branch = await gitRead(["-C", checkout, "rev-parse", "--abbrev-ref", "HEAD"], { env });
    const repo = repoOf(await gitRead(["-C", checkout, "remote", "get-url", "origin"], { env }));

    if (repo === null || ["dev", "main", "HEAD"].includes(branch)) process.exit(HOOK_EXIT.ALLOW);

    const cloud = inCloudSession(process.env);
    const wake = await wakeOf(ghCli, repo, branch, cloud, (ms) => Bun.sleep(ms));

    if (wake === null) process.exit(HOOK_EXIT.ALLOW);

    const gitDir = await gitRead(["-C", checkout, "rev-parse", "--absolute-git-dir"], { env });

    if (!(await firstTelling(join(gitDir, TOLD_FILE), wake.key))) process.exit(HOOK_EXIT.ALLOW);

    console.error(wake.message);
    process.exit(HOOK_EXIT.BLOCK);
  } catch (error) {
    console.error(`review-threads: ${messageOf(error)}`);
    process.exit(HOOK_EXIT.ERROR);
  }
}
