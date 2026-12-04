import { describe, expect, test } from "bun:test";

import { APP_ROUTES, ENV, github, type Routes } from "./fake-github.ts";
import {
  type ApiAnnotation,
  type ApiCheckRun,
  type ApiOpenPull,
  type ApiWorkflowRun,
  decide,
  latestReview,
  parseArgs,
  precheck,
  relaunch,
} from "./review-relaunch.ts";

const REPO = "o/r";

const API = "https://api.test/repos/o/r";

function pull(fields: Partial<ApiOpenPull> = {}): ApiOpenPull {
  return {
    number: 7,
    node_id: "PR_node",
    draft: false,
    labels: [{ name: "tier:low" }],
    head: { sha: "abc", repo: { full_name: REPO } },
    ...fields,
  };
}

/** A check run of GitHub Actions in run `suite`, ended with `conclusion`. */
function job(name: string, suite: number, conclusion: string | null, id = suite * 10): ApiCheckRun {
  return {
    id,
    name,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    check_suite: { id: suite },
    app: { slug: "github-actions" },
  };
}

/** The red review of run 5, as GitHub judges the head by it. */
const REVIEW = job("review", 5, "failure", 53);

/** The annotations of a verdict job that failed before its verdict: a job or a step red on an outage. */
const OUTAGE: ApiAnnotation[] = [{ message: "Process completed with exit code 1." }];

/** The annotations of a verdict job that wrote a finding. */
const FINDING: ApiAnnotation[] = [
  {
    message:
      "The review found 2 issue(s). Fix them, answer every thread, then mark it ready: the next review judges it.",
  },
  { message: "Process completed with exit code 1." },
];

const DONE: ApiWorkflowRun[] = [{ path: ".github/workflows/review.yml", status: "completed" }];

describe("latestReview", () => {
  test("the newest run's review is the one GitHub judges by, a re-run's attempt within it the newest", () => {
    const old = job("review", 4, "failure", 99);
    const first = job("review", 5, "failure", 50);
    const again = job("review", 5, "success", 60);

    expect(latestReview([again, old, first])).toBe(again);
  });

  test("a review another app wrote under the same name does not count", () => {
    expect(latestReview([{ ...job("review", 9, "success"), app: { slug: "other" } }])).toBeNull();
  });
});

describe("decide", () => {
  test.each([
    ["Third failed round: rethink the approach once and say so on the pull request."],
    ["Stopped: review or test failed on 4 commits, after the new approach."],
    ["needs-human: the factory stopped this pull request."],
  ])("a verdict job that wrote %j keeps its verdict", (message) => {
    expect(decide([REVIEW], [{ message }], DONE).kind).toBe("skip");
  });

  test.each([
    ["A draft is not reviewed. Mark it ready: the review then reads it."],
    ["Back to draft, no round ran: Marked ready while a review thread waits for an answer"],
  ])("a review that held the pull request with %j is not run again", (message) => {
    expect(decide([REVIEW], [{ message }], DONE)).toEqual({
      kind: "skip",
      why: "its review held it, and ran no round",
    });
  });
});

describe("decide", () => {
  test("a red review whose verdict job wrote no verdict, failed before it, runs again", () => {
    expect(decide([REVIEW], OUTAGE, DONE)).toEqual({ kind: "relaunch" });
  });

  test("a review that failed on the content is not run again", () => {
    expect(decide([REVIEW], FINDING, DONE)).toEqual({
      kind: "skip",
      why: "its review failed on the content: the verdict stands",
    });
  });

  test("a later green review on the same head leaves it as it is", () => {
    const green = job("review", 6, "success");

    expect(decide([REVIEW, green], OUTAGE, DONE)).toEqual({
      kind: "skip",
      why: "its review ended success",
    });
  });

  test("a review running on the head leaves it to that run", () => {
    expect(
      decide([REVIEW], OUTAGE, [{ path: ".github/workflows/review.yml", status: "queued" }]),
    ).toEqual({
      kind: "skip",
      why: "a review is running",
    });
  });

  test("a head with no review is left as it is", () => {
    expect(decide([], [], DONE)).toEqual({ kind: "skip", why: "no review on its head" });
  });
});

