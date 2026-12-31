import { describe, expect, test } from "bun:test";
import { createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import {
  type ApiIssueComment,
  type ApiIssueEvent,
  type ApiPull,
  appJwt,
  arm,
  decide,
  parseArgs,
  RELEASE_BRANCH,
  stopHolds,
} from "./arm-auto-merge.ts";
import { APP_ROUTES, ENV, github, PEM, publicKey, type Routes } from "./fake-github.ts";
import { RELEASE_BRANCH as MENTION_RELEASE_BRANCH } from "./owner-mention.ts";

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
    head: { ref: "feature/x", repo: { full_name: REPO } },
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
    [
      "a release's",
      { head: { ref: "release/77075111b3a6", repo: { full_name: REPO } } },
      "a release, which scripts/release.ts merges after its check of dev",
    ],
    [
      "a fork's",
      { head: { ref: "feature/x", repo: { full_name: "x/r" } } },
      "its branch is not in this repository",
    ],
    [
      "one whose fork is gone",
      { head: { ref: "feature/x", repo: null } },
      "its branch is not in this repository",
    ],
    ["one already armed", { auto_merge: { merge_method: "squash" } }, "auto-merge already armed"],
    ["a closed one", { state: "closed" }, "closed, not open"],
  ])("%s is left as it is", (_, fields, why) => {
    expect(decide(pull(fields), REPO)).toEqual({ kind: "skip", why });
  });

  test("knows a release by the branch prefix scripts/release.ts gives it, as owner-mention.ts does", () => {
    const release = readFileSync(join(import.meta.dir, "..", "release.ts"), "utf8");

    expect(release).toContain(`const RELEASE_BRANCH = "${RELEASE_BRANCH}";`);
    expect(MENTION_RELEASE_BRANCH).toBe(RELEASE_BRANCH);
  });

  test("a pull request a stop still holds is left as it is", () => {
    expect(decide(pull(), REPO, true)).toEqual({
      kind: "skip",
      why: "the factory stopped it, and the owner has not commented since",
    });
  });
});

/** A `needs-human` label put on or taken off at `at`. */
function stop(event: "labeled" | "unlabeled", at: string): ApiIssueEvent {
  return { event, created_at: at, label: { name: "needs-human" } };
}

/** A comment of `login`'s, posted by hand or through an app. */
function said(at: string, app: string | null = null, login = "bengous"): ApiIssueComment {
  return {
    created_at: at,
    user: { login },
    performed_via_github_app: app === null ? null : { slug: app },
  };
}

/** Stopped at 10:00, the label off at 11:00. */
const STOPPED = [
  stop("labeled", "2026-01-02T10:00:00Z"),
  stop("unlabeled", "2026-01-02T11:00:00Z"),
];

describe("stopHolds", () => {
  test("a pull request never stopped is not held", () => {
    expect(stopHolds([], [], "bengous")).toBe(false);
  });

  test.each<[string, readonly ApiIssueComment[]]>([
    ["no comment", []],
    ["a comment of the owner's before the stop", [said("2026-01-02T09:00:00Z")]],
    ["a comment through an app since the stop", [said("2026-01-02T10:30:00Z", "claude")]],
    ["a comment of someone else's since the stop", [said("2026-01-02T10:30:00Z", null, "other")]],
  ])("the label off, a stop still holds with %s", (_, comments) => {
    expect(stopHolds(STOPPED, comments, "bengous")).toBe(true);
  });

  test("the owner's comment since the stop lifts it", () => {
    expect(stopHolds(STOPPED, [said("2026-01-02T10:30:00Z")], "bengous")).toBe(false);
  });

  test("the last stop counts: a comment that lifted an earlier one lifts no later one", () => {
    const events = [...STOPPED, stop("labeled", "2026-01-03T10:00:00Z")];

    expect(stopHolds(events, [said("2026-01-02T10:30:00Z")], "bengous")).toBe(true);
  });
});

