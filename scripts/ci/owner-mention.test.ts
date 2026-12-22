import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import {
  APPROVAL,
  type ApiBriefIssue,
  type ApiCheckRun,
  type ApiCheckRunPage,
  type ApiComment,
  type ApiPull,
  type ApiThreadPage,
  type BriefState,
  decide,
  type Gh,
  markerOf,
  mention,
  parseArgs,
  waitsOnReview,
} from "./owner-mention.ts";

const HEAD = "abc1230000000000000000000000000000000000";

const EARLIER = "fff9990000000000000000000000000000000000";

/** A pull request of the listing, with fields GitHub returns that are not read here beside the ones that are. */
function pull(number: number, labels: readonly string[], fields: Partial<ApiPull> = {}): ApiPull {
  return {
    number,
    draft: false,
    head: { sha: HEAD, ref: "feature/x" },
    auto_merge: null,
    labels: labels.map((name) => ({ name, color: "ededed" })),
    user: { login: "bengous" },
    requested_reviewers: [],
    ...fields,
  };
}

/** A release pull request's branch, which scripts/release.ts names for the commit it releases. */
const release: Partial<ApiPull> = { head: { sha: HEAD, ref: "release/77075111b3a6" } };

const NOW = new Date("2026-12-04T09:15:00Z");

/** A brief of the owner's that lists pull request 7 at `head`. */
const briefOn = (head: string): ApiBriefIssue => ({
  number: 3,
  state: "open",
  created_at: "2026-12-04T08:07:00Z",
  user: { login: "github-actions[bot]" },
  body: `<!-- brief:pull 7 ${head} -->`,
});

/** The checks of a pull request whose `test` turned green long ago, and its `review` at `at`. */
const greenAt = (at: string) => [
  run("test", "success", { completed_at: "2026-12-03T06:00:00Z" }),
  run("review", "success", { completed_at: at }),
  run("owner-gate", "failure", { completed_at: at }),
];

/** The brief on, its newest one listing pull request 7 at its head. */
const LISTED: BriefState = { newest: briefOn(HEAD) };

let nextId = 100;

function run(
  name: string,
  conclusion: string | null,
  fields: Partial<ApiCheckRun> = {},
): ApiCheckRun {
  nextId += 1;

  return {
    id: nextId,
    name,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    app: { slug: "github-actions" },
    // Each run its own workflow run, as a push or a ready starts one; a re-run passes the suite it re-runs.
    check_suite: { id: nextId },
    ...fields,
  };
}

const green = (): ApiCheckRun[] => [
  run("test", "success"),
  run("review", "success"),
  run("owner-gate", "failure"),
];

const allGreen = (): ApiCheckRun[] => [
  run("test", "success"),
  run("review", "success"),
  run("owner-gate", "success"),
];

const armed = { auto_merge: { merge_method: "squash" } };

const bot = (body: string): ApiComment => ({ user: { login: "github-actions[bot]" }, body });

/** Someone else's pull request to a path of `CODEOWNERS`: GitHub requests the owner's review on it. */
const renovate: Partial<ApiPull> = {
  user: { login: "renovate[bot]" },
  requested_reviewers: [{ login: "bengous" }],
};

