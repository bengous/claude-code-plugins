#!/usr/bin/env bun

/**
 * Runs the review again on each pull request whose last review failed before it reached a verdict: a job of
 * `review.yml` failed, on a token refused, the model's API down or a step broken on the default branch, before its verdict job
 * wrote a finding, so no round judged the content. Such a pull request stays red until something starts a new run. A
 * re-run of the failed run replays the workflow as it was then, broken version included; a new event runs
 * `review.yml` as the default branch holds it now. So the factory's App turns the pull request into a draft and marks it ready
 * again, which the workflow's own `GITHUB_TOKEN` cannot: GitHub starts no run on what that token does.
 * `review-relaunch.yml` runs it from the default branch once a review run succeeds or `review.yml` changes on the default branch, the two
 * signs that the review works again:
 *
 *   bun .github/factory/review-relaunch.ts --repo <owner/name> --base <branch>
 *
 * The verdict is read from the `::error::` line the verdict job writes, not from which job is red. A review that
 * wrote a finding, a third failed round or a stop is not run again: that verdict stands. Nor is one that held the
 * pull request and ran no round, a draft, a pull request labelled `needs-human`, one from a fork, or one whose review
 * is running. A failure before a verdict counts no failed round: `review.yml` counts a red `review` only where its
 * verdict job wrote one of those lines.
 */

import { type AppHeaders, call, type Fetch, withAppToken } from "./signed-check.ts";

/** GitHub's URLs, the workflow's `GITHUB_TOKEN` and the App's id and key. */
export interface Env {
  readonly api: string;
  readonly graphql: string;
  readonly githubToken: string;
  readonly appId: string;
  readonly appPrivateKey: string;
  readonly nowSeconds: number;
}

/** Every item of a list endpoint, page after page, as the `next` link of each page leads to the following one. */
async function listOf<Item>(
  fetch: Fetch,
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<Item[]> {
  const items: Item[] = [];
  let next: string | undefined = url;

  while (next !== undefined) {
    const response = await fetch(next, {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...headers,
      },
    });

    const text = await response.text();

    if (!response.ok) throw new Error(`GET ${next}: HTTP ${response.status}: ${text}`);

    // SAFETY: a list endpoint answers an array of the items its caller names as `Item`.
    items.push(...(JSON.parse(text) as Item[]));
    next = /<(?<url>[^>]+)>;\s*rel="next"/u.exec(response.headers.get("link") ?? "")?.groups?.[
      "url"
    ];
  }

  return items;
}

/** Runs a mutation on the pull request, and returns GitHub's refusal, `null` when it took it. */
async function mutate(
  fetch: Fetch,
  url: string,
  headers: AppHeaders,
  query: string,
  id: string,
): Promise<string | null> {
  // SAFETY: a GraphQL response carries `errors` when the mutation failed, and answers HTTP 200 all the same.
  const result = JSON.parse(
    await call(fetch, url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables: { id } }),
    }),
  ) as { readonly errors?: readonly { readonly message: string }[] };

  if (result.errors === undefined || result.errors.length === 0) return null;

  return result.errors.map((error) => error.message).join("; ");
}

/** The workflow whose runs are read and started again. */
export const REVIEW_WORKFLOW = ".github/workflows/review.yml";

/** The check of `review.yml` the ruleset requires: its verdict job. */
export const REVIEW_CHECK = "review";

/** An open pull request as `GET /repos/{repo}/pulls` lists it, the fields read here. */
export interface ApiOpenPull {
  readonly number: number;
  readonly node_id: string;
  readonly draft: boolean;
  readonly labels: readonly { readonly name: string }[];
  readonly head: { readonly sha: string; readonly repo: { readonly full_name: string } | null };
}

/** A check run as `GET .../check-runs` returns it, the fields read here. */
export interface ApiCheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly check_suite: { readonly id: number };
  readonly app: { readonly slug: string } | null;
}

/** A workflow run as `GET /repos/{repo}/actions/runs` returns it, the fields read here. */
export interface ApiWorkflowRun {
  readonly path: string;
  readonly status: string;
}

/** The newest `review` check run GitHub Actions wrote, the one GitHub judges the head by; `null` when there is none. */
export function latestReview(runs: readonly ApiCheckRun[]): ApiCheckRun | null {
  return runs
    .filter((run) => run.name === REVIEW_CHECK && run.app?.slug === "github-actions")
    .reduce<ApiCheckRun | null>((newest, run) => {
      if (newest === null) return run;

      if (run.check_suite.id !== newest.check_suite.id) {
        return run.check_suite.id > newest.check_suite.id ? run : newest;
      }

      return run.id > newest.id ? run : newest;
    }, null);
}

/** An annotation of a check run, as `GET /repos/{repo}/check-runs/{id}/annotations` returns it, the field read here. */
export interface ApiAnnotation {
  readonly message: string;
}

/**
 * The `::error::` lines `review.yml`'s verdict job writes once its round reached a verdict: a finding, the third
 * failed round, the stop, or `needs-human`. A red `review` that carries none failed before its verdict, whichever
 * job or step failed: the read job, or the verdict job on an API error or a filter broken on the default branch.
 */
export const VERDICT = /^(?:The review found|Third failed round|Stopped:|needs-human:)/u;

