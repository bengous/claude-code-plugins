#!/usr/bin/env bun

/**
 * The one mention of the owner on a pull request that waits on his `human-approved` label alone. No check of the
 * gate runs when `test` or `review` turns green, so `owner-mention.yml` runs this each time CI, the review or the
 * owner gate ends, from `dev`:
 *
 *   bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch>
 *
 * It reads every open pull request against the base, a Worker's like a session's, as GitHub's REST API returns
 * them, and decides here, never in a `--jq` filter. A ready one labelled `tier:human`, without `human-approved` or
 * `needs-human`, whose newest `test` and `review` runs of GitHub Actions on its head are green and whose
 * `owner-gate` has ended on that head, gets one comment. The comment carries `<!-- factory:owner-waits <head> -->`:
 * a check that runs again on the same head finds it and posts none. It comes from `github-actions[bot]`, which
 * notifies the owner; one under his own login, as the Worker and his sessions write, would not.
 */

import { $ } from "bun";

export const BOT = "github-actions[bot]";

/** The app whose check runs count: a run another app reports under the same name does not. */
export const ACTIONS_APP = "github-actions";

/** A pull request as `GET /repos/{repo}/pulls` returns it, the fields read here. */
export interface ApiPull {
  readonly number: number;
  readonly draft: boolean;
  readonly head: { readonly sha: string };
  readonly labels: readonly { readonly name: string }[];
}

/** A check run as `GET /repos/{repo}/commits/{sha}/check-runs` returns it, the fields read here. */
export interface ApiCheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly app: { readonly slug: string } | null;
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

export type Decision =
  | { readonly kind: "mention"; readonly body: string }
  | { readonly kind: "skip"; readonly why: string };

export type Gh = (args: readonly string[]) => Promise<string>;

export function markerOf(head: string): string {
  return `<!-- factory:owner-waits ${head} -->`;
}

/** `status/conclusion` of the newest run of GitHub Actions named `name`, `none` when there is none. */
export function stateOf(name: string, runs: readonly ApiCheckRun[]): string {
  const newest = runs
    .filter((run) => run.name === name && run.app?.slug === ACTIONS_APP)
    .reduce<ApiCheckRun | null>(
      (last, run) => (last === null || run.id > last.id ? run : last),
      null,
    );

  return newest === null ? "none" : `${newest.status}/${newest.conclusion ?? ""}`;
}

/** Whether the pull request at its head waits on the owner's label alone, and the comment that says so. */
export function decide(
  pull: ApiPull,
  runs: readonly ApiCheckRun[],
  comments: readonly ApiComment[],
  owner: string,
): Decision {
  if (pull.draft) return { kind: "skip", why: "a draft" };

  const labels = pull.labels.map((label) => label.name);

  if (
    !labels.includes("tier:human") ||
    labels.includes("human-approved") ||
    labels.includes("needs-human")
  ) {
    return {
      kind: "skip",
      why: `labels [${labels.join(",")}]: not a tier:human pull request that waits for human-approved`,
    };
  }

  const test = stateOf("test", runs);
  const review = stateOf("review", runs);
  // Until the owner gate has ended on the head, its tier label may still be an earlier head's.
  const gate = stateOf("owner-gate", runs);

  if (
    test !== "completed/success" ||
    review !== "completed/success" ||
    !gate.startsWith("completed/")
  ) {
    return {
      kind: "skip",
      why: `test ${test}, review ${review}, owner-gate ${gate}: not waiting on the label alone`,
    };
  }

  const head = pull.head.sha;
  const marker = markerOf(head);

  if (
    comments.some((comment) => comment.user?.login === BOT && (comment.body ?? "").includes(marker))
  ) {
    return { kind: "skip", why: `${owner} was already mentioned on ${head}` };
  }

  return {
    kind: "mention",
    body: `@${owner} \`test\` and \`review\` are green on ${head}: this pull request waits on your \`human-approved\` label alone.\n\n${marker}`,
  };
}

/** Every page of a listing, as `gh api --paginate --slurp` gives them: one JSON array of the pages. */
async function pagesOf<Page>(gh: Gh, path: string): Promise<Page[]> {
  // SAFETY: `--slurp` wraps the pages of `path` in one array, and each page has the shape GitHub's REST API
  // documents for that endpoint, which the caller names as `Page`.
  return JSON.parse(await gh(["api", "--paginate", "--slurp", path])) as Page[];
}

/** Mentions the owner on each pull request that waits on him alone, and says what it did with each. */
export async function mention(
  gh: Gh,
  repo: string,
  owner: string,
  base: string,
): Promise<string[]> {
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

    const decision = decide(pull, runs, comments, owner);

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
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, owner, f3, base, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--owner" || f3 !== "--base" || extra.length > 0) return null;

  if (repo === undefined || owner === undefined || base === undefined) return null;

  return { repo, owner, base };
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch>",
    );
    process.exit(2);
  }

  for (const line of await mention(ghCli, parsed.repo, parsed.owner, parsed.base)) {
    console.log(`owner-mention: ${line}`);
  }
}