describe("decide", () => {
  test("a ready tier:human pull request with test and review green gets one mention of the owner", () => {
    const decision = decide(pull(7, ["tier:human"]), green(), [], "bengous");

    expect(decision.kind).toBe("mention");

    if (decision.kind !== "mention") return;

    expect(decision.body).toStartWith("@bengous ");
    expect(decision.body).toContain("waits on your `human-approved` label alone");
    expect(decision.body).toContain(markerOf(HEAD));
  });

  test("a red review whose newest run is re-run green gets the mention", () => {
    const red = run("review", "failure");

    const runs = [
      run("test", "success"),
      run("review", "success"),
      red,
      run("review", "success", { check_suite: red.check_suite }),
      run("owner-gate", "failure"),
    ];

    expect(decide(pull(7, ["tier:human"]), runs, [], "bengous").kind).toBe("mention");
  });

  test("a comment of github-actions[bot] with this head's marker: no second mention", () => {
    const comments = [bot(`@bengous … alone.\n\n${markerOf(HEAD)}`)];

    expect(decide(pull(7, ["tier:human"]), green(), comments, "bengous")).toEqual({
      kind: "skip",
      why: `bengous was already mentioned on ${HEAD}`,
    });
  });

  test("an earlier head's marker, or this head's marker under another login, still gets the mention", () => {
    const comments: ApiComment[] = [
      bot(markerOf(EARLIER)),
      { user: { login: "bengous" }, body: markerOf(HEAD) },
      { user: null, body: markerOf(HEAD) },
      { user: { login: "github-actions[bot]" }, body: null },
    ];

    expect(decide(pull(7, ["tier:human"]), green(), comments, "bengous").kind).toBe("mention");
  });

  test.each<[string, ApiPull]>([
    ["a draft", pull(7, ["tier:human"], { draft: true })],
    ["a tier:low pull request whose owner gate failed", pull(7, ["tier:low"])],
    ["one already labelled human-approved", pull(7, ["tier:human", "human-approved"])],
    ["one the factory stopped", pull(7, ["tier:human", "needs-human"])],
  ])("%s gets no mention", (_, pr) => {
    expect(decide(pr, green(), [], "bengous").kind).toBe("skip");
  });

  test.each<[string, () => ApiCheckRun[]]>([
    [
      "a red test",
      () => [run("test", "failure"), run("review", "success"), run("owner-gate", "failure")],
    ],
    [
      "a test still running",
      () => [run("test", null), run("review", "success"), run("owner-gate", "failure")],
    ],
    ["no review yet", () => [run("test", "success"), run("owner-gate", "failure")]],
    [
      "an owner gate that has not ended",
      () => [run("test", "success"), run("review", "success"), run("owner-gate", null)],
    ],
    ["a newer red review behind an older green one", () => [...green(), run("review", "failure")]],
    ["a newer test run that started again", () => [...green(), run("test", null)]],
    [
      "a green re-run of an older review run, while the newer run stays red (PR 663)",
      () => {
        const older = run("review", "cancelled");
        const newer = run("review", "failure");

        return [
          run("test", "success"),
          older,
          newer,
          run("review", "success", { check_suite: older.check_suite }),
          run("owner-gate", "failure"),
        ];
      },
    ],
    [
      "a green review reported by another app alone",
      () => [
        run("test", "success"),
        run("review", "success", { app: { slug: "other" } }),
        run("owner-gate", "failure"),
      ],
    ],
  ])("%s gets no mention", (_, runs) => {
    expect(decide(pull(7, ["tier:human"]), runs(), [], "bengous").kind).toBe("skip");
  });

  test.each<[string, ApiPull]>([
    ["a green tier:low pull request whose auto-merge nobody armed", pull(7, ["tier:low"])],
    [
      "an approved tier:human pull request whose auto-merge nobody armed",
      pull(7, ["tier:human", "human-approved"]),
    ],
  ])("%s gets one mention that it waits on the owner's merge", (_, pr) => {
    const decision = decide(pr, allGreen(), [], "bengous");

    expect(decision.kind).toBe("mention");

    if (decision.kind !== "mention") return;

    expect(decision.body).toContain("has no auto-merge armed, so it waits on your merge alone");
  });

  test("a tier:human pull request the owner approved on his brief waits on his merge, not on his label", () => {
    const runs = [...allGreen(), run(APPROVAL, "success")];
    const decision = decide(pull(7, ["tier:human"]), runs, [], "bengous");

    expect(decision.kind).toBe("mention");

    if (decision.kind !== "mention") return;

    expect(decision.body).toStartWith("@bengous ");
    expect(decision.body).toContain("has no auto-merge armed, so it waits on your merge alone");
    expect(decision.body).toContain(markerOf(HEAD, "merge"));
  });

  test("a release waits on his label, then on scripts/release.ts's merge, never on his", () => {
    const waiting = decide(pull(7, ["tier:human"], release), allGreen(), [], "bengous");

    expect(waiting.kind === "mention" && waiting.body).toContain(
      "waits on your `human-approved` label alone",
    );

    const approved = decide(
      pull(7, ["tier:human", "human-approved"], release),
      allGreen(),
      [],
      "bengous",
    );

    expect(approved).toEqual({
      kind: "skip",
      why: "labels [tier:human,human-approved], auto-merge off, a release that scripts/release.ts merges: waits on nothing of the owner's",
    });
  });

  test("the label's mention on this head does not stand for the merge's, once the owner approved it", () => {
    const comments = [bot(`@bengous … label alone.\n\n${markerOf(HEAD)}`)];

    const decision = decide(
      pull(7, ["tier:human", "human-approved"]),
      allGreen(),
      comments,
      "bengous",
    );

    expect(decision.kind).toBe("mention");

    if (decision.kind !== "mention") return;

    expect(decision.body).toContain(markerOf(HEAD, "merge"));
  });

  test("the merge's mention on this head: no second one", () => {
    const comments = [bot(`@bengous … merge alone.\n\n${markerOf(HEAD, "merge")}`)];

    expect(decide(pull(7, ["tier:low"]), allGreen(), comments, "bengous")).toEqual({
      kind: "skip",
      why: `bengous was already mentioned on ${HEAD}`,
    });
  });

  test.each<[string, ApiPull, () => ApiCheckRun[]]>([
    ["a tier:low pull request with auto-merge armed", pull(7, ["tier:low"], armed), allGreen],
    [
      "an approved tier:human pull request with auto-merge armed",
      pull(7, ["tier:human", "human-approved"], armed),
      allGreen,
    ],
    [
      "an unarmed tier:low pull request whose owner gate is still running",
      pull(7, ["tier:low"]),
      () => [run("test", "success"), run("review", "success"), run("owner-gate", null)],
    ],
    [
      "an unarmed tier:low pull request with a red review",
      pull(7, ["tier:low"]),
      () => [run("test", "success"), run("review", "failure"), run("owner-gate", "success")],
    ],
    ["an unarmed tier:low draft", pull(7, ["tier:low"], { draft: true }), allGreen],
    ["an unarmed tier:low one the factory stopped", pull(7, ["tier:low", "needs-human"]), allGreen],
  ])("%s gets no mention", (_, pr, runs) => {
    expect(decide(pr, runs(), [], "bengous").kind).toBe("skip");
  });

  test("with the brief on, the label's wait is the brief's, and the merge's mention stays", () => {
    expect(decide(pull(7, ["tier:human"]), green(), [], "bengous", LISTED)).toEqual({
      kind: "skip",
      why: "waits on the label alone: the owner's brief lists it",
    });
    expect(decide(pull(7, ["tier:low"]), allGreen(), [], "bengous", LISTED).kind).toBe("mention");
  });

  test("with the brief on, no brief lists it at its head: its mention comes back 26 hours after it turned green, past the day's brief, and says so", () => {
    for (const newest of [null, briefOn(EARLIER)]) {
      const brief = { newest };

      expect(
        decide(
          pull(7, ["tier:human"]),
          greenAt("2026-12-03T07:16:00Z"),
          [],
          "bengous",
          brief,
          0,
          false,
          NOW,
        ),
      ).toEqual({
        kind: "skip",
        why: "waits on the label alone: the owner's next brief lists it",
      });

      const late = decide(
        pull(7, ["tier:human"]),
        greenAt("2026-12-03T07:15:00Z"),
        [],
        "bengous",
        brief,
        0,
        false,
        NOW,
      );

      expect(late.kind === "mention" && late.body).toContain(
        "waits on your `human-approved` label alone, and no brief lists it though it is green since 2026-12-03T07:15:00.000Z",
      );
      expect(late.kind === "mention" && late.body).toContain(markerOf(HEAD));
    }
  });

  test("with the brief on, one its open threads held gets no late mention: it waits on the label only since the last was resolved", () => {
    const long = greenAt("2026-12-03T06:00:00Z");
    const brief = { newest: null };
    const pr = pull(7, ["tier:human"]);

    expect(
      decide(pr, long, [bot(markerOf(HEAD, "threads"))], "bengous", brief, 0, false, NOW).kind,
    ).toBe("skip");
    expect(
      decide(pr, long, [bot(markerOf(EARLIER, "threads"))], "bengous", brief, 0, false, NOW).kind,
    ).toBe("mention");
  });

  test("the newest run of each check speaks, by id, whatever the order GitHub lists them in", () => {
    const older = run("review", "failure");
    const newer = run("review", "success");

    expect(decide(pull(7, ["tier:human"]), [newer, ...green(), older], [], "bengous").kind).toBe(
      "mention",
    );
  });
});

