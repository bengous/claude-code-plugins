import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import {
  type ApiCheckRun,
  decide,
  type Env,
  relaunch,
} from "../templates/repo/.github/factory/review-relaunch.ts";
import type { Fetch } from "../templates/repo/.github/factory/signed-check.ts";

const API = "https://api.test/repos/o/r";

const ENV: Env = {
  api: "https://api.test",
  graphql: "https://api.test/graphql",
  githubToken: "actions-token",
  appId: "42",
  appPrivateKey: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" })
    .toString(),
  nowSeconds: 1_000_000,
};

function job(name: string, conclusion: string, id: number): ApiCheckRun {
  return {
    id,
    name,
    status: "completed",
    conclusion,
    check_suite: { id: 5 },
    app: { slug: "github-actions" },
  };
}

/** The template's review run: `live`, then `review (read)` ended with `read`, then `review` red. */
function suite(read: string): ApiCheckRun[] {
  return [job("live", "success", 1), job("review (read)", read, 2), job("review", "failure", 3)];
}

const DONE = [{ path: ".github/workflows/review.yml", status: "completed" }];

describe("decide", () => {
  test("a read job that failed runs the review again; one that read and found something does not", () => {
    expect(decide([suite("failure")[2]!], suite("failure"), DONE)).toEqual({ kind: "relaunch" });
    expect(decide([suite("success")[2]!], suite("success"), DONE).kind).toBe("skip");
  });
});

/** A GitHub with one ready pull request whose review run is `jobs`; it records each call. */
function github(jobs: readonly ApiCheckRun[]) {
  const calls: string[] = [];

  const routes = new Map<string, () => Response>([
    [
      `GET ${API}/pulls?state=open&base=main&per_page=100`,
      () =>
        Response.json([
          {
            number: 7,
            node_id: "PR_node",
            draft: false,
            labels: [],
            head: { sha: "abc", repo: { full_name: "o/r" } },
          },
        ]),
    ],
    [
      `GET ${API}/commits/abc/check-runs?check_name=review&filter=all&per_page=100`,
      () => Response.json({ check_runs: jobs.filter((run) => run.name === "review") }),
    ],
    [
      `GET ${API}/check-suites/5/check-runs?filter=all&per_page=100`,
      () => Response.json({ check_runs: jobs }),
    ],
    [
      `GET ${API}/actions/runs?head_sha=abc&per_page=100`,
      () => Response.json({ workflow_runs: DONE }),
    ],
    [`GET ${API}/installation`, () => Response.json({ id: 99 })],
    [
      "POST https://api.test/app/installations/99/access_tokens",
      () => Response.json({ token: "app-token" }, { status: 201 }),
    ],
    ["POST https://api.test/graphql", () => Response.json({ data: {} })],
    ["DELETE https://api.test/installation/token", () => new Response(null, { status: 204 })],
  ]);

  const fetch: Fetch = (url, init) => {
    const method = init.method ?? "GET";
    const auth = new Headers(init.headers).get("authorization") ?? "";

    calls.push(
      `${method} ${url} ${auth === "Bearer app-token" ? "app" : ""} ${String(init.body ?? "")}`,
    );

    const answer = routes.get(`${method} ${url}`);

    return Promise.resolve(
      answer === undefined ? new Response("not found", { status: 404 }) : answer(),
    );
  };

  return { fetch, calls };
}

describe("relaunch", () => {
  test("the App turns the pull request into a draft and marks it ready, which starts a new review run", async () => {
    const { fetch, calls } = github(suite("failure"));

    expect(await relaunch(fetch, ENV, "o/r", "main")).toEqual([
      "#7: its review failed before a verdict, run again by the App",
    ]);

    const mutations = calls.filter((call) => call.startsWith("POST https://api.test/graphql app"));

    expect(mutations).toHaveLength(2);
    expect(mutations[0]).toContain("convertPullRequestToDraft");
    expect(mutations[1]).toContain("markPullRequestReadyForReview");
  });

  test("a review that found something is left as it is, with no token minted", async () => {
    const { fetch, calls } = github(suite("success"));

    expect(await relaunch(fetch, ENV, "o/r", "main")).toEqual([
      "#7: left as it is, its review failed on the content: the verdict stands",
    ]);
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  });
});
