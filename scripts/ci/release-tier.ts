#!/usr/bin/env bun

/**
 * The tier of the daily release's pull request, which no move of the owner started and no review reads: `low` when
 * the factory's App opened it from a `release/` branch, wrote every commit of it, and it holds nothing but what a
 * release writes, `human` when it holds anything else. `owner-gate.yml` runs it from `dev` on every pull request:
 *
 *   bun ./scripts/ci/release-tier.ts --repo <owner/name> --pr <n> --head <sha>
 *
 * A release writes versions raised in `plugin.json`, the catalog and the README's table, each on a line otherwise as it
 * was, and sections added to a plugin's `CHANGELOG.md`, no line of it taken away. It prints the tier, and writes `tier`
 * and `reason` to `GITHUB_OUTPUT`; for any other pull request it writes neither, and the gate judges it as before. Any
 * failure to read gives `human`.
 */

import { appendFileSync } from "node:fs";

import { call, type Fetch, listOf, RELEASE_BRANCH } from "./arm-auto-merge.ts";

/** The factory's App, whose key only a run on `dev` reads: `daily-release.yml` opens the pull request with it. */
export const FACTORY_APP = "bengous-agents[bot]";

/** GitHub's own login as the committer of a commit it wrote through its API, and signed. */
const GITHUB_COMMITTER = "web-flow";

const CHANGELOG = /^[^/]+\/CHANGELOG\.md$/u;

const VERSIONED =
  /^(?:\.claude-plugin\/marketplace\.json|README\.md|[^/]+\/\.claude-plugin\/plugin\.json)$/u;

const VERSION = /(?<![\d.])(\d+)\.(\d+)\.(\d+)(?![\d.])/gu;

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiPull {
  readonly user: { readonly login: string } | null;
  readonly head: {
    readonly ref: string;
    readonly sha: string;
    readonly repo: { readonly full_name: string } | null;
  };
}

/** A commit of `GET /repos/{repo}/pulls/{n}/commits`, the fields read here. */
export interface ApiCommit {
  readonly author: { readonly login: string } | null;
  readonly committer: { readonly login: string } | null;
  readonly commit: { readonly verification: { readonly verified: boolean } };
}

/** A file of `GET /repos/{repo}/pulls/{n}/files`, the fields read here; GitHub leaves `patch` out of a large one. */
export interface ApiFile {
  readonly filename: string;
  readonly status: string;
  readonly patch?: string;
}

export interface Verdict {
  readonly tier: "low" | "human";
  readonly reason: string;
}

/** Whether the factory's App opened the pull request as a release, on this repository. */
export function isRelease(pull: ApiPull, repo: string): boolean {
  return (
    pull.user?.login === FACTORY_APP &&
    pull.head.ref.startsWith(RELEASE_BRANCH) &&
    pull.head.repo?.full_name === repo
  );
}

function isRaised(from: string, to: string): boolean {
  const [a, b] = [from, to].map((line) =>
    [...line.matchAll(VERSION)].map((found) => found.slice(1).map(Number)),
  );

  const steps = (a ?? []).map((version, index) =>
    version.map((part, at) => (b?.[index]?.[at] ?? 0) - part).find((step) => step !== 0),
  );

  return (
    from.replaceAll(VERSION, "x.y.z") === to.replaceAll(VERSION, "x.y.z") &&
    steps.every((step) => step === undefined || step > 0) &&
    steps.some((step) => step !== undefined)
  );
}

/** Why the file holds more than a release writes, or null when it does not. */
export function foreignTo({ filename, status, patch }: ApiFile): string | null {
  if (patch === undefined) return `${filename}: GitHub gives no diff of it`;

  const lines = patch.split("\n").filter((line) => !line.startsWith("\\"));
  const removed = lines.filter((line) => line.startsWith("-")).map((line) => line.slice(1));
  const added = lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));

  if (CHANGELOG.test(filename)) {
    if (status !== "added" && status !== "modified") return `${filename} is ${status}`;

    return removed.length === 0 ? null : `${filename} loses a line`;
  }

  if (!VERSIONED.test(filename)) return `${filename} is no file a release writes`;

  if (status !== "modified") return `${filename} is ${status}`;

  const raised =
    removed.length === added.length &&
    removed.every((line, index) => isRaised(line, added[index] ?? ""));

  return raised ? null : `${filename} changes more than versions raised`;
}

function human(reason: string): Verdict {
  return { tier: "human", reason };
}

export function tierOf(commits: readonly ApiCommit[], files: readonly ApiFile[]): Verdict {
  const written = commits.every(
    ({ author, committer, commit }) =>
      author?.login === FACTORY_APP &&
      committer?.login === GITHUB_COMMITTER &&
      commit.verification.verified,
  );

  if (commits.length === 0 || !written) {
    return human(`a release with a commit ${FACTORY_APP} did not write`);
  }

  if (files.length === 0) return human("a release that changes no file");

  const foreign = files.flatMap((file) => foreignTo(file) ?? []);

  return foreign.length === 0
    ? {
        tier: "low",
        reason: "a release: versions raised and changelog sections added, nothing else",
      }
    : human(`a release that holds more than one: ${foreign.join("; ")}`);
}

export interface Args {
  readonly repo: string;
  readonly pr: number;
  readonly head: string;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, pr, f3, head, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--pr" || f3 !== "--head" || extra.length > 0) return null;

  if (repo === undefined || !/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;

  if (pr === undefined || !/^[1-9][0-9]*$/u.test(pr)) return null;

  if (head === undefined || !/^[0-9a-f]{40}$/u.test(head)) return null;

  return { repo, pr: Number(pr), head };
}

/** The tier of the pull request at `head`, or null when it is no release or moved past that head. */
export async function judge(
  fetch: Fetch,
  { api, token }: { readonly api: string; readonly token: string },
  { repo, pr, head }: Args,
): Promise<Verdict | null> {
  const headers = { authorization: `Bearer ${token}` };
  const url = `${api}/repos/${repo}/pulls/${pr}`;

  // SAFETY: GET /repos/{repo}/pulls/{n} returns a pull request, whose documented shape holds the fields of ApiPull.
  const pull = JSON.parse(await call(fetch, url, { headers })) as ApiPull;

  if (!isRelease(pull, repo) || pull.head.sha !== head) return null;

  try {
    const [commits, files] = await Promise.all([
      listOf<ApiCommit>(fetch, `${url}/commits?per_page=100`, headers),
      listOf<ApiFile>(fetch, `${url}/files?per_page=100`, headers),
    ]);

    return tierOf(commits, files);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);

    return human(`a release that does not read: ${why}`);
  }
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/release-tier.ts --repo <owner/name> --pr <number> --head <sha>",
    );
    process.exit(2);
  }

  const env = {
    api: process.env["GITHUB_API_URL"] ?? "https://api.github.com",
    token: process.env["GH_TOKEN"] ?? "",
  };

  const verdict = await judge(fetch, env, parsed);

  if (verdict === null) {
    console.log(`release-tier: #${parsed.pr} is no release of ${FACTORY_APP}`);
  } else {
    console.log(`release-tier: ${verdict.tier}: ${verdict.reason}`);

    const output = process.env["GITHUB_OUTPUT"];

    if (output !== undefined) {
      // On one line, a path or an error that holds a line break included: a line of its own would be an output of its own.
      const reason = verdict.reason.replaceAll(/\s+/gu, " ");

      appendFileSync(output, `tier=${verdict.tier}\nreason=${reason}\n`);
    }
  }
}