/** A page as GitHub's REST API returns it, for the listings read here; the brief's lookup reads one page alone. */
type Page =
  | readonly ApiPull[]
  | ApiBriefIssue
  | (ApiCheckRunPage & { readonly total_count: number })
  | readonly ApiComment[]
  | ApiThreadPage;

/** A page of a pull request's review threads, resolved or not, as GraphQL returns it. */
function threadPage(...resolved: readonly boolean[]): ApiThreadPage {
  return reviewPage(null, ...resolved);
}

/** The same, with GitHub's review decision on the pull request. */
function reviewPage(decision: string | null, ...resolved: readonly boolean[]): ApiThreadPage {
  return {
    data: {
      repository: {
        pullRequest: {
          reviewDecision: decision,
          reviewThreads: { nodes: resolved.map((isResolved) => ({ isResolved })) },
        },
      },
    },
  };
}

/** What a fake `gh` answers: the raw pages of each read, by the start of its path. */
type Answers = Readonly<Record<string, readonly Page[]>>;

interface FakeGh {
  readonly gh: Gh;
  readonly calls: string[][];
}

/** A gh that answers `api --paginate --slurp <path>` with the pages of `answers`, and records every call. */
function fakeGh(answers: Answers): FakeGh {
  const calls: string[][] = [];

  const gh: Gh = (args) => {
    calls.push([...args]);

    if (args.includes("POST")) return Promise.resolve("");

    const path = args.at(-1) ?? "";
    const answer = Object.entries(answers).find(([prefix]) => path.startsWith(prefix));

    return Promise.resolve(JSON.stringify(answer?.[1] ?? []));
  };

  return { gh, calls };
}

