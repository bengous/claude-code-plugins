#!/usr/bin/env bun

/**
 * Arms the auto-merge of a pull request, so that it lands once its checks are green with no one left to merge it:
 * what the `pr` skill runs after it opens or updates a pull request.
 *
 *   bun arm-auto-merge.ts <pull request URL>
 *
 * It prints one line, `auto-merge armed: <method>`, `auto-merge already armed: <method>` or
 * `auto-merge not armed: <why>`, and exits 0 on each: a repository that refuses auto-merge, in its settings or
 * because the pull request is already mergeable, still has its pull request opened. Exit 2: no pull request URL.
 *
 * The method is the first the repository allows of squash, merge and rebase. It arms through GraphQL's
 * `enablePullRequestAutoMerge`, which never merges on the spot, then, where GraphQL is closed, through the
 * REST route a Claude Code cloud session offers in its place. It imports only `node:` modules, so the skill
 * directory copied whole into another repository runs it there.
 */

import { spawnSync } from "node:child_process";

export interface GhResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type Gh = (args: readonly string[]) => GhResult;

export interface Target {
  readonly host: string;
  readonly repo: string;
  readonly number: number;
}

/** The pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
interface ApiPull {
  readonly node_id: string;
  readonly state: string;
  readonly auto_merge: { readonly merge_method: string } | null;
}

/** The repository as `GET /repos/{repo}` returns it, the fields read here; a token may see no `allow_*`. */
interface ApiRepo {
  readonly allow_auto_merge?: boolean;
  readonly allow_squash_merge?: boolean;
  readonly allow_merge_commit?: boolean;
  readonly allow_rebase_merge?: boolean;
}

export type Method = "squash" | "merge" | "rebase";

const PULL_URL = /^https:\/\/([^/\s]+)\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)\/?$/u;

const MUTATION =
  "mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { clientMutationId } }";

export function parseTarget(arg: string | undefined): Target | null {
  const match = PULL_URL.exec(arg ?? "");

  if (match === null) return null;

  const [, host = "", repo = "", number = ""] = match;

  return { host, repo, number: Number(number) };
}

/** The first method the repository allows of squash, merge and rebase; squash when the token sees none. */
export function methodOf(repo: ApiRepo): Method {
  if (repo.allow_squash_merge !== false) return "squash";

  if (repo.allow_merge_commit !== false) return "merge";

  return "rebase";
}

/** The first line of what `gh` said, with no `gh: ` prefix. */
function reasonOf(result: GhResult): string {
  const line = `${result.stderr}\n${result.stdout}`
    .split("\n")
    .map((text) => text.trim())
    .find((text) => text !== "");

  return (line ?? "gh failed with no message").replace(/^gh: /u, "");
}

/** Arms the pull request's auto-merge, and returns the one line that says what happened. */
export function arm(gh: Gh, target: Target): string {
  const host = target.host === "github.com" ? [] : ["--hostname", target.host];
  const api = (args: readonly string[]): GhResult => gh(["api", ...host, ...args]);

  const pullRead = api([`repos/${target.repo}/pulls/${target.number}`]);

  if (!pullRead.ok) return `auto-merge not armed: ${reasonOf(pullRead)}`;

  // SAFETY: GitHub's REST API documents this shape for `GET /repos/{repo}/pulls/{n}`.
  const pull = JSON.parse(pullRead.stdout) as ApiPull;

  if (pull.auto_merge !== null) return `auto-merge already armed: ${pull.auto_merge.merge_method}`;

  if (pull.state !== "open") return `auto-merge not armed: the pull request is ${pull.state}`;

  const repoRead = api([`repos/${target.repo}`]);

  if (!repoRead.ok) return `auto-merge not armed: ${reasonOf(repoRead)}`;

  // SAFETY: GitHub's REST API documents this shape for `GET /repos/{repo}`.
  const repo = JSON.parse(repoRead.stdout) as ApiRepo;

  if (repo.allow_auto_merge === false) {
    return `auto-merge not armed: ${target.repo} does not allow auto-merge in its settings`;
  }

  const method = methodOf(repo);

  const graphql = api([
    "graphql",
    "-f",
    `query=${MUTATION}`,
    "-f",
    `id=${pull.node_id}`,
    "-f",
    `method=${method.toUpperCase()}`,
  ]);

  if (graphql.ok) return `auto-merge armed: ${method}`;

  // A Claude Code cloud session refuses GraphQL and offers this route instead; anywhere else it is a 404.
  const rest = api([
    "-X",
    "PUT",
    `repos/${target.repo}/pulls/${target.number}/ccr/auto_merge`,
    "-f",
    `merge_method=${method}`,
  ]);

  if (rest.ok) return `auto-merge armed: ${method}`;

  const missing = /\b404\b|Not Found/u.test(`${rest.stderr}${rest.stdout}`);

  return `auto-merge not armed: ${reasonOf(missing ? graphql : rest)}`;
}

function ghCli(args: readonly string[]): GhResult {
  const run = spawnSync("gh", args, { encoding: "utf8" });

  return {
    ok: run.status === 0,
    stdout: run.stdout ?? "",
    stderr: run.error === undefined ? (run.stderr ?? "") : `gh did not run: ${run.error.message}`,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const target = args.length === 1 ? parseTarget(args[0]) : null;

  if (target === null) {
    console.error("usage: bun arm-auto-merge.ts <pull request URL>");
    process.exit(2);
  }

  console.log(arm(ghCli, target));
}
