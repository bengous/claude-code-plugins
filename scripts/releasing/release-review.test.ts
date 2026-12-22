import { describe, expect, test } from "bun:test";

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

/** GitHub's answers on one pull request, with `runs` on its head. */
function github(pull: Partial<ApiShipped>, runs: readonly ApiGateRun[]): Gh {
  return (args) =>
    Promise.resolve(
      JSON.stringify(
        args.at(-1) === "repos/{owner}/{repo}/pulls/7"
          ? {
              number: 7,
              title: "A pane",
              html_url: "u7",
              body: null,
              head: { sha: SHA },
              labels: [],
              ...pull,
            }
          : [{ check_runs: [] }, { check_runs: runs }],
      ),
    );
}

const read = async (pull: Partial<ApiShipped>, runs: readonly ApiGateRun[]) =>
  (await shippedPulls(github(pull, runs), ["feat(a): a pane (#7)"]))[0];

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

  test("asks nothing twice: of one he approved, only what no one saw run is left", () => {
    const lines = reviewOf([
      shipped(4, { approved: true, flagged: "x", calls: ["y"], notPlayed: ["the live session"] }),
    ]);

    expect(lines.filter((line) => line.startsWith("  - "))).toEqual([
      "  - Not played: the live session",
    ]);
  });

  test("says so when nothing is left to see", () => {
    expect(reviewOf([shipped(1), shipped(2)]).at(-1)).toBe(
      "Nothing: none of the 2 pull request(s) it ships left you anything to see.",
    );
  });
});