describe("decide with review threads open", () => {
  test("a green tier:human pull request with an open thread waits on its author, not on the label", () => {
    const decision = decide(pull(7, ["tier:human"]), green(), [], "bengous", "off", 2);

    expect(decision.kind).toBe("mention");

    if (decision.kind !== "mention") return;

    expect(decision.body).toContain("has 2 review thread(s) still open");
    expect(decision.body).toContain("GitHub merges it only once each is resolved");
    expect(decision.body).toContain(markerOf(HEAD, "threads"));
    expect(decision.body).not.toContain("`human-approved` label alone");
    expect(decision.body).toContain(
      "Your `human-approved` can come now: it waits on your merge after that, since nothing armed its auto-merge",
    );
  });

  test.each<[string, ApiPull, () => ApiCheckRun[], string]>([
    [
      "waiting on the label, armed",
      pull(7, ["tier:human"], armed),
      green,
      "Your `human-approved` can come now: its auto-merge is armed, so the last resolution merges it",
    ],
    [
      "approved, armed",
      pull(7, ["tier:human", "human-approved"], armed),
      allGreen,
      "resolves it. Its auto-merge is armed, so the last resolution merges it",
    ],
    [
      "approved, not armed",
      pull(7, ["tier:human", "human-approved"]),
      allGreen,
      "resolves it. It waits on your merge after that, since nothing armed its auto-merge",
    ],
    [
      "a release, approved",
      pull(7, ["tier:human", "human-approved"], release),
      allGreen,
      "resolves it. The release script merges it after that, once it has checked dev",
    ],
  ])(
    "%s, green, held by an open thread, says what follows the last resolution",
    (_, pr, runs, says) => {
      const decision = decide(pr, runs(), [], "bengous", "off", 1);

      expect(decision.kind === "mention" && decision.body).toContain(says);
    },
  );

  test("a report held for merge-report gets no threads' mention: no resolution merges it", () => {
    const report = pull(7, ["exploratory"], armed);

    expect(decide(report, allGreen(), [], "bengous", "off", 1)).toEqual({
      kind: "skip",
      why: "1 thread(s) open on a report held for merge-report",
    });
  });

  test("with the brief on, an open thread still gets its mention: the brief lists label waits alone", () => {
    expect(decide(pull(7, ["tier:human"]), green(), [], "bengous", LISTED, 1).kind).toBe("mention");
  });

  test("an open thread on a pull request whose review is not green yet: no mention", () => {
    const runs = [run("test", "success"), run("review", null), run("owner-gate", "failure")];

    expect(decide(pull(7, ["tier:human"]), runs, [], "bengous", "off", 1).kind).toBe("skip");
  });

  test("its author has half an hour after the checks turned green to answer them before the owner hears of it", () => {
    const pr = pull(7, ["tier:human"]);
    const at = (since: string) => decide(pr, greenAt(since), [], "bengous", "off", 1, false, NOW);

    expect(at("2026-12-04T08:46:00Z")).toEqual({
      kind: "skip",
      why: "1 thread(s) open, left to its author for now",
    });
    expect(at("2026-12-04T08:45:00Z").kind).toBe("mention");
  });

  test("the threads' mention on this head: no second one, and the label's comes once they are resolved", () => {
    const comments = [bot(`@bengous … open.\n\n${markerOf(HEAD, "threads")}`)];

    expect(decide(pull(7, ["tier:human"]), green(), comments, "bengous", "off", 1)).toEqual({
      kind: "skip",
      why: `bengous was already mentioned on ${HEAD}`,
    });
    expect(decide(pull(7, ["tier:human"]), green(), comments, "bengous", "off", 0).kind).toBe(
      "mention",
    );
  });
});

