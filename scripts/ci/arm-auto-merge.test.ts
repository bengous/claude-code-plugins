import { describe, expect, test } from "bun:test";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";

import { parse } from "yaml";

import {
  type ApiPull,
  appJwt,
  arm,
  decide,
  type Env,
  type Fetch,
  parseArgs,
} from "./arm-auto-merge.ts";

const REPO = "o/r";

/** A pull request as GitHub returns it, with a field that is not read here beside the ones that are. */
function pull(fields: Partial<ApiPull> = {}): ApiPull & { readonly title: string } {
  return {
    title: "feat(x): y",
    node_id: "PR_node",
    state: "open",
    draft: false,
    user: { login: "bengous" },
    labels: [{ name: "tier:low" }],
    head: { repo: { full_name: REPO } },
    auto_merge: null,
    ...fields,
  };
}

describe("decide", () => {
  test("a ready pull request of this repository, not armed, is armed", () => {
    expect(decide(pull(), REPO)).toEqual({ kind: "arm" });
  });

  test.each<[string, Partial<ApiPull>, string]>([
    ["a draft", { draft: true }, "a draft"],
    ["Renovate's", { user: { login: "renovate[bot]" } }, "opened by Renovate, which arms its own"],
    [
      "a needs-human one",
      { labels: [{ name: "tier:low" }, { name: "needs-human" }] },
      "labelled needs-human: the factory stopped it",
    ],
    ["a fork's", { head: { repo: { full_name: "x/r" } } }, "its branch is not in this repository"],
    ["one whose fork is gone", { head: { repo: null } }, "its branch is not in this repository"],
    ["one already armed", { auto_merge: { merge_method: "squash" } }, "auto-merge already armed"],
    ["a closed one", { state: "closed" }, "closed, not open"],
  ])("%s is left as it is", (_, fields, why) => {
    expect(decide(pull(fields), REPO)).toEqual({ kind: "skip", why });
  });
});

describe("parseArgs", () => {
  test("reads the repository and the number", () => {
    expect(parseArgs(["--repo", REPO, "--pull", "12"])).toEqual({ repo: REPO, pull: 12 });
  });

  test.each([
    [[]],
    [["--repo", REPO]],
    [["--repo", "o", "--pull", "12"]],
    [["--repo", REPO, "--pull", "x"]],
    [["--repo", REPO, "--pull", "12", "extra"]],
  ])("refuses %p", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

test("appJwt signs, with the App's key, a token GitHub accepts for ten minutes back-dated one", () => {
  const [header, payload, signature] = appJwt("42", PEM, 1_000_000).split(".");

  expect(JSON.parse(Buffer.from(header ?? "", "base64url").toString())).toEqual({
    alg: "RS256",
    typ: "JWT",
  });
  expect(JSON.parse(Buffer.from(payload ?? "", "base64url").toString())).toEqual({
    iat: 999_940,
    exp: 1_000_540,
    iss: "42",
  });
  expect(
    createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature ?? "", "base64url")),
  ).toBe(true);
});

const ENV: Env = {
  api: "https://api.test",
  graphql: "https://api.test/graphql",
  githubToken: "actions-token",
  appId: "42",
  appPrivateKey: PEM,
  nowSeconds: 1_000_000,
};

interface Call {
  readonly method: string;
  readonly url: string;
  readonly auth: string;
  readonly body: unknown;
}

/** GitHub's answers, keyed by `METHOD url`. */
type Routes = Readonly<Record<string, (body: string) => Response>>;

interface FakeGithub {
  readonly fetch: Fetch;
  readonly calls: Call[];
}

/** A GitHub that records each call and answers from `routes`. */
function github(routes: Routes): FakeGithub {
  const calls: Call[] = [];

  const fetch: Fetch = (url, init) => {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);

    calls.push({
      method,
      url,
      auth: headers.get("authorization") ?? "",
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });

    const answer = routes[`${method} ${url}`];

    return Promise.resolve(
      answer === undefined
        ? new Response("not found", { status: 404 })
        : answer(String(init.body ?? "")),
    );
  };

  return { fetch, calls };
}

function graphqlAnswer(errors: readonly string[]): Response {
  return Response.json(
    errors.length === 0
      ? { data: { mutation: { clientMutationId: null } } }
      : { data: null, errors: errors.map((message) => ({ message })) },
  );
}

/** A GitHub where the App is installed, and the arm and the merge answer with their errors, none by default. */
function answers(
  current: ApiPull,
  armErrors: readonly string[] = [],
  mergeErrors: readonly string[] = [],
) {
  return {
    "GET https://api.test/repos/o/r/pulls/7": () => Response.json(current),
    "GET https://api.test/repos/o/r/installation": () => Response.json({ id: 99 }),
    "POST https://api.test/app/installations/99/access_tokens": () =>
      Response.json({ token: "app-token" }, { status: 201 }),
    "POST https://api.test/graphql": (body) =>
      graphqlAnswer(body.includes("enablePullRequestAutoMerge") ? armErrors : mergeErrors),
    "DELETE https://api.test/installation/token": () => new Response(null, { status: 204 }),
  } satisfies Routes;
}

