#!/usr/bin/env bun

/**
 * Arms GitHub's auto-merge on a pull request against `dev`, with the token of the factory's GitHub App, so that no
 * agent has to remember to. A merge armed by the workflow's own `GITHUB_TOKEN` would start no `push` run of CI on
 * `dev`; one armed by an App does. `auto-merge.yml` runs it from `dev` when a pull request becomes one that can be
 * armed:
 *
 *   bun ./scripts/ci/arm-auto-merge.ts --repo <owner/name> --pull <number> --owner <login>
 *
 * It reads the pull request as it is now, with `GH_TOKEN`, and leaves alone a draft, which GitHub cannot arm, one
 * Renovate opened, which arms its own and leaves a major unarmed on purpose, a release's, which `scripts/release.ts`
 * merges itself once it has checked what `dev` gained meanwhile, one labelled `needs-human`, one the
 * factory stopped that the owner has not restarted with a comment of his own since, one from a fork and one already
 * armed. Otherwise it mints an installation token from `APP_ID` and `APP_PRIVATE_KEY`, scoped
 * to the repository, arms a squash merge with it and revokes it. A pull request already green, which GitHub refuses to
 * arm, it merges at once. Arming is not merging: the ruleset still requires
 * `test`, `review` and `owner-gate`, and a `tier:human` pull request still waits for the owner's approval.
 */

import { createSign } from "node:crypto";

export const RENOVATE = "renovate[bot]";

/**
 * The branch prefix of a release pull request, `RELEASE_BRANCH` of `scripts/release.ts`: the workflow checks out this
 * file alone, so it cannot import it.
 */
export const RELEASE_BRANCH = "release/";

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiPull {
  readonly node_id: string;
  readonly state: string;
  readonly draft: boolean;
  readonly user: { readonly login: string } | null;
  readonly labels: readonly { readonly name: string }[];
  readonly head: { readonly ref: string; readonly repo: { readonly full_name: string } | null };
  readonly auto_merge: object | null;
}

/** An event of the pull request's issue, as `GET /repos/{repo}/issues/{n}/events` returns it, the fields read here. */
export interface ApiIssueEvent {
  readonly event: string;
  readonly created_at: string;
  readonly label?: { readonly name: string };
}

/** A comment on the pull request's issue, as `GET /repos/{repo}/issues/{n}/comments` returns it, the fields read here. */
export interface ApiIssueComment {
  readonly created_at: string;
  readonly user: { readonly login: string } | null;
  /** The app the comment was posted through, `null` when a person posted it. */
  readonly performed_via_github_app: { readonly slug: string } | null;
}

/**
 * Whether a stop of the factory still holds the pull request: it was labelled `needs-human`, and the owner has not
 * commented on it since the last time, under his login with no app behind the comment. The label's removal alone
 * restarts nothing.
 */
export function stopHolds(
  events: readonly ApiIssueEvent[],
  comments: readonly ApiIssueComment[],
  owner: string,
): boolean {
  const stopped = events
    .filter((event) => event.event === "labeled" && event.label?.name === "needs-human")
    .at(-1)?.created_at;

  if (stopped === undefined) return false;

  return !comments.some(
    (comment) =>
      comment.user?.login === owner &&
      comment.performed_via_github_app === null &&
      Date.parse(comment.created_at) > Date.parse(stopped),
  );
}

export type Decision = { readonly kind: "arm" } | { readonly kind: "skip"; readonly why: string };

/** Whether the workflow arms the pull request, or why it leaves it as it is; `held` says whether a stop holds it. */
export function decide(pull: ApiPull, repo: string, held = false): Decision {
  if (pull.state !== "open") return { kind: "skip", why: `${pull.state}, not open` };

  if (pull.draft) return { kind: "skip", why: "a draft" };

  if (pull.user?.login === RENOVATE) {
    return { kind: "skip", why: "opened by Renovate, which arms its own" };
  }

  if (pull.head.ref.startsWith(RELEASE_BRANCH)) {
    return {
      kind: "skip",
      why: "a release, which scripts/release.ts merges after its check of dev",
    };
  }

  if (pull.labels.some((label) => label.name === "needs-human")) {
    return { kind: "skip", why: "labelled needs-human: the factory stopped it" };
  }

  if (held) {
    return { kind: "skip", why: "the factory stopped it, and the owner has not commented since" };
  }

  if (pull.head.repo?.full_name !== repo) {
    return { kind: "skip", why: "its branch is not in this repository" };
  }

  if (pull.auto_merge !== null) return { kind: "skip", why: "auto-merge already armed" };

  return { kind: "arm" };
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

/** A request whose body is a string and whose headers a record: every call here sends JSON text, and `call` spreads the headers into its own. */
export type TextRequest = Omit<RequestInit, "body" | "headers"> & {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export type Fetch = (url: string, init: TextRequest) => Promise<Response>;

export interface Env {
  readonly api: string;
  readonly graphql: string;
  readonly githubToken: string;
  readonly appId: string;
  readonly appPrivateKey: string;
  readonly nowSeconds: number;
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

export const ENABLE_AUTO_MERGE =
  "mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { clientMutationId } }";

export const MERGE =
  "mutation($id: ID!) { mergePullRequest(input: { pullRequestId: $id, mergeMethod: SQUASH }) { clientMutationId } }";

/** GitHub's refusal to arm a pull request that can merge now. */
export const CLEAN_STATUS = "clean status";

/** GitHub's refusal to arm a draft. */
export const DRAFT_STATUS = "is a draft";

/**
 * Runs a mutation on the pull request, `id`, with the `variables` its query names beside it, and returns GitHub's
 * refusal, `null` when it took it.
 */
export async function mutate(
  fetch: Fetch,
  url: string,
  headers: Readonly<Record<string, string>>,
  query: string,
  id: string,
  variables: Readonly<Record<string, string>> = {},
): Promise<string | null> {
  // SAFETY: a GraphQL response carries `errors` when the mutation failed, and answers HTTP 200 all the same.
  const result = JSON.parse(
    await call(fetch, url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables: { ...variables, id } }),
    }),
  ) as { readonly errors?: readonly { readonly message: string }[] };

  if (result.errors === undefined || result.errors.length === 0) return null;

  return result.errors.map((error) => error.message).join("; ");
}