describe("parseArgs", () => {
  test("reads the repository, the number and the owner", () => {
    expect(parseArgs(["--repo", REPO, "--pull", "12", "--owner", "bengous"])).toEqual({
      repo: REPO,
      pull: 12,
      owner: "bengous",
    });
  });

  test.each([
    [[]],
    [["--repo", REPO]],
    [["--repo", REPO, "--pull", "12"]],
    [["--repo", "o", "--pull", "12", "--owner", "bengous"]],
    [["--repo", REPO, "--pull", "x", "--owner", "bengous"]],
    [["--repo", REPO, "--pull", "12", "--owner", "a b"]],
    [["--repo", REPO, "--pull", "12", "--owner", "bengous", "extra"]],
  ])("refuses %p", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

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
  events: readonly ApiIssueEvent[] = [],
  comments: readonly ApiIssueComment[] = [],
) {
  return {
    ...APP_ROUTES,
    "GET https://api.test/repos/o/r/pulls/7": () => Response.json(current),
    "GET https://api.test/repos/o/r/issues/7/events?per_page=100": () => Response.json(events),
    "GET https://api.test/repos/o/r/issues/7/comments?per_page=100": () => Response.json(comments),
    "POST https://api.test/graphql": (body) =>
      graphqlAnswer(body.includes("enablePullRequestAutoMerge") ? armErrors : mergeErrors),
  } satisfies Routes;
}

describe("arm", () => {
  test("arms a squash merge with an App token scoped to the repository, then revokes the token", async () => {
    const { fetch, calls } = github(answers(pull()));

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe("#7: auto-merge armed by the App");

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.test/repos/o/r/pulls/7",
      "GET https://api.test/repos/o/r/issues/7/events?per_page=100",
      "GET https://api.test/repos/o/r/issues/7/comments?per_page=100",
      "GET https://api.test/repos/o/r/installation",
      "POST https://api.test/app/installations/99/access_tokens",
      "POST https://api.test/graphql",
      "DELETE https://api.test/installation/token",
    ]);
    expect(calls.slice(0, 3).map((call) => call.auth)).toEqual(
      Array.from({ length: 3 }, () => "Bearer actions-token"),
    );
    expect(calls[3]?.auth).toBe(`Bearer ${appJwt("42", PEM, 1_000_000)}`);
    expect(calls[4]?.body).toEqual({ repositories: ["r"] });
    expect(calls[5]?.auth).toBe("Bearer app-token");
    expect(calls[5]?.body).toMatchObject({ variables: { id: "PR_node" } });
    expect(JSON.stringify(calls[5]?.body)).toContain("mergeMethod: SQUASH");
    expect(calls[6]?.auth).toBe("Bearer app-token");
  });

  test("a stopped pull request whose label came off with no comment of the owner's since is not armed", async () => {
    const { fetch, calls } = github(
      answers(pull(), [], [], STOPPED, [said("2026-01-02T10:30:00Z", "claude")]),
    );

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe(
      "#7: left as it is, the factory stopped it, and the owner has not commented since",
    );
    expect(calls.some((call) => call.url.includes("installation"))).toBe(false);
  });

  test("a stopped pull request the owner commented on since is armed", async () => {
    const { fetch } = github(answers(pull(), [], [], STOPPED, [said("2026-01-02T10:30:00Z")]));

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe("#7: auto-merge armed by the App");
  });

  test("the events are read on every page", async () => {
    const routes = answers(pull());
    const page2 = "https://api.test/repos/o/r/issues/7/events?per_page=100&page=2";

    const { fetch } = github({
      ...routes,
      "GET https://api.test/repos/o/r/issues/7/events?per_page=100": () =>
        Response.json([], { headers: { link: `<${page2}>; rel="next"` } }),
      [`GET ${page2}`]: () => Response.json(STOPPED),
    });

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe(
      "#7: left as it is, the factory stopped it, and the owner has not commented since",
    );
  });

  test("a pull request left as it is mints no token", async () => {
    const { fetch, calls } = github(answers(pull({ draft: true })));

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe("#7: left as it is, a draft");
    expect(calls).toHaveLength(1);
  });

  test("without the App's secrets it fails and names them", async () => {
    const { fetch } = github(answers(pull()));

    await expect(arm(fetch, { ...ENV, appPrivateKey: "" }, REPO, 7, "bengous")).rejects.toThrow(
      "the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set",
    );
  });

  test("a refusal of the mutation fails with GitHub's message, and the token is revoked all the same", async () => {
    const { fetch, calls } = github(answers(pull(), ["Pull request is closed"]));

    await expect(arm(fetch, ENV, REPO, 7, "bengous")).rejects.toThrow(
      "GitHub refused to arm #7: Pull request is closed",
    );
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("a pull request turned back into a draft since it was read is left as it is, not a failure", async () => {
    const { fetch, calls } = github(answers(pull(), ["Pull request Pull request is a draft"]));

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe(
      "#7: left as it is, a draft since it was read",
    );
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("a pull request already green, which GitHub refuses to arm, is merged at once by the App", async () => {
    const { fetch, calls } = github(answers(pull(), ["Pull request is in clean status"]));

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe("#7: already green, merged by the App");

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

    await expect(arm(fetch, ENV, REPO, 7, "bengous")).rejects.toThrow(
      "GitHub refused to merge #7: Base branch was modified",
    );
  });

  test("a revoke that fails does not hide that the pull request was armed", async () => {
    const routes = answers(pull());

    const { fetch } = github({
      ...routes,
      "DELETE https://api.test/installation/token": () => new Response("bad", { status: 502 }),
    });

    expect(await arm(fetch, ENV, REPO, 7, "bengous")).toBe("#7: auto-merge armed by the App");
  });

  test("an App not installed on the repository fails with GitHub's answer", async () => {
    const { fetch } = github({
      "GET https://api.test/repos/o/r/pulls/7": () => Response.json(pull()),
      "GET https://api.test/repos/o/r/issues/7/events?per_page=100": () => Response.json([]),
      "GET https://api.test/repos/o/r/issues/7/comments?per_page=100": () => Response.json([]),
    });

    await expect(arm(fetch, ENV, REPO, 7, "bengous")).rejects.toThrow(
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

    expect(job?.permissions).toEqual({
      contents: "read",
      "pull-requests": "read",
      issues: "read",
    });

    const steps = job?.steps ?? [];

    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": "scripts/ci/arm-auto-merge.ts",
    });
    expect(steps.at(-1)?.env).toEqual({
      APP_ID: "${{ secrets.AGENTS_APP_ID }}",
      APP_PRIVATE_KEY: "${{ secrets.AGENTS_APP_KEY }}",
    });
    expect(steps.at(-1)?.run).toBe(
      'bun ./scripts/ci/arm-auto-merge.ts --repo "$REPO" --pull "$PR" --owner "$OWNER"',
    );
  });
});
