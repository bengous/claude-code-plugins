#!/usr/bin/env bun

/**
 * Signs the verdict of a gate with the factory's GitHub App, so that the ruleset of `dev` can require it from the App
 * alone. A check run written by GitHub Actions can be stood in for by any workflow a pull request adds: its job can
 * delete the run of the real gate, whose check run goes with it, and report a green one of the same name. A pull
 * request's workflow holds no key of the App, so it can neither write nor delete a check run the App wrote.
 * `owner-gate.yml` and `review.yml` run it from `dev`, in the job whose verdict it signs:
 *
 *   bun ./scripts/ci/signed-check.ts open --repo <owner/name> --check <gate> --head <sha>
 *   bun ./scripts/ci/signed-check.ts close --repo <owner/name> --id <check run id> --conclusion <job status>
 *
 * `open`, at the start of the job, writes `<gate> (signed)` on the head, in progress, and prints its id; `close`, at
 * its end, gives it the job's status. Each run opens a check run of its own, so the newest run of the gate is the
 * newest signed one, the one GitHub reads, whichever run ends last. A job that never closes leaves it in progress,
 * which holds the merge.
 */

import { appEnv, call, type Env, type Fetch, withAppToken } from "./arm-auto-merge.ts";

/** The name of the check run that signs `gate`, which the ruleset of `dev` requires from the App. */
export function signedName(gate: string): string {
  return `${gate} (signed)`;
}

/** The statuses a job ends with (`job.status`), each the conclusion of its signed check run. */
export const CONCLUSIONS = ["success", "failure", "cancelled"] as const;

export type Conclusion = (typeof CONCLUSIONS)[number];

export type Args =
  | { readonly kind: "open"; readonly repo: string; readonly gate: string; readonly head: string }
  | {
      readonly kind: "close";
      readonly repo: string;
      readonly id: number;
      readonly conclusion: Conclusion;
    };

const REPO = /^[^/\s]+\/[^/\s]+$/u;

const isConclusion = (value: string): value is Conclusion =>
  CONCLUSIONS.some((conclusion) => conclusion === value);

export function parseArgs(args: readonly string[]): Args | null {
  const [kind, f1, repo, f2, value, f3, last, ...extra] = args;

  if (f1 !== "--repo" || repo === undefined || !REPO.test(repo) || extra.length > 0) return null;

  if (kind === "open" && f2 === "--check" && f3 === "--head") {
    if (value === undefined || !/^[a-z][a-z-]*$/u.test(value)) return null;

    if (last === undefined || !/^[0-9a-f]{40}$/u.test(last)) return null;

    return { kind, repo, gate: value, head: last };
  }

  if (kind === "close" && f2 === "--id" && f3 === "--conclusion") {
    if (value === undefined || !/^[1-9][0-9]*$/u.test(value)) return null;

    if (last === undefined || !isConclusion(last)) return null;

    return { kind, repo, id: Number(value), conclusion: last };
  }

  return null;
}

/** The page of the run that signs, which the check run links to. */
function runUrl(): string | undefined {
  const server = process.env["GITHUB_SERVER_URL"];
  const repo = process.env["GITHUB_REPOSITORY"];
  const run = process.env["GITHUB_RUN_ID"];

  if (server === undefined || repo === undefined || run === undefined) return undefined;

  return `${server}/${repo}/actions/runs/${run}`;
}

/** The body of `POST /repos/{repo}/check-runs`, the fields written here. */
interface NewCheckRun {
  readonly name: string;
  readonly head_sha: string;
  readonly status: "in_progress";
  readonly output: { readonly title: string; readonly summary: string };
  details_url?: string;
}

/** Opens the signed check run of `gate` on `head`, in progress, and returns its id. */
export function open(
  fetch: Fetch,
  env: Env,
  repo: string,
  gate: string,
  head: string,
  details: string | undefined,
): Promise<number> {
  const body: NewCheckRun = {
    name: signedName(gate),
    head_sha: head,
    status: "in_progress",
    output: {
      title: `${gate} is running`,
      summary: `The factory's App signs the verdict of ${gate} on this commit once its run ends.`,
    },
  };

  if (details !== undefined) body.details_url = details;

  return withAppToken(fetch, env, repo, async (app) => {
    // SAFETY: POST /repos/{repo}/check-runs returns the check run it created, which carries its id.
    const created = JSON.parse(
      await call(fetch, `${env.api}/repos/${repo}/check-runs`, {
        method: "POST",
        headers: app,
        body: JSON.stringify(body),
      }),
    ) as { readonly id: number };

    return created.id;
  });
}

/** Gives the signed check run `id` the status its job ended with. */
export async function close(
  fetch: Fetch,
  env: Env,
  repo: string,
  id: number,
  conclusion: Conclusion,
): Promise<void> {
  await withAppToken(fetch, env, repo, (app) =>
    call(fetch, `${env.api}/repos/${repo}/check-runs/${id}`, {
      method: "PATCH",
      headers: app,
      body: JSON.stringify({
        status: "completed",
        conclusion,
        output: {
          title: `Its run ended: ${conclusion}`,
          summary: "The factory's App signed the verdict of the run this check links to.",
        },
      }),
    }),
  );
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/signed-check.ts open --repo <owner/name> --check <gate> --head <sha>\n" +
        "       bun ./scripts/ci/signed-check.ts close --repo <owner/name> --id <id> --conclusion success|failure|cancelled",
    );
    process.exit(2);
  }

  try {
    if (parsed.kind === "open") {
      console.log(await open(fetch, appEnv(), parsed.repo, parsed.gate, parsed.head, runUrl()));
    } else {
      await close(fetch, appEnv(), parsed.repo, parsed.id, parsed.conclusion);
    }
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