/** Every item of a list endpoint, page after page, as the `next` link of each page leads to the following one. */
export async function listOf<Item>(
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

/** Arms the pull request when `decide` says so, and says what it did. */
export async function arm(
  fetch: Fetch,
  env: Env,
  repo: string,
  pull: number,
  owner: string,
): Promise<string> {
  const actions = { authorization: `Bearer ${env.githubToken}` };

  // SAFETY: GET /repos/{repo}/pulls/{n} returns a pull request, whose documented shape holds the fields of ApiPull.
  const current = JSON.parse(
    await call(fetch, `${env.api}/repos/${repo}/pulls/${pull}`, { headers: actions }),
  ) as ApiPull;

  const first = decide(current, repo);

  if (first.kind === "skip") return `#${pull}: left as it is, ${first.why}`;

  const issue = `${env.api}/repos/${repo}/issues/${pull}`;

  const [events, comments] = await Promise.all([
    listOf<ApiIssueEvent>(fetch, `${issue}/events?per_page=100`, actions),
    listOf<ApiIssueComment>(fetch, `${issue}/comments?per_page=100`, actions),
  ]);

  const decision = decide(current, repo, stopHolds(events, comments, owner));

  if (decision.kind === "skip") return `#${pull}: left as it is, ${decision.why}`;

  return await withAppToken(fetch, env, repo, async (app) => {
    const refusal = await mutate(fetch, env.graphql, app, ENABLE_AUTO_MERGE, current.node_id);

    if (refusal === null) return `#${pull}: auto-merge armed by the App`;

    // The review's `turn` job runs beside this one, and can turn the pull request back into a draft since it was read.
    if (refusal.includes(DRAFT_STATUS)) return `#${pull}: left as it is, a draft since it was read`;

    // GitHub arms no pull request whose required checks are already green: it merges it now, as auto-merge would.
    if (!refusal.includes(CLEAN_STATUS))
      throw new Error(`GitHub refused to arm #${pull}: ${refusal}`);

    const merge = await mutate(fetch, env.graphql, app, MERGE, current.node_id);

    if (merge !== null) throw new Error(`GitHub refused to merge #${pull}: ${merge}`);

    return `#${pull}: already green, merged by the App`;
  });
}

/** The headers of a request made as the factory's App. */
export type AppHeaders = Readonly<{ authorization: string }>;

/**
 * Runs `use` with an installation token of the factory's App, minted from `APP_ID` and `APP_PRIVATE_KEY` and scoped to
 * the repository, then revokes it. What the App does starts workflows, which the workflow's own `GITHUB_TOKEN` does not.
 */
export async function withAppToken<T>(
  fetch: Fetch,
  env: Env,
  repo: string,
  use: (app: AppHeaders) => Promise<T>,
): Promise<T> {
  if (env.appId === "" || env.appPrivateKey === "") {
    throw new Error(
      "the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set: the owner creates the App and sets them",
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
      body: JSON.stringify({
        // No permissions named: the token holds what the installation was given, so an App without `workflows`
        // still arms, and one given it later merges a pull request that changes a workflow too.
        repositories: [repo.split("/")[1]],
      }),
    }),
  ) as { readonly token: string };

  const app = { authorization: `Bearer ${token}` };

  try {
    return await use(app);
  } finally {
    // A token left unrevoked expires within the hour: a failed revoke must not hide what the mutation did.
    try {
      await call(fetch, `${env.api}/installation/token`, { method: "DELETE", headers: app });
    } catch (error) {
      console.log(`::warning::${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The `Env` of a workflow's step: GitHub's URLs, `GH_TOKEN`, and the App's `APP_ID` and `APP_PRIVATE_KEY`. */
export function appEnv(): Env {
  return {
    api: process.env["GITHUB_API_URL"] ?? "https://api.github.com",
    graphql: process.env["GITHUB_GRAPHQL_URL"] ?? "https://api.github.com/graphql",
    githubToken: process.env["GH_TOKEN"] ?? "",
    appId: process.env["APP_ID"] ?? "",
    appPrivateKey: process.env["APP_PRIVATE_KEY"] ?? "",
    nowSeconds: Math.floor(Date.now() / 1000),
  };
}

export interface Args {
  readonly repo: string;
  readonly pull: number;
  readonly owner: string;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [f1, repo, f2, pull, f3, owner, ...extra] = args;

  if (f1 !== "--repo" || f2 !== "--pull" || f3 !== "--owner" || extra.length > 0) return null;

  if (owner === undefined || !/^[A-Za-z0-9-]+$/u.test(owner)) return null;

  if (repo === undefined || !/^[^/]+\/[^/]+$/u.test(repo)) return null;

  if (pull === undefined || !/^[1-9][0-9]*$/u.test(pull)) return null;

  return { repo, pull: Number(pull), owner };
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed === null) {
    console.error(
      "usage: bun ./scripts/ci/arm-auto-merge.ts --repo <owner/name> --pull <number> --owner <login>",
    );
    process.exit(2);
  }

  try {
    console.log(
      `arm-auto-merge: ${await arm(fetch, appEnv(), parsed.repo, parsed.pull, parsed.owner)}`,
    );
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
