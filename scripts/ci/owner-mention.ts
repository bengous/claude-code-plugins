#!/usr/bin/env bun

/**
 * The one mention of the owner on a pull request that waits on him alone: his `human-approved` label, or a merge
 * nothing armed. No check of the gate runs when `test` or `review` turns green, so `owner-mention.yml` runs this
 * each time CI, the review or the owner gate ends, from `dev`:
 *
 *   bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch>
 *
 * It reads every open pull request against the base, a Worker's like a session's, as GitHub's REST API returns
 * them, and decides here, never in a `--jq` filter. A ready one labelled `tier:human`, without `human-approved` or
 * `needs-human`, whose `test` and `review` of GitHub Actions on its head are green and whose `owner-gate` has
 * ended on that head, gets one comment. Each check is judged as GitHub's merge gate judges it: by its newest
 * workflow run, so a re-run of an older run that turns green does not hide a newer run that is red. So does a ready `tier:low` one, without `needs-human`,
 * whose `test`, `review` and `owner-gate` are green and whose auto-merge is not armed, such as a major update
 * Renovate leaves for the owner, and a `tier:human` one he labelled `human-approved` in that state: nothing else
 * would merge it, and nothing else would tell him. The comment carries `<!-- factory:owner-waits <head> -->`, or
 * `<!-- factory:owner-merge <head> -->` for a merge, so the label's mention does not stand for the merge's:
 * a check that runs again on the same head finds it and posts none. It comes from `github-actions[bot]`, which
 * notifies the owner; one under his own login, as the Worker and his sessions write, would not.
 *
 * With `--brief on`, the owner's brief (`owner-brief.ts`) lists each pull request that waits on his label, and this
 * posts no mention for it; the mention of a merge nothing armed stays. `--brief off`, the default, mentions both.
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

/** A pull request as `GET /repos/{repo}/pulls` returns it, the fields read here. */
export interface ApiPull {
  readonly number: number;
  readonly draft: boolean;
  readonly head: { readonly sha: string };
  readonly labels: readonly { readonly name: string }[];
  /** The armed auto-merge, `null` while none is. */
  readonly auto_merge: { readonly merge_method: string } | null;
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

export type Decision =
  | { readonly kind: "mention"; readonly body: string }
  | { readonly kind: "skip"; readonly why: string };

export type Gh = (args: readonly string[]) => Promise<string>;

/** What the owner's move is that the pull request waits on: his `human-approved` label, or his merge. */
export type Wait = "label" | "merge";

export function markerOf(head: string, wait: Wait = "label"): string {
  return `<!-- factory:${wait === "label" ? "owner-waits" : "owner-merge"} ${head} -->`;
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
 * without `human-approved` or `needs-human` nor his approval on the brief, `test` and `review` green, and its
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
    !approvedOnBrief(runs) &&
    stateOf("test", runs) === "completed/success" &&
    stateOf("review", runs) === "completed/success" &&
    // Until the owner gate has ended on the head, its tier label may still be an earlier head's.
    stateOf("owner-gate", runs).startsWith("completed/")
  );
}

/** Whether the pull request at its head waits on the owner alone, for his label or his merge, and the comment that says so. */
export function decide(
  pull: ApiPull,
  runs: readonly ApiCheckRun[],
  comments: readonly ApiComment[],
  owner: string,
  brief = false,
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

  let waits: string;
  let wait: Wait;

  if (
    labels.includes("tier:human") &&
    !labels.includes("human-approved") &&
    !approvedOnBrief(runs)
  ) {
    if (!waitsOnLabel(pull, runs)) {
      return { kind: "skip", why: `${checks}: not waiting on the label alone` };
    }

    if (brief) return { kind: "skip", why: "waits on the label alone: the owner's brief lists it" };

    waits = "waits on your `human-approved` label alone";
    wait = "label";
  } else if (
    (labels.includes("tier:low") || labels.includes("tier:human")) &&
    pull.auto_merge === null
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
      why: `labels [${labels.join(",")}], auto-merge ${pull.auto_merge === null ? "off" : "on"}: waits on nothing of the owner's`,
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

/** Mentions the owner on each pull request that waits on him alone, and says what it did with each. */
export async function mention(
  gh: Gh,
  repo: string,
  owner: string,
  base: string,
  brief = false,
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

    const decision = decide(pull, runs, comments, owner, brief);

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
  readonly brief: boolean;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, owner, f3, base, f4, brief, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--owner" || f3 !== "--base" || extra.length > 0) return null;

  if (repo === undefined || owner === undefined || base === undefined) return null;

  if (f4 === undefined) return { repo, owner, base, brief: false };

  if (f4 !== "--brief" || (brief !== "on" && brief !== "off")) return null;

  return { repo, owner, base, brief: brief === "on" };
}

function ghCli(args: readonly string[]): Promise<string> {
  return $`gh ${args}`.quiet().text();
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/owner-mention.ts --repo <owner/name> --owner <login> --base <branch> [--brief on|off]",
    );
    process.exit(2);
  }

  for (const line of await mention(ghCli, parsed.repo, parsed.owner, parsed.base, parsed.brief)) {
    console.log(`owner-mention: ${line}`);
  }
}