describe("waitsOnReview", () => {
  const other = { user: { login: "renovate[bot]" } };

  test("someone else's pull request on which GitHub requests the owner's review waits on it", () => {
    expect(waitsOnReview(pull(7, [], renovate), null, "bengous")).toBe(true);
  });

  test("a review still required or changes requested waits, though no request is left: a comment of his took it away", () => {
    expect(waitsOnReview(pull(7, [], other), "REVIEW_REQUIRED", "bengous")).toBe(true);
    expect(waitsOnReview(pull(7, [], other), "CHANGES_REQUESTED", "bengous")).toBe(true);
  });

  test("approved, no review required, or his own pull request: no wait", () => {
    expect(waitsOnReview(pull(7, [], other), "APPROVED", "bengous")).toBe(false);
    expect(waitsOnReview(pull(7, [], other), null, "bengous")).toBe(false);
    expect(waitsOnReview(pull(7, []), "REVIEW_REQUIRED", "bengous")).toBe(false);
  });
});

describe("decide with the owner's review required", () => {
  test("a green tier:human pull request of someone else's says both his label and his review", () => {
    const decision = decide(
      pull(7, ["tier:human"], renovate),
      green(),
      [],
      "bengous",
      "off",
      0,
      true,
    );

    expect(decision.kind === "mention" && decision.body).toContain(
      "waits on your `human-approved` label and on your Approve review, which GitHub requires it of the code owner",
    );
    expect(decision.kind === "mention" && decision.body).toContain(markerOf(HEAD));
  });

  test("the brief asks for the label alone, so a pull request that also waits on his review keeps its mention", () => {
    expect(
      decide(pull(7, ["tier:human"], renovate), green(), [], "bengous", LISTED, 0, true).kind,
    ).toBe("mention");
  });

  test.each<[string, Partial<ApiPull>, string]>([
    ["armed", armed, "waits on your Approve review alone: GitHub requires it"],
    ["not armed", {}, "waits on your Approve review, then on your merge, since nothing armed"],
  ])("his label given, %s, green: the mention asks for his review", (_, fields, says) => {
    const pr = pull(7, ["tier:human", "human-approved"], { ...renovate, ...fields });
    const decision = decide(pr, allGreen(), [], "bengous", "off", 0, true);

    expect(decision.kind === "mention" && decision.body).toContain(says);
    expect(decision.kind === "mention" && decision.body).toContain(markerOf(HEAD, "review"));
  });

  test("his label given, a release held for his review: the mention asks for the review alone, release.ts merges", () => {
    const pr = pull(7, ["tier:human", "human-approved"], { ...renovate, ...release });
    const decision = decide(pr, allGreen(), [], "bengous", "off", 0, true);

    expect(decision.kind === "mention" && decision.body).toContain(
      "waits on your Approve review alone: GitHub requires it",
    );
  });

  test("his label given, the gate not green yet: no mention", () => {
    const pr = pull(7, ["tier:human", "human-approved"], { ...renovate, ...armed });

    expect(decide(pr, green(), [], "bengous", "off", 0, true).kind).toBe("skip");
  });

  test("an open thread names his review among the gestures that can come now", () => {
    const decision = decide(
      pull(7, ["tier:human"], renovate),
      green(),
      [],
      "bengous",
      "off",
      1,
      true,
    );

    expect(decision.kind === "mention" && decision.body).toContain(
      "Your `human-approved` and your Approve review can come now",
    );
  });
});

