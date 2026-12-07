#!/usr/bin/env bun

/**
 * The net under GitHub's auto-merge. GitHub sometimes leaves a pull request open whose auto-merge is armed and whose
 * every rule is met: #502 and #745 sat green, approved and armed until the owner merged them by hand, while others
 * under the same rules merged within seconds, and GitHub records no reason. `merge-net.yml` runs this from the base
 * branch each time CI, the review or the owner gate ends:
 *
 *   bun ./scripts/ci/merge-net.ts --repo <owner/name> --base <branch>
 *
 * It reads, with `GH_TOKEN`, every open pull request against the base whose auto-merge is armed, and keeps those
 * GitHub reports it can merge now, by their `mergeable_state`. When there are none it stops there. Otherwise it waits
 * a minute, so that GitHub's own auto-merge goes first, reads them again, and has the factory's App merge each one
 * still open, armed, mergeable and at the head it read before, with `expectedHeadOid`: a push meanwhile makes GitHub
 * refuse. The ruleset judges that merge as it judges auto-merge's, so the App merges nothing a rule still holds.
 */

import {
  appEnv,
  call,
  type Env,
  type Fetch,
  listOf,
  mutate,
  withAppToken,
} from "./arm-auto-merge.ts";

/** How long GitHub's own auto-merge gets before the App merges in its place. */
export const GRACE_MS = 60_000;

/** A pull request as `GET /repos/{repo}/pulls` returns it, the fields read here. */
export interface ApiListedPull {
  readonly number: number;
  readonly node_id: string;
  readonly draft: boolean;
  readonly head: { readonly sha: string };
  readonly auto_merge: object | null;
}

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiPullState {
  readonly state: string;
  readonly merged: boolean;
  readonly head: { readonly sha: string };
  readonly auto_merge: object | null;
  readonly mergeable_state: string;
}

/**
 * The `mergeable_state` values under which GitHub merges a pull request now: every required check green, every
 * rule met; `unstable` when a check no rule requires failed.
 */
export const MERGEABLE: ReadonlySet<string> = new Set(["clean", "unstable"]);

/** GitHub computes `mergeable_state` once asked: `unknown` until then. */
export const UNKNOWN = "unknown";

export const MERGE_AT_HEAD =
  "mutation($id: ID!, $head: GitObjectID!) { mergePullRequest(input: { pullRequestId: $id, mergeMethod: SQUASH, expectedHeadOid: $head }) { clientMutationId } }";

/** Whether the pull request is still open and armed at `head`, in one of the `states` given. */
export function stalled(pull: ApiPullState, head: string, states: ReadonlySet<string>): boolean {
  return (
    pull.state === "open" &&
    pull.head.sha === head &&
    pull.auto_merge !== null &&
    states.has(pull.mergeable_state)
  );
}

/** Merges, as the App, each armed pull request GitHub left open though it can merge it, and says what it did. */
export async function net(
  fetch: Fetch,
  env: Env,
  repo: string,
  base: string,
  sleep: (ms: number) => Promise<void>,
): Promise<string[]> {
  const actions = { authorization: `Bearer ${env.githubToken}` };

  const stateOf = async (pull: number): Promise<ApiPullState> =>
    // SAFETY: GET /repos/{repo}/pulls/{n} returns a pull request, whose documented shape holds these fields.
    JSON.parse(
      await call(fetch, `${env.api}/repos/${repo}/pulls/${pull}`, { headers: actions }),
    ) as ApiPullState;

  const armed = (
    await listOf<ApiListedPull>(
      fetch,
      `${env.api}/repos/${repo}/pulls?state=open&base=${base}&per_page=100`,
      actions,
    )
  ).filter((pull) => !pull.draft && pull.auto_merge !== null);

  // The first read starts GitHub's computation of a state still unknown, which the second read, a minute on, gets.
  const firstStates = await Promise.all(armed.map(async (pull) => await stateOf(pull.number)));

  const candidates = armed.filter((pull, at) => {
    const state = firstStates[at];

    return state !== undefined && stalled(state, pull.head.sha, new Set([...MERGEABLE, UNKNOWN]));
  });

  if (candidates.length === 0) {
    return [`no armed pull request against ${base} that GitHub can merge now`];
  }

  await sleep(GRACE_MS);

  const states = await Promise.all(candidates.map(async (pull) => await stateOf(pull.number)));
  const lines: string[] = [];

  const left = candidates.filter((pull, at) => {
    const state = states[at];

    if (state !== undefined && stalled(state, pull.head.sha, MERGEABLE)) return true;

    lines.push(
      `#${pull.number}: ${state?.merged === true ? "merged by GitHub's auto-merge" : `left as it is, ${state?.state ?? "unread"}, ${state?.mergeable_state ?? "unread"}`}`,
    );

    return false;
  });

  if (left.length === 0) return lines;

  const merged = await withAppToken(
    fetch,
    env,
    repo,
    async (app) =>
      await Promise.all(
        left.map(async (pull) => {
          const refusal = await mutate(fetch, env.graphql, app, MERGE_AT_HEAD, pull.node_id, {
            head: pull.head.sha,
          });

          if (refusal === null) {
            return `#${pull.number}: green and armed, still open after ${GRACE_MS / 1000} s, merged by the App at ${pull.head.sha}`;
          }

          // GitHub's own auto-merge can land between the second read and the mutation.
          if ((await stateOf(pull.number)).merged) {
            return `#${pull.number}: merged by GitHub's auto-merge`;
          }

          throw new Error(`GitHub refused to merge #${pull.number}: ${refusal}`);
        }),
      ),
  );

  return [...lines, ...merged];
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
    console.error("usage: bun ./scripts/ci/merge-net.ts --repo <owner/name> --base <branch>");
    process.exit(2);
  }

  try {
    const lines = await net(fetch, appEnv(), parsed.repo, parsed.base, async (ms) => {
      await Bun.sleep(ms);
    });

    for (const line of lines) console.log(`merge-net: ${line}`);
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
