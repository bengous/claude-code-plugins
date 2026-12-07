#!/usr/bin/env bun

/**
 * Signs the verdict of the owner gate with the factory's GitHub App, so that the ruleset of the default branch can
 * require it from the App alone. A check run written by GitHub Actions can be stood in for by any workflow a pull
 * request adds: its job, given `actions: write`, can delete the run of the real gate, whose check run goes with it,
 * and report a green one of the same name. A pull request's workflow holds no key of the App, since the key lives in
 * an environment only the default branch reaches, so it can neither write nor delete a check run the App wrote.
 * `owner-gate.yml` runs it from the default branch, in the job whose verdict it signs:
 *
 *   bun .github/factory/signed-check.ts open --repo <owner/name> --check <gate> --head <sha>
 *   bun .github/factory/signed-check.ts close --repo <owner/name> --id <check run id> --conclusion <job status>
 *
 * `open`, at the start of the job, writes `<gate> (signed)` on the head, in progress, and prints its id; `close`, at
 * its end, gives it the job's status. Each run opens a check run of its own, so the newest run of the gate is the
 * newest signed one, the one GitHub reads. A job that never closes leaves it in progress, which holds the merge.
 * The App's id and key come from `APP_ID` and `APP_PRIVATE_KEY`; each call mints an installation token scoped to the
 * repository and revokes it.
 */

import { createSign } from "node:crypto";

/** A request whose body is a string and whose headers a record: every call here sends JSON text, and `call` spreads the headers into its own. */
export type TextRequest = Omit<RequestInit, "body" | "headers"> & {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export type Fetch = (url: string, init: TextRequest) => Promise<Response>;

export interface Env {
  readonly api: string;
  readonly appId: string;
  readonly appPrivateKey: string;
  readonly nowSeconds: number;
}

/** The name of the check run that signs `gate`, which the ruleset requires from the App. */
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

function base64url(text: string | Buffer): string {
  return Buffer.from(text).toString("base64url");
}

/** The JSON Web Token an App signs to ask for an installation token: valid ten minutes, back-dated one for clock drift. */
export function appJwt(appId: string, privateKey: string, nowSeconds: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));

  const payload = base64url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId }),
  );

  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey);

  return `${header}.${payload}.${base64url(signature)}`;
}

/** The body of GitHub's answer, or an error that carries its status and body. */
export async function call(fetch: Fetch, url: string, init: TextRequest): Promise<string> {
  const response = await fetch(url, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...init.headers,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`${init.method ?? "GET"} ${url}: HTTP ${response.status}: ${text}`);
  }

  return text;
}

/** The headers of a request made as the factory's App. */
export type AppHeaders = Readonly<{ authorization: string }>;

/** Runs `use` with an installation token of the App, scoped to the repository, then revokes it. */
export async function withAppToken<T>(
  fetch: Fetch,
  env: Env,
  repo: string,
  use: (app: AppHeaders) => Promise<T>,
): Promise<T> {
  if (env.appId === "" || env.appPrivateKey === "") {
    throw new Error(
      "the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set in the environment factory: the owner creates the App and sets them there",
    );
  }

  const jwt = { authorization: `Bearer ${appJwt(env.appId, env.appPrivateKey, env.nowSeconds)}` };

  // SAFETY: GET /repos/{repo}/installation returns the App's installation on the repository, which carries its id.
  const installation = JSON.parse(
    await call(fetch, `${env.api}/repos/${repo}/installation`, { headers: jwt }),
  ) as { readonly id: number };

  // SAFETY: POST /app/installations/{id}/access_tokens returns the new token in `token`.
  const { token } = JSON.parse(
    await call(fetch, `${env.api}/app/installations/${installation.id}/access_tokens`, {
      method: "POST",
      headers: jwt,
      body: JSON.stringify({ repositories: [repo.split("/")[1]] }),
    }),
  ) as { readonly token: string };

  const app = { authorization: `Bearer ${token}` };

  try {
    return await use(app);
  } finally {
    // A token left unrevoked expires within the hour: a failed revoke must not hide what the call did.
    try {
      await call(fetch, `${env.api}/installation/token`, { method: "DELETE", headers: app });
    } catch (error) {
      console.log(`::warning::${error instanceof Error ? error.message : String(error)}`);
    }
  }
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

/** The page of the run that signs, which the check run links to. */
function runUrl(): string | undefined {
  const server = process.env["GITHUB_SERVER_URL"];
  const repo = process.env["GITHUB_REPOSITORY"];
  const run = process.env["GITHUB_RUN_ID"];

  if (server === undefined || repo === undefined || run === undefined) return undefined;

  return `${server}/${repo}/actions/runs/${run}`;
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun .github/factory/signed-check.ts open --repo <owner/name> --check <gate> --head <sha>\n" +
        "       bun .github/factory/signed-check.ts close --repo <owner/name> --id <id> --conclusion success|failure|cancelled",
    );
    process.exit(2);
  }

  const env: Env = {
    api: process.env["GITHUB_API_URL"] ?? "https://api.github.com",
    appId: process.env["APP_ID"] ?? "",
    appPrivateKey: process.env["APP_PRIVATE_KEY"] ?? "",
    nowSeconds: Math.floor(Date.now() / 1000),
  };

  try {
    if (parsed.kind === "open") {
      console.log(await open(fetch, env, parsed.repo, parsed.gate, parsed.head, runUrl()));
    } else {
      await close(fetch, env, parsed.repo, parsed.id, parsed.conclusion);
    }
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