describe("precheck", () => {
  test.each<[string, Partial<ApiOpenPull>, string]>([
    ["a draft", { draft: true }, "a draft, the worker's turn"],
    [
      "a needs-human one",
      { labels: [{ name: "needs-human" }] },
      "labelled needs-human: the factory stopped it",
    ],
    [
      "a fork's",
      { head: { sha: "abc", repo: { full_name: "x/r" } } },
      "its branch is not in this repository",
    ],
  ])("%s is left as it is", (_, fields, why) => {
    expect(precheck(pull(fields), REPO)).toEqual({ kind: "skip", why });
  });

  test("a ready pull request of this repository is decided by its checks", () => {
    expect(precheck(pull(), REPO)).toBeNull();
  });
});

/** GitHub with one open pull request whose red review carries `notes` as annotations. */
function routes(notes: readonly ApiAnnotation[], answers: readonly (string | null)[] = []): Routes {
  let mutation = 0;

  return {
    ...APP_ROUTES,
    [`GET ${API}/pulls?state=open&base=dev&per_page=100`]: () => Response.json([pull()]),
    [`GET ${API}/commits/abc/check-runs?check_name=review&filter=all&per_page=100`]: () =>
      Response.json({ check_runs: [REVIEW] }),
    [`GET ${API}/check-runs/53/annotations?per_page=100`]: () => Response.json(notes),
    [`GET ${API}/actions/runs?head_sha=abc&per_page=100`]: () =>
      Response.json({ workflow_runs: DONE }),
    "POST https://api.test/graphql": () => {
      const refusal = answers[mutation++] ?? null;

      return Response.json(refusal === null ? { data: {} } : { errors: [{ message: refusal }] });
    },
  };
}

describe("relaunch", () => {
  test("turns a pull request its outage left red into a draft and back to ready, with the App's token", async () => {
    const { fetch, calls } = github(routes(OUTAGE));

    expect(await relaunch(fetch, ENV, REPO, "dev")).toEqual([
      "#7: its review failed before a verdict, run again by the App",
    ]);

    const mutations = calls.filter((call) => call.url === "https://api.test/graphql");

    expect(mutations.map((call) => call.auth)).toEqual(["Bearer app-token", "Bearer app-token"]);
    expect(JSON.stringify(mutations[0]?.body)).toContain("convertPullRequestToDraft");
    expect(JSON.stringify(mutations[1]?.body)).toContain("markPullRequestReadyForReview");
    expect(mutations[1]?.body).toMatchObject({ variables: { id: "PR_node" } });
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("a pull request whose review found something mints no token and is not touched", async () => {
    const { fetch, calls } = github(routes(FINDING));

    expect(await relaunch(fetch, ENV, REPO, "dev")).toEqual([
      "#7: left as it is, its review failed on the content: the verdict stands",
    ]);
    expect(calls.some((call) => call.url.includes("installation") || call.method === "POST")).toBe(
      false,
    );
  });

  test("a refused ready says the pull request was left a draft", async () => {
    const { fetch } = github(routes(OUTAGE, [null, "no"]));

    expect(await relaunch(fetch, ENV, REPO, "dev")).toEqual([
      "::error::#7: left a draft, GitHub refused to mark it ready again: no",
    ]);
  });

  test("a refused draft leaves the pull request ready and tries no ready", async () => {
    const { fetch, calls } = github(routes(OUTAGE, ["no"]));

    expect(await relaunch(fetch, ENV, REPO, "dev")).toEqual([
      "::warning::#7: GitHub refused to turn it into a draft: no",
    ]);
    expect(calls.filter((call) => call.url === "https://api.test/graphql")).toHaveLength(1);
  });
});

describe("parseArgs", () => {
  test("reads the repository and the base", () => {
    expect(parseArgs(["--repo", "o/r", "--base", "dev"])).toEqual({ repo: "o/r", base: "dev" });
  });

  test.each([
    [["--repo", "o/r"]],
    [["--repo", "o", "--base", "dev"]],
    [["--repo", "o/r", "--base", "a b"]],
  ])("refuses %j", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});