describe("mention", () => {
  test("reads the API's raw pages and posts on the one pull request that waits on the owner", async () => {
    const { gh, calls } = fakeGh({
      "repos/o/r/pulls?state=open&base=dev": [
        [pull(7, ["tier:human"]), pull(8, ["tier:low"])],
        [
          pull(9, ["tier:human"], { draft: true }),
          pull(10, ["tier:human"], { head: { sha: EARLIER, ref: "feature/x" } }),
        ],
      ],
      [`repos/o/r/commits/${HEAD}/check-runs`]: [{ total_count: 3, check_runs: green() }],
      [`repos/o/r/commits/${EARLIER}/check-runs`]: [{ total_count: 3, check_runs: green() }],
      "repos/o/r/issues/10/comments": [[bot(`older\n\n${markerOf(EARLIER)}`)]],
    });

    const lines = await mention(gh, "o/r", "bengous", "dev");

    expect(lines[0]).toBe(`#7: mentioned bengous on ${HEAD}`);
    expect(lines[1]).toEndWith("owner-gate completed/failure: not waiting on a merge alone");
    expect(lines[2]).toBe("#9: a draft");
    expect(lines[3]).toBe(`#10: bengous was already mentioned on ${EARLIER}`);

    const posts = calls.filter((call) => call.includes("POST"));

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("repos/o/r/issues/7/comments");
    expect(posts[0]?.find((arg) => arg.startsWith("body="))).toContain(markerOf(HEAD));
    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      "--slurp",
      "repos/o/r/pulls?state=open&base=dev&per_page=100",
    ]);
  });

  test("with the brief on, it reads the newest brief and mentions only when that brief leaves out a pull request long green", async () => {
    const long = green().map((one) => ({ ...one, completed_at: "2026-12-03T06:00:00Z" }));

    const answers = (head: string) => ({
      "repos/o/r/issues?state=all&labels=brief": [briefOn(head)],
      "repos/o/r/pulls?state=open&base=dev": [[pull(7, ["tier:human"])]],
      [`repos/o/r/commits/${HEAD}/check-runs`]: [{ total_count: 3, check_runs: long }],
    });

    expect(await mention(fakeGh(answers(HEAD)).gh, "o/r", "bengous", "dev", true, NOW)).toEqual([
      "#7: waits on the label alone: the owner's brief lists it",
    ]);
    expect(await mention(fakeGh(answers(EARLIER)).gh, "o/r", "bengous", "dev", true, NOW)).toEqual([
      `#7: mentioned bengous on ${HEAD}`,
    ]);
  });

  test("closes the open brief once no pull request it lists is open any more, and only then", async () => {
    const patches = async (
      body: string,
      open: readonly number[],
      { state = "open", brief = true } = {},
    ): Promise<string[][]> => {
      const { gh, calls } = fakeGh({
        "repos/o/r/issues?state=all&labels=brief": [{ ...briefOn(HEAD), state, body }],
        "repos/o/r/pulls?state=open&base=dev": [open.map((one) => pull(one, ["tier:low"]))],
      });

      await mention(gh, "o/r", "bengous", "dev", brief, NOW);

      return calls.filter((call) => call.includes("PATCH"));
    };

    const two = `<!-- brief:pull 7 ${HEAD} -->\n<!-- brief:pull 8 ${HEAD} -->\n<!-- brief:merged 5 ${HEAD} -->`;

    // 9 is not the brief's: it waits for the next one.
    expect(await patches(two, [9])).toEqual([
      ["api", "-X", "PATCH", "repos/o/r/issues/3", "--silent", "-f", "state=closed"],
    ]);
    expect(await patches(two, [])).toHaveLength(1);
    expect(await patches(two, [8, 9])).toEqual([]);
    expect(await patches(two, [], { state: "closed" })).toEqual([]);
    expect(await patches(two, [], { brief: false })).toEqual([]);
    // Something else he may still answer or read: a report, a proposed issue, what merged without him.
    expect(await patches(`${two}\n<!-- brief:report 9 -->`, [])).toEqual([]);
    expect(await patches(`${two}\n<!-- brief:issue 4 -->`, [])).toEqual([]);
    expect(await patches(`<!-- brief:merged 5 ${HEAD} -->`, [])).toEqual([]);
  });

  test("counts the unresolved threads of each ready pull request through GraphQL, across its pages", async () => {
    const { gh, calls } = fakeGh({
      "repos/o/r/pulls?state=open&base=dev": [[pull(7, ["tier:human"])]],
      [`repos/o/r/commits/${HEAD}/check-runs`]: [{ total_count: 3, check_runs: green() }],
      "query=": [threadPage(true, false), threadPage(false)],
    });

    expect(await mention(gh, "o/r", "bengous", "dev")).toEqual([
      `#7: mentioned bengous on ${HEAD}`,
    ]);

    const query = calls.find((call) => call.includes("graphql"));

    expect(query).toEqual(
      expect.arrayContaining(["--paginate", "--slurp", "-F", "pr=7", "owner=o"]),
    );

    const body = calls
      .find((call) => call.includes("POST"))
      ?.find((arg) => arg.startsWith("body="));

    expect(body).toContain("has 2 review thread(s) still open");
  });

  test("reads GitHub's review decision through GraphQL: a review still required brings the review's mention", async () => {
    const other = { user: { login: "renovate[bot]" }, ...armed };

    const { gh } = fakeGh({
      "repos/o/r/pulls?state=open&base=dev": [[pull(7, ["tier:human", "human-approved"], other)]],
      [`repos/o/r/commits/${HEAD}/check-runs`]: [{ total_count: 3, check_runs: allGreen() }],
      "query=": [reviewPage("REVIEW_REQUIRED")],
    });

    expect(await mention(gh, "o/r", "bengous", "dev")).toEqual([
      `#7: mentioned bengous on ${HEAD}`,
    ]);
  });

  test("no open pull request against the base: one call, no post", async () => {
    const { gh, calls } = fakeGh({});

    expect(await mention(gh, "o/r", "bengous", "dev")).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe("parseArgs", () => {
  test("reads the repository, the owner and the base, and refuses anything else", () => {
    expect(parseArgs(["--repo", "o/r", "--owner", "bengous", "--base", "dev"])).toEqual({
      repo: "o/r",
      owner: "bengous",
      base: "dev",
      brief: false,
    });
    expect(
      parseArgs(["--repo", "o/r", "--owner", "b", "--base", "dev", "--brief", "on"]),
    ).toMatchObject({ brief: true });
    expect(
      parseArgs(["--repo", "o/r", "--owner", "b", "--base", "dev", "--brief", "off"]),
    ).toMatchObject({ brief: false });
    expect(parseArgs(["--repo", "o/r", "--owner", "b", "--base", "dev", "--brief"])).toBeNull();
    expect(
      parseArgs(["--repo", "o/r", "--owner", "b", "--base", "dev", "--brief", "yes"]),
    ).toBeNull();
    expect(parseArgs(["--repo", "o/r"])).toBeNull();
    expect(parseArgs(["--repo", "o/r", "--owner", "b", "--base", "dev", "extra"])).toBeNull();
  });
});

interface Step {
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, string | boolean>>;
}

interface Workflow {
  readonly name: string;
  readonly on: { readonly workflow_run?: { readonly workflows: readonly string[] } };
  readonly concurrency?: { readonly group: string; readonly "cancel-in-progress": boolean };
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly env?: Readonly<Record<string, string>>;
        readonly permissions?: Readonly<Record<string, string>>;
        readonly steps?: readonly Step[];
      }
    >
  >;
}

async function workflowOf(file: string): Promise<Workflow> {
  const workflow: Workflow = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows", file)).text(),
  );

  return workflow;
}

