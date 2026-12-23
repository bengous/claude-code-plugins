import { describe, expect, test } from "bun:test";

import type { ApiComment } from "../ci/owner-mention.ts";
import type { Gh } from "./ci-wait.ts";
import {
  type ApiGateRun,
  type ApiShipped,
  numbersOf,
  reviewOf,
  type Shipped,
  shippedPulls,
} from "./release-review.ts";

const SHA = "a".repeat(40);

function run(name: string, fields: Partial<ApiGateRun> = {}): ApiGateRun {
  return {
    id: 1,
    name,
    status: "completed",
    conclusion: "success",
    app: { slug: "github-actions" },
    check_suite: { id: 1 },
    ...fields,
  };
}

const HUMAN = run("tier", {
  external_id: "human prompt model diff",
  output: { summary: "a new default" },
});

const PULL: ApiShipped = {
  number: 7,
  title: "A pane",
  html_url: "u7",
  body: null,
  head: { sha: SHA },
  labels: [],
};

/** GitHub's answers on one pull request, with `runs` on its head and `comments` in its conversation. */
function github(
  pull: Partial<ApiShipped>,
  runs: readonly ApiGateRun[],
  comments: readonly ApiComment[],
): Gh {
  const answers = new Map<string | undefined, unknown>([
    ["repos/{owner}/{repo}/pulls/7", { ...PULL, ...pull }],
    [
      `repos/{owner}/{repo}/commits/${SHA}/check-runs?per_page=100`,
      [{ check_runs: [] }, { check_runs: runs }],
    ],
    ["repos/{owner}/{repo}/issues/7/comments?per_page=100", [comments]],
  ]);

  return (args) => Promise.resolve(JSON.stringify(answers.get(args.at(-1))));
}

const read = async (
  pull: Partial<ApiShipped>,
  runs: readonly ApiGateRun[],
  comments: readonly ApiComment[] = [],
) => (await shippedPulls(github(pull, runs, comments), ["feat(a): a pane (#7)"]))[0];

test("the pull requests a release ships are those its commits' subjects end with", () => {
  expect(
    numbersOf(["feat(a): b (#7)", "fix(a): c, as #3 says", "fix(b): d (#9)", "feat(a): b (#7)"]),
  ).toEqual([7, 9]);
});

describe("a pull request a release ships", () => {
  test("carries the classifier's reason once it called one of the head's diffs the owner's", async () => {
    const low = run("tier", { id: 2, external_id: "low p m d", output: { summary: "a fix" } });

    expect(await read({}, [HUMAN, low])).toMatchObject({
      approved: false,
      flagged: "a new default",
    });
    expect(await read({}, [low])).toMatchObject({ flagged: null });
    expect(await read({}, [{ ...HUMAN, app: { slug: "another-app" } }])).toMatchObject({
      flagged: null,
    });
  });

  test("is approved by his label, or by his ok on the brief once the gate took it", async () => {
    const brief = run("approved on the brief");

    expect(await read({ labels: [{ name: "human-approved" }] }, [])).toMatchObject({
      approved: true,
    });
    expect(await read({}, [brief, run("owner-gate")])).toMatchObject({ approved: true });
    expect(await read({}, [brief])).toMatchObject({ approved: false });
  });

  test("carries the choices and the unplayed parts its body names", async () => {
    const body = "- Owner's call: closed by default\n- Not played: the live session";

    expect(await read({ body }, [])).toMatchObject({
      calls: ["closed by default"],
      notPlayed: ["the live session"],
    });
  });

  test("drops the unplayed parts a comment says were played since", async () => {
    const body = "- Not played: the live session";
    const played = { user: null, author_association: "OWNER", body: "Played: https://run/1" };

    expect(await read({ body }, [], [played])).toMatchObject({ notPlayed: [] });
  });
});

const shipped = (number: number, fields: Partial<Shipped> = {}): Shipped => ({
  number,
  title: `Pull ${number}`,
  url: `u${number}`,
  approved: false,
  flagged: null,
  calls: [],
  notPlayed: [],
  ...fields,
});

describe("the release's page", () => {
  test("opens with what merged without him, each point quoted, then names the rest", () => {
    expect(
      reviewOf([
        shipped(1),
        shipped(2, { title: "For @all", flagged: "a new <default>", calls: ["one key"] }),
        shipped(3, { approved: true }),
      ]),
    ).toEqual([
      "## Look at first (1)",
      "",
      "- [#2](u2) For &#64;all",
      "  - The gate's classifier: a new &lt;default>",
      "  - Your call: one key",
      "",
      "Also shipped, with nothing left to see: [#1](u1), [#3](u3) (approved).",
    ]);
  });

  test("asks nothing twice: of one he approved, only what no one saw run is left, folded", () => {
    expect(
      reviewOf([
        shipped(4, { approved: true, flagged: "x", calls: ["y"], notPlayed: ["the live session"] }),
        shipped(5, { notPlayed: ["a real model"] }),
        shipped(6),
      ]),
    ).toEqual([
      "## Look at first (1)",
      "",
      "- [#5](u5) Pull 5",
      "  - Not played: a real model",
      "",
      "<details><summary>You approved these, with a part no one has seen run since (1)</summary>",
      "",
      "- [#4](u4) Pull 4",
      "  - Not played: the live session",
      "",
      "</details>",
      "",
      "Also shipped, with nothing left to see: [#6](u6).",
    ]);
  });

  test.each([
    ["nothing at all", shipped(1)],
    ["what he approved", shipped(1, { approved: true, notPlayed: ["the live session"] })],
  ])("says there is nothing to look at first when what is left is %s", (_, pull) => {
    expect(reviewOf([pull, shipped(2)])).toContain(
      "Nothing: of the 2 pull request(s) it ships, none that merged without you left you anything to see.",
    );
  });
});