/** The `::error::` lines of the holds that run no round: a draft, another base, a fork, a pull request handed back. */
export const HOLD =
  /^(?:A draft is not reviewed|This pull request's base is not|A pull request from a fork|Back to draft, no round ran)/u;

export type Decision =
  | { readonly kind: "relaunch" }
  | { readonly kind: "skip"; readonly why: string };

/** What the pull request's own state says before its checks are read: `null` when they decide. */
export function precheck(pull: ApiOpenPull, repo: string): Decision | null {
  if (pull.draft) return { kind: "skip", why: "a draft, the worker's turn" };

  if (pull.labels.some((label) => label.name === "needs-human")) {
    return { kind: "skip", why: "labelled needs-human: the factory stopped it" };
  }

  if (pull.head.repo?.full_name !== repo) {
    return { kind: "skip", why: "its branch is not in this repository" };
  }

  return null;
}

/** Whether the review of a head is run again, from its review check runs, the annotations of the newest one and the head's workflow runs. */
export function decide(
  reviews: readonly ApiCheckRun[],
  annotations: readonly ApiAnnotation[],
  runs: readonly ApiWorkflowRun[],
): Decision {
  if (runs.some((run) => run.path === REVIEW_WORKFLOW && run.status !== "completed")) {
    return { kind: "skip", why: "a review is running" };
  }

  const latest = latestReview(reviews);

  if (latest === null) return { kind: "skip", why: "no review on its head" };

  if (latest.conclusion !== "failure") {
    return { kind: "skip", why: `its review ended ${latest.conclusion ?? latest.status}` };
  }

  if (annotations.some((annotation) => VERDICT.test(annotation.message))) {
    return { kind: "skip", why: "its review failed on the content: the verdict stands" };
  }

  if (annotations.some((annotation) => HOLD.test(annotation.message))) {
    return { kind: "skip", why: "its review held it, and ran no round" };
  }

  return { kind: "relaunch" };
}

export const TO_DRAFT =
  "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { clientMutationId } }";

export const TO_READY =
  "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }";

/** Decides every open pull request against `base`, starts the review of the ones a failure before a verdict left red, and says what it did, one line each. */
export async function relaunch(
  fetch: Fetch,
  env: Env,
  repo: string,
  base: string,
): Promise<string[]> {
  const actions = { authorization: `Bearer ${env.githubToken}` };
  const api = `${env.api}/repos/${repo}`;

  const pulls = await listOf<ApiOpenPull>(
    fetch,
    `${api}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`,
    actions,
  );

  const lines: string[] = [];
  const chosen: ApiOpenPull[] = [];

  for (const pull of pulls) {
    let decision = precheck(pull, repo);

    if (decision === null) {
      const checks = (url: string): Promise<readonly ApiCheckRun[]> =>
        call(fetch, url, { headers: actions }).then(
          // SAFETY: GET .../check-runs answers `{ check_runs }`, an array of check runs.
          (text) =>
            (JSON.parse(text) as { readonly check_runs: readonly ApiCheckRun[] }).check_runs,
        );

      const reviews = await checks(
        `${api}/commits/${pull.head.sha}/check-runs?check_name=${REVIEW_CHECK}&filter=all&per_page=100`,
      );

      const latest = latestReview(reviews);

      const annotations =
        latest === null
          ? []
          : await listOf<ApiAnnotation>(
              fetch,
              `${api}/check-runs/${latest.id}/annotations?per_page=100`,
              actions,
            );

      const runs = await call(fetch, `${api}/actions/runs?head_sha=${pull.head.sha}&per_page=100`, {
        headers: actions,
      }).then(
        // SAFETY: GET .../actions/runs answers `{ workflow_runs }`, an array of workflow runs.
        (text) =>
          (JSON.parse(text) as { readonly workflow_runs: readonly ApiWorkflowRun[] }).workflow_runs,
      );

      decision = decide(reviews, annotations, runs);
    }

    if (decision.kind === "relaunch") chosen.push(pull);
    else lines.push(`#${pull.number}: left as it is, ${decision.why}`);
  }

  if (chosen.length === 0) return lines;

  await withAppToken(fetch, env, repo, async (app) => {
    for (const pull of chosen) {
      const drafted = await mutate(fetch, env.graphql, app, TO_DRAFT, pull.node_id);

      if (drafted !== null) {
        lines.push(
          `::warning::#${pull.number}: GitHub refused to turn it into a draft: ${drafted}`,
        );
        continue;
      }

      // The pull request was ready: it must not stay a draft, which no round reads.
      const readied = await mutate(fetch, env.graphql, app, TO_READY, pull.node_id);

      lines.push(
        readied === null
          ? `#${pull.number}: its review failed before a verdict, run again by the App`
          : `::error::#${pull.number}: left a draft, GitHub refused to mark it ready again: ${readied}`,
      );
    }
  });

  return lines;
}

export interface Args {
  readonly repo: string;
  readonly base: string;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, base, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--base" || extra.length > 0) return null;

  if (repo === undefined || !/^[^/]+\/[^/]+$/u.test(repo)) return null;

  if (base === undefined || !/^[\w./-]+$/u.test(base)) return null;

  return { repo, base };
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun .github/factory/review-relaunch.ts --repo <owner/name> --base <branch>",
    );
    process.exit(2);
  }

  const env: Env = {
    api: process.env["GITHUB_API_URL"] ?? "https://api.github.com",
    graphql: process.env["GITHUB_GRAPHQL_URL"] ?? "https://api.github.com/graphql",
    githubToken: process.env["GH_TOKEN"] ?? "",
    appId: process.env["APP_ID"] ?? "",
    appPrivateKey: process.env["APP_PRIVATE_KEY"] ?? "",
    nowSeconds: Math.floor(Date.now() / 1000),
  };

  try {
    const lines = await relaunch(fetch, env, parsed.repo, parsed.base);

    for (const line of lines)
      console.log(line.startsWith("::") ? line : `review-relaunch: ${line}`);

    if (lines.some((line) => line.startsWith("::error::"))) process.exit(1);
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