describe("owner-mention.yml", () => {
  test("runs the script from dev when CI, the review, the owner gate or his brief's run ends, one run at a time", async () => {
    const workflow = await workflowOf("owner-mention.yml");

    const watched = await Promise.all(
      ["ci.yml", "review.yml", "owner-gate.yml", "owner-brief.yml"].map(
        async (file) => (await workflowOf(file)).name,
      ),
    );

    expect(workflow.on).toMatchObject({
      workflow_run: { workflows: watched, types: ["completed"] },
    });
    expect(workflow.concurrency).toEqual({ group: "owner-mention", "cancel-in-progress": false });

    const job = workflow.jobs["mention"];

    expect(job?.permissions).toMatchObject({
      "pull-requests": "write",
      issues: "write",
      checks: "read",
    });

    const steps = job?.steps ?? [];

    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": "scripts/ci/owner-mention.ts",
    });
    expect(steps.at(-1)?.run).toBe(
      'bun ./scripts/ci/owner-mention.ts --repo "$REPO" --owner "$OWNER" --base "$BRANCH" --brief "$BRIEF"',
    );
    // The one setting: OWNER_BRIEF set to off brings the label's mention back.
    expect(workflow.jobs["mention"]?.env?.["BRIEF"]).toBe(
      "${{ vars.OWNER_BRIEF == 'off' && 'off' || 'on' }}",
    );
  });
});