describe("arm", () => {
  test("arms a squash merge with an App token scoped to the repository, then revokes the token", async () => {
    const { fetch, calls } = github(answers(pull()));

    expect(await arm(fetch, ENV, REPO, 7)).toBe("#7: auto-merge armed by the App");

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.test/repos/o/r/pulls/7",
      "GET https://api.test/repos/o/r/installation",
      "POST https://api.test/app/installations/99/access_tokens",
      "POST https://api.test/graphql",
      "DELETE https://api.test/installation/token",
    ]);
    expect(calls[0]?.auth).toBe("Bearer actions-token");
    expect(calls[1]?.auth).toBe(`Bearer ${appJwt("42", PEM, 1_000_000)}`);
    expect(calls[2]?.body).toEqual({
      repositories: ["r"],
      permissions: { contents: "write", pull_requests: "write", workflows: "write" },
    });
    expect(calls[3]?.auth).toBe("Bearer app-token");
    expect(calls[3]?.body).toMatchObject({ variables: { id: "PR_node" } });
    expect(JSON.stringify(calls[3]?.body)).toContain("mergeMethod: SQUASH");
    expect(calls[4]?.auth).toBe("Bearer app-token");
  });

  test("a pull request left as it is mints no token", async () => {
    const { fetch, calls } = github(answers(pull({ draft: true })));

    expect(await arm(fetch, ENV, REPO, 7)).toBe("#7: left as it is, a draft");
    expect(calls).toHaveLength(1);
  });

  test("without the App's secrets it fails and names them", async () => {
    const { fetch } = github(answers(pull()));

    await expect(arm(fetch, { ...ENV, appPrivateKey: "" }, REPO, 7)).rejects.toThrow(
      "the secrets AGENTS_APP_ID and AGENTS_APP_PRIVATE_KEY are not set",
    );
  });

  test("a refusal of the mutation fails with GitHub's message, and the token is revoked all the same", async () => {
    const { fetch, calls } = github(answers(pull(), ["Pull request is closed"]));

    await expect(arm(fetch, ENV, REPO, 7)).rejects.toThrow(
      "GitHub refused to arm #7: Pull request is closed",
    );
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("a pull request already green, which GitHub refuses to arm, is merged at once by the App", async () => {
    const { fetch, calls } = github(answers(pull(), ["Pull request is in clean status"]));

    expect(await arm(fetch, ENV, REPO, 7)).toBe("#7: already green, merged by the App");

    const mutations = calls.filter((call) => call.url === "https://api.test/graphql");

    expect(mutations.map((call) => JSON.stringify(call.body))).toEqual([
      expect.stringContaining("enablePullRequestAutoMerge"),
      expect.stringContaining(
        "mergePullRequest(input: { pullRequestId: $id, mergeMethod: SQUASH })",
      ),
    ]);
    expect(mutations[1]?.auth).toBe("Bearer app-token");
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("a merge GitHub refuses after the clean status fails with its message", async () => {
    const { fetch } = github(
      answers(pull(), ["Pull request is in clean status"], ["Base branch was modified"]),
    );

    await expect(arm(fetch, ENV, REPO, 7)).rejects.toThrow(
      "GitHub refused to merge #7: Base branch was modified",
    );
  });

  test("a revoke that fails does not hide that the pull request was armed", async () => {
    const routes = answers(pull());

    const { fetch } = github({
      ...routes,
      "DELETE https://api.test/installation/token": () => new Response("bad", { status: 502 }),
    });

    expect(await arm(fetch, ENV, REPO, 7)).toBe("#7: auto-merge armed by the App");
  });

  test("an App not installed on the repository fails with GitHub's answer", async () => {
    const { fetch } = github({
      "GET https://api.test/repos/o/r/pulls/7": () => Response.json(pull()),
    });

    await expect(arm(fetch, ENV, REPO, 7)).rejects.toThrow(
      "GET https://api.test/repos/o/r/installation: HTTP 404",
    );
  });
});

interface Workflow {
  readonly on: {
    readonly pull_request_target?: {
      readonly types?: readonly string[];
      readonly branches?: readonly string[];
    };
  };
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly if?: string;
        readonly permissions?: Readonly<Record<string, string>>;
        readonly steps?: readonly {
          readonly uses?: string;
          readonly with?: Readonly<Record<string, string | boolean>>;
          readonly env?: Readonly<Record<string, string>>;
          readonly run?: string;
        }[];
      }
    >
  >;
}

describe("auto-merge.yml", () => {
  test("runs the script from dev when a pull request to dev opens, reopens, turns ready, is retargeted to dev or loses needs-human, with the App's secrets", async () => {
    const workflow: Workflow = parse(
      await Bun.file(join(import.meta.dir, "../../.github/workflows/auto-merge.yml")).text(),
    );

    expect(workflow.on).toEqual({
      pull_request_target: {
        types: ["opened", "reopened", "ready_for_review", "edited", "unlabeled"],
        branches: ["dev"],
      },
    });

    const job = workflow.jobs["arm"];

    // An edit of the title or the body, or another label taken off, starts no job.
    expect(job?.if).toBe(
      `contains(fromJSON('["opened","reopened","ready_for_review"]'), github.event.action) || (github.event.action == 'edited' && github.event.changes.base != null) || (github.event.action == 'unlabeled' && github.event.label.name == 'needs-human')`,
    );

    expect(job?.permissions).toEqual({ contents: "read", "pull-requests": "read" });

    const steps = job?.steps ?? [];

    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": "scripts/ci/arm-auto-merge.ts",
    });
    expect(steps.at(-1)?.env).toEqual({
      APP_ID: "${{ secrets.AGENTS_APP_ID }}",
      APP_PRIVATE_KEY: "${{ secrets.AGENTS_APP_PRIVATE_KEY }}",
    });
    expect(steps.at(-1)?.run).toBe(
      'bun ./scripts/ci/arm-auto-merge.ts --repo "$REPO" --pull "$PR"',
    );
  });
});
