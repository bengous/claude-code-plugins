import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import { APP_ROUTES, ENV, github, type Routes } from "./fake-github.ts";
import { type ApiIssue, render } from "./owner-brief.ts";
import {
  type ApiApprovalRun,
  type ApiBrief,
  type ApiDecisionComment,
  type ApiLabelEvent,
  type ApiListedPull,
  type ApiWorkflowRuns,
  answerOf,
  decide,
  decideOnLabel,
  decisionOf,
  gate,
  isBare,
  isOwners,
  judgePull,
  parseArgs,
  RESTART_LABEL,
  restartAsApp,
  type Verdict,
  withdraw,
} from "./owner-decision.ts";
import { APPROVAL, type ApiCheckRunPage, type Gh, itemsOf, waitsOnLabel } from "./owner-mention.ts";

const HEAD = "abc1230000000000000000000000000000000000";

const PUSHED = "def4560000000000000000000000000000000000";

const POSTED = "2026-12-03T08:00:00Z";

const BEFORE = "2026-12-03T07:30:00Z";

const AFTER = "2026-12-03T08:30:00Z";

let nextId = 100;

function run(
  name: string,
  conclusion: string | null,
  fields: Partial<ApiApprovalRun> = {},
): ApiApprovalRun {
  nextId += 1;

  return {
    id: nextId,
    name,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    completed_at: conclusion === null ? null : BEFORE,
    app: { slug: "github-actions" },
    check_suite: { id: nextId },
    ...fields,
  };
}

const waiting = (): ApiApprovalRun[] => [
  run("test", "success"),
  run("review", "success"),
  run("owner-gate", "failure"),
];

function pull(number: number, fields: Partial<ApiListedPull> = {}): ApiListedPull {
  return {
    number,
    state: "open",
    draft: false,
    head: { sha: HEAD, ref: "feature/x" },
    base: { ref: "dev", repo: { default_branch: "dev" } },
    labels: [{ name: "tier:human" }],
    ...fields,
  };
}

function issue(number: number, fields: Partial<ApiIssue> = {}): ApiIssue {
  return {
    number,
    state: "open",
    created_at: BEFORE,
    labels: [],
    user: { login: "bengous" },
    ...fields,
  };
}

/** A brief as owner-brief.ts renders it: pulls 7, 8 and 9 at HEAD, 5 merged and three issues that wait on `ready`. */
function brief(fields: Partial<ApiBrief> = {}): ApiBrief {
  const pulls = [7, 8, 9].map((number) => ({
    number,
    title: `Pull ${number}`,
    url: `u${number}`,
    head: HEAD,
    reason: null,
    diagrams: [],
  }));

  return {
    ...issue(600, {
      created_at: POSTED,
      labels: [{ name: "brief" }],
      user: { login: "github-actions[bot]" },
    }),
    body: render(
      {
        waiting: pulls,
        merged: [{ number: 5, title: "Merged", url: "u5", sha: PUSHED, calls: [] }],
        unready: 3,
      },
      "bengous",
      new Date(BEFORE),
    ),
    ...fields,
  };
}

function comment(body: string, fields: Partial<ApiDecisionComment> = {}): ApiDecisionComment {
  return {
    id: 4242,
    html_url: "https://github.com/o/r/issues/600#issuecomment-4242",
    issue_url: "https://api.github.com/repos/o/r/issues/600",
    created_at: AFTER,
    updated_at: AFTER,
    body,
    user: { login: "bengous" },
    performed_via_github_app: null,
    ...fields,
  };
}

/** The Claude GitHub App, through which an agent writes with the owner's account. */
const VIA_CLAUDE = { performed_via_github_app: { slug: "claude" } };

/** One read's answer, as GitHub's REST API returns it, or as `--paginate --slurp` wraps its pages. */
type Answer =
  | ApiDecisionComment
  | ApiBrief
  | ApiListedPull
  | ApiIssue
  | ApiLabelEvent
  | ApiWorkflowRuns
  | readonly (readonly ApiLabelEvent[])[]
  | readonly ApiCheckRunPage[];

/** What a fake `gh` answers: the JSON of each read, by the start of its path. */
type Answers = Readonly<Record<string, Answer>>;

/** A `gh` that answers each path with the first answer whose key the path starts with, and records each call. */
interface FakeGh {
  readonly gh: Gh;
  readonly calls: string[][];
}

function fakeGh(answers: Answers): FakeGh {
  const calls: string[][] = [];

  const gh: Gh = (args) => {
    calls.push([...args]);

    if (args.includes("-X")) return Promise.resolve("");

    const path = args.at(-1) ?? "";
    const answer = Object.entries(answers).find(([prefix]) => path.startsWith(prefix));

    return Promise.resolve(JSON.stringify(answer?.[1] ?? []));
  };

  return { gh, calls };
}

const pages = (runs: readonly ApiApprovalRun[]): ApiCheckRunPage[] => [{ check_runs: runs }];

const writes = (calls: readonly string[][]): string[][] =>
  calls.filter((call) => call.includes("-X"));

describe("answerOf", () => {
  test.each<[string, boolean, number[]]>([
    ["ok", true, []],
    ["OK, except #647", true, [647]],
    ["oui sauf #3 et #4, et encore #3", true, [3, 4]],
    ["Yes!", true, []],
    ["go", false, []],
    ["okay", false, []],
    ["not ok", false, []],
    ["", false, []],
    ["ok sauf:\n> #7 A pane", true, [7]],
    ["> #7 A pane\n\nok sauf celle-ci", true, [7]],
    ["**ok**", true, []],
    ["`ok`", true, []],
    ["> ok", false, []],
  ])("%p accepts %p and leaves %p", (body, accepts, left) => {
    expect(answerOf(body)).toEqual({ accepts, left });
  });
});

describe("isBare", () => {
  test.each<[string, boolean]>([
    ["ok", true],
    ["Ok ", true],
    ["OK !", true],
    ["oui.", true],
    ["ok 👍", true],
    ["👍🏽 ok", true],
    ["`ok`", true],
    ["**Ok**", true],
    ["ok 👎", false],
    ["ok 🤔", false],
    ["> this pull request waits on you\n\nok", true],
    ["ok?", false],
    ["ok, but rename the label first", false],
    ["ok #7", false],
    ["okay", false],
    ["", false],
  ])("%p alone: %p", (body, bare) => {
    expect(isBare(body)).toBe(bare);
  });
});

describe("isOwners", () => {
  test("the owner's comment counts, the same words posted through an app do not", () => {
    expect(isOwners(comment("ok"), "bengous")).toBe(true);
    expect(isOwners(comment("ok", VIA_CLAUDE), "bengous")).toBe(false);
    expect(isOwners(comment("ok", { user: { login: "someone" } }), "bengous")).toBe(false);
  });
});

describe("judgePull", () => {
  const item = { kind: "pull" as const, number: 7, sha: HEAD };
  const posted = new Date(POSTED);
  const ok = answerOf("ok");

  test("a pull request that waited at the listed head before the brief and still does is approved", () => {
    expect(judgePull(item, pull(7), waiting(), posted, ok)).toBe("accepted");
  });

  test("one approved on an earlier brief whose gate stayed red still waits, and is approved again", () => {
    expect(judgePull(item, pull(7), [...waiting(), run(APPROVAL, "success")], posted, ok)).toBe(
      "accepted",
    );
  });

  const withdrawn = run(APPROVAL, "neutral");

  test.each<[string, ApiApprovalRun[]]>([
    ["ended", [...waiting(), withdrawn, run("owner-gate", "failure", { completed_at: AFTER })]],
    ["still runs", [...waiting(), withdrawn, run("owner-gate", null)]],
  ])(
    "one he took an approval back from waits again, and a new ok approves it though the gate that started then %s",
    (_, runs) => {
      expect(judgePull(item, pull(7), runs, posted, ok)).toBe("accepted");
    },
  );

  test("one approved twice stays approved once he took the newer approval back", () => {
    const runs = [
      run("test", "success"),
      run("review", "success"),
      run("owner-gate", "success"),
      run(APPROVAL, "success"),
      withdrawn,
    ];

    expect(judgePull(item, pull(7), runs, posted, ok)).toBe("already");
    expect(waitsOnLabel(pull(7), runs)).toBe(false);
  });

  test.each<[string, ApiListedPull, ApiApprovalRun[], Verdict]>([
    ["pushed since", pull(7, { head: { sha: PUSHED, ref: "feature/x" } }), waiting(), "stale"],
    ["closed", pull(7, { state: "closed" }), waiting(), "stale"],
    [
      "already approved on a brief, its gate green",
      pull(7),
      [
        run("test", "success"),
        run("review", "success"),
        run("owner-gate", "success"),
        run(APPROVAL, "success"),
      ],
      "already",
    ],
    [
      "already approved by an ok whose gate still runs",
      pull(7),
      [
        run("test", "success"),
        run("review", "success"),
        run("owner-gate", null),
        run(APPROVAL, "success"),
      ],
      "already",
    ],
    [
      "merged since, on his label",
      pull(7, {
        state: "closed",
        labels: [{ name: "tier:human" }, { name: "human-approved" }],
      }),
      [run("test", "success"), run("review", "success"), run("owner-gate", "success")],
      "already",
    ],
    [
      "under a label its gate refused",
      pull(7, { labels: [{ name: "tier:human" }, { name: "human-approved" }] }),
      waiting(),
      "stale",
    ],
    [
      "green only after the brief",
      pull(7),
      [
        run("test", "success", { completed_at: AFTER }),
        run("review", "success"),
        run("owner-gate", "failure"),
      ],
      "late",
    ],
    [
      "red when the brief was posted, and green on a run since",
      pull(7),
      [
        run("test", "success"),
        run("review", "failure"),
        run("owner-gate", "failure"),
        run("review", "success", { completed_at: AFTER }),
      ],
      "late",
    ],
    [
      "judged by the owner gate only after the brief",
      pull(7),
      [
        run("test", "success"),
        run("review", "success"),
        run("owner-gate", "failure", { completed_at: AFTER }),
      ],
      "late",
    ],
  ])("one %s is not approved", (_, listed, runs, verdict) => {
    expect(judgePull(item, listed, runs, posted, ok)).toBe(verdict);
  });

  test("naming it leaves it waiting", () => {
    expect(judgePull(item, pull(7), waiting(), posted, answerOf("ok sauf #7"))).toBe("left");
  });
});

const decideGithub = (said: ApiDecisionComment, listed: ApiBrief = brief()) => ({
  "repos/o/r/issues/comments/4242": said,
  "repos/o/r/issues/600": listed,
  "repos/o/r/pulls/7": pull(7),
  "repos/o/r/pulls/8": pull(8),
  "repos/o/r/pulls/9": pull(9, { head: { sha: PUSHED, ref: "feature/x" } }),
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages(waiting()),
});

/** What the script replied on the issue, each by its text. */
const repliesOf = (calls: readonly string[][], number: number): string[] =>
  writes(calls)
    .filter((call) => call.includes(`repos/o/r/issues/${number}/comments`))
    .map((call) => call.find((arg) => arg.startsWith("body="))?.slice("body=".length) ?? "");

const started = (): Promise<void> => Promise.resolve();

/** A restart GitHub refuses, as when the App's secrets are not set. */
const refused = (): Promise<void> =>
  Promise.reject(new Error("the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set"));

describe("decide", () => {
  test("the owner's ok approves each listed pull request at its head but the one he names", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok except #8")));

    const restarted: number[] = [];

    await decide(
      gh,
      (pr) => {
        restarted.push(pr);

        return Promise.resolve();
      },
      "o/r",
      "bengous",
      4242,
    );

    const approvals = writes(calls).filter((call) => call.includes("repos/o/r/check-runs"));

    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toEqual(
      expect.arrayContaining([
        `name=${APPROVAL}`,
        `head_sha=${HEAD}`,
        "conclusion=success",
        "external_id=4242",
      ]),
    );
    expect(restarted).toEqual([7]);
    expect(calls.some((call) => call.some((arg) => arg.includes("pulls/5")))).toBe(false);

    const body =
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")) ?? "";

    expect(body).toContain("- Approved at the head listed: #7\n- Refused, left waiting: #8\n");
    expect(body).toContain("- Not approved: it moved or no longer waits on you: #9");
    expect(body).not.toContain("did not start again");
    expect(itemsOf(body)).toEqual(itemsOf(brief().body ?? ""));
  });

  test("a gate that does not start again is written in the brief's decision", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok #8")));

    await decide(gh, refused, "o/r", "bengous", 4242);

    const body =
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")) ?? "";

    expect(body).toContain(
      "- #7: its owner gate did not start again, so it stays red and comes back in the next brief: the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set",
    );
  });

  test("the same words posted through an app approve nothing, and a reply says why", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok", VIA_CLAUDE)));

    expect(await decide(gh, refused, "o/r", "bengous", 4242)).toEqual([
      "comment 4242: not written by bengous without an app",
    ]);
    expect(writes(calls)).toHaveLength(1);
    expect(repliesOf(calls, 600)).toEqual([
      "[This comment](https://github.com/o/r/issues/600#issuecomment-4242) approves nothing: it came through the app `claude`, as an agent's does, and only what bengous posts on GitHub without an app approves.",
    ]);
  });

  test("a pull request of the brief his ok leaves unapproved is named in a reply, and one he left out is not", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok except #8")));

    await decide(gh, started, "o/r", "bengous", 4242);

    expect(repliesOf(calls, 600)).toEqual([
      "[This comment](https://github.com/o/r/issues/600#issuecomment-4242) does not approve all this brief lists:\n\n- Not approved: it moved or no longer waits on you: #9",
    ]);
  });

  test("an ok that approves all he asked gets no reply", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok except #9")));

    await decide(gh, started, "o/r", "bengous", 4242);

    expect(writes(calls).filter((call) => call.includes("repos/o/r/check-runs"))).toHaveLength(2);
    expect(repliesOf(calls, 600)).toEqual([]);
  });

  test("an ok that names each pull request of the brief approves none, and a reply says so", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("> #7, #8, #9\n\nok")));

    await decide(gh, refused, "o/r", "bengous", 4242);

    expect(repliesOf(calls, 600)).toEqual([
      "[This comment](https://github.com/o/r/issues/600#issuecomment-4242) approves nothing: it names each pull request this brief lists, which leaves them all waiting.",
    ]);
  });

  test("a comment edited into an ok approves nothing, and a reply says why", async () => {
    const { gh, calls } = fakeGh(
      decideGithub(comment("ok", { updated_at: "2026-12-03T08:31:00Z" })),
    );

    await decide(gh, refused, "o/r", "bengous", 4242);

    expect(writes(calls)).toHaveLength(1);
    expect(repliesOf(calls, 600)[0]).toContain(
      "approves nothing: it was edited after it was posted. Approve in a new comment.",
    );
  });

  test("an ok on a brief that lists nothing that waits says so", async () => {
    const { gh, calls } = fakeGh(
      decideGithub(comment("ok"), brief({ body: "Merged without you" })),
    );

    await decide(gh, started, "o/r", "bengous", 4242);

    expect(writes(calls)).toHaveLength(1);
    expect(repliesOf(calls, 600)[0]).toContain(
      "this brief lists no pull request that waits on you",
    );
  });

  test("a comment that does not accept, or one on an issue that is no brief, does nothing", async () => {
    for (const answers of [
      decideGithub(comment("not now")),
      decideGithub(comment("go")),
      decideGithub(comment("ok"), brief({ user: { login: "bengous" } })),
      decideGithub(comment("ok"), brief({ labels: [] })),
    ]) {
      const { gh, calls } = fakeGh(answers);

      await decide(gh, refused, "o/r", "bengous", 4242);

      expect(writes(calls)).toEqual([]);
    }
  });

  test("a pull request missing from the brief is not approved, even waiting on the owner", async () => {
    const { gh, calls } = fakeGh({
      ...decideGithub(comment("ok")),
      "repos/o/r/pulls/12": pull(12),
    });

    await decide(gh, refused, "o/r", "bengous", 4242);

    expect(calls.some((call) => call.includes("repos/o/r/pulls/12"))).toBe(false);
    expect(writes(calls).filter((call) => call.includes("repos/o/r/check-runs"))).toHaveLength(2);
  });
});

const GATE_RUNS = `repos/o/r/actions/workflows/owner-gate.yml/runs?head_sha=${HEAD}`;

const gateRuns = (created_at: string, head_branch = "feature/x"): ApiWorkflowRuns => ({
  workflow_runs: [{ head_branch, created_at }],
});

/** GitHub with the comment on pull request 7, whose owner gate first ran on its head before the comment. */
const onPull = (said: string, fields: Partial<ApiDecisionComment> = {}, listed = pull(7)) => ({
  "repos/o/r/issues/comments/4242": comment(said, {
    html_url: "https://github.com/o/r/pull/7#issuecomment-4242",
    issue_url: "https://api.github.com/repos/o/r/issues/7",
    ...fields,
  }),
  "repos/o/r/issues/7": issue(7, { pull_request: {} }),
  "repos/o/r/pulls/7": listed,
  [GATE_RUNS]: gateRuns(BEFORE),
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages(waiting()),
});

describe("decide, on a pull request", () => {
  test.each<[string, Answers]>([
    ["that waits on him", onPull("Ok ")],
    [
      "whose checks still run, as his label would",
      {
        ...onPull("ok"),
        [`repos/o/r/commits/${HEAD}/check-runs`]: pages([run("owner-gate", null)]),
      },
    ],
    [
      "of a release",
      {
        ...onPull("ok", {}, pull(7, { head: { sha: HEAD, ref: "release/4783e6482cc7" } })),
        [GATE_RUNS]: gateRuns(BEFORE, "release/4783e6482cc7"),
      },
    ],
    ["still a draft", onPull("ok", {}, pull(7, { draft: true }))],
    [
      "whose tier is an earlier head's, its gate not ended here",
      {
        ...onPull("ok", {}, pull(7, { labels: [{ name: "tier:low" }] })),
        [`repos/o/r/commits/${HEAD}/check-runs`]: pages([run("owner-gate", null)]),
      },
    ],
  ])("his ok approves one %s at its head, with no reply", async (_, answers) => {
    const { gh, calls } = fakeGh(answers);
    const restarted: number[] = [];

    await decide(
      gh,
      (pr) => {
        restarted.push(pr);

        return Promise.resolve();
      },
      "o/r",
      "bengous",
      4242,
    );

    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0]).toEqual(
      expect.arrayContaining([
        "repos/o/r/check-runs",
        `name=${APPROVAL}`,
        `head_sha=${HEAD}`,
        "conclusion=success",
        "external_id=4242",
      ]),
    );
    expect(restarted).toEqual([7]);
  });

  test.each<[string, Answers, string]>([
    [
      "written through an app",
      onPull("ok", VIA_CLAUDE),
      "it came through the app `claude`, as an agent's does, and only what bengous posts on GitHub without an app approves.",
    ],
    [
      "that asks for a change",
      onPull("Ok, but rename the label first"),
      "it says more than `ok`, `oui`, `yes`. One of these words alone, in a new comment, approves a pull request, or the label `human-approved`.",
    ],
    [
      "written before the head reached GitHub",
      { ...onPull("ok"), [GATE_RUNS]: gateRuns("2026-12-03T08:30:01Z") },
      "its last commit, `abc1230`, reached GitHub after it. Approve it again once you have seen that commit.",
    ],
    [
      "on a head only another branch had",
      { ...onPull("ok"), [GATE_RUNS]: gateRuns(BEFORE, "feature/y") },
      "its last commit, `abc1230`, reached GitHub after it.",
    ],
    [
      "on a closed pull request",
      onPull("ok", {}, pull(7, { state: "closed" })),
      "this pull request is no longer open.",
    ],
    [
      "on a layer of a stack",
      onPull("ok", {}, pull(7, { base: { ref: "feature/w", repo: { default_branch: "dev" } } })),
      "this pull request is against `feature/w`, and only one against `dev` waits on an approval.",
    ],
    [
      "on a pull request the factory stopped",
      onPull("ok", {}, pull(7, { labels: [{ name: "tier:human" }, { name: "needs-human" }] })),
      "the factory stopped this pull request.",
    ],
    [
      "on one its gate made tier:low",
      onPull("ok", {}, pull(7, { labels: [{ name: "tier:low" }] })),
      "a `tier:low` pull request waits on no approval.",
    ],
  ])("an ok %s approves nothing, and a reply says why", async (_, answers, why) => {
    const { gh, calls } = fakeGh(answers);

    await decide(gh, started, "o/r", "bengous", 4242);

    expect(writes(calls)).toHaveLength(1);

    const [reply] = repliesOf(calls, 7);

    expect(reply).toStartWith(
      `[This comment](https://github.com/o/r/pull/7#issuecomment-4242) approves nothing: ${why}`,
    );
    // It opens with no word of ACCEPT, and under the bot's login: it approves nothing itself.
    expect(answerOf(reply ?? "").accepts).toBe(false);
  });

  test("a gate that does not start again is told in a reply, the approval kept on the head", async () => {
    const { gh, calls } = fakeGh(onPull("ok"));

    await decide(gh, refused, "o/r", "bengous", 4242);

    expect(writes(calls).filter((call) => call.includes("repos/o/r/check-runs"))).toHaveLength(1);
    expect(repliesOf(calls, 7)).toEqual([
      "[This comment](https://github.com/o/r/pull/7#issuecomment-4242) approves `abc1230`, but its owner gate did not start again, so it stays red until you add `human-approved`: the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set",
    ]);
  });

  test("any other comment of his, or an ok on a plain issue, does nothing and gets no reply", async () => {
    for (const answers of [
      onPull("Rewrite the query first."),
      { ...onPull("ok"), "repos/o/r/issues/7": issue(7) },
      onPull("ok", { user: { login: "someone" } }),
    ]) {
      const { gh, calls } = fakeGh(answers);

      await decide(gh, started, "o/r", "bengous", 4242);

      expect(writes(calls)).toEqual([]);
    }
  });
});

const labelEvent = (fields: Partial<ApiLabelEvent> = {}): ApiLabelEvent => ({
  id: 777,
  event: "labeled",
  created_at: AFTER,
  label: { name: "human-approved" },
  actor: { login: "bengous" },
  performed_via_github_app: null,
  issue: {
    url: "https://api.github.com/repos/o/r/issues/600",
    html_url: "https://github.com/o/r/issues/600",
  },
  ...fields,
});

const onLabel = (...events: readonly ApiLabelEvent[]) => ({
  "repos/o/r/issues/600/events": [events],
  "repos/o/r/issues/events/777": events[0] ?? labelEvent(),
  ...decideGithub(comment("unread")),
});

const restarted = () => {
  const pulls: number[] = [];

  return {
    pulls,
    restart: (pr: number): Promise<void> => {
      pulls.push(pr);

      return Promise.resolve();
    },
  };
};

const ended = (calls: readonly string[][]): string[][] =>
  writes(calls).map((call) => call.filter((arg) => /check-runs|conclusion/u.test(arg)));

const marked = (...marks: readonly ApiApprovalRun[]) => ({
  ...decideGithub(comment("unread")),
  "repos/o/r/issues/7": issue(7, { pull_request: {} }),
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages([...waiting(), ...marks]),
});

const byComment = run(APPROVAL, "success", { id: 900, external_id: "4242" });

const gone: Gh = () =>
  Promise.reject(
    Object.assign(new Error("Failed with exit code 1"), { stderr: "gh: Not Found (HTTP 404)\n" }),
  );

test("a comment he deleted before the run read it approves nothing, and the run does not fail", async () => {
  expect(await decide(gone, started, "o/r", "bengous", 4242)).toEqual([
    "comment 4242: GitHub holds it no more",
  ]);
});

describe("withdraw", () => {
  test("a comment he edits or deletes ends its approval of the pull request, whose gate starts again", async () => {
    const { gh, calls } = fakeGh(marked(byComment));
    const { restart, pulls } = restarted();

    expect(await withdraw(gh, restart, "o/r", 7, "comment", [4242])).toEqual([
      `#7: the comment approves ${HEAD} no more, its owner gate starts again`,
    ]);
    expect(ended(calls)).toEqual([["repos/o/r/check-runs/900", "conclusion=neutral"]]);
    expect(pulls).toEqual([7]);
  });

  test("on the brief, it ends the approval of each pull request listed that it approved", async () => {
    const { gh, calls } = fakeGh(marked(byComment));
    const { restart, pulls } = restarted();

    await withdraw(gh, restart, "o/r", 600, "comment", [4242]);

    expect(pulls).toEqual([7, 8]);
    expect(
      writes(calls)
        .find((call) => call.includes("repos/o/r/issues/600"))
        ?.find((arg) => arg.startsWith("body=")),
    ).toEndWith("\n\n## Your comment, taken back\n\n- It approves no more: #7, #8");
    expect(repliesOf(calls, 600)).toEqual([]);
  });

  test("a gate that does not start again is said, since the pull request can still merge", async () => {
    const { gh, calls } = fakeGh(marked(byComment));

    await withdraw(gh, refused, "o/r", 7, "comment", [4242]);

    expect(repliesOf(calls, 7)).toEqual([
      "The comment you took back approves #7 no more:\n\n- #7: its owner gate did not start again, so it can still merge: the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set",
    ]);
  });

  test.each<[string, Answers]>([
    ["approved nothing", marked()],
    ["stands beside another ok", marked(run(APPROVAL, "success", { external_id: "4243" }))],
    [
      "approved a pull request that is closed",
      { ...marked(byComment), "repos/o/r/pulls/7": pull(7, { state: "closed" }) },
    ],
  ])("a comment that %s starts no gate", async (_, answers) => {
    const { gh, calls } = fakeGh(answers);
    const { restart, pulls } = restarted();

    expect(await withdraw(gh, restart, "o/r", 7, "comment", [4242])).toEqual([
      "#7: the comment approved no open pull request",
    ]);
    expect(writes(calls)).toEqual([]);
    expect(pulls).toEqual([]);
  });

  test("his label taken off the brief ends what it approved there", async () => {
    const { gh, calls } = fakeGh({
      "repos/o/r/issues/600/events": [[labelEvent(), labelEvent({ id: 778, event: "unlabeled" })]],
      ...marked(run(APPROVAL, "success", { id: 901, external_id: "label 777" })),
    });

    const { restart, pulls } = restarted();

    await decideOnLabel(gh, restart, "o/r", "bengous", 600);

    expect(ended(calls)[0]).toEqual(["repos/o/r/check-runs/901", "conclusion=neutral"]);
    expect(pulls).toEqual([7, 8]);
  });
});

describe("decideOnLabel", () => {
  test("his human-approved on the brief approves each pull request it lists, as his ok there", async () => {
    const { gh, calls } = fakeGh(
      onLabel(labelEvent(), labelEvent({ id: 778, label: { name: "trial" } })),
    );

    await decideOnLabel(gh, started, "o/r", "bengous", 600);

    const approvals = writes(calls).filter((call) => call.includes("repos/o/r/check-runs"));

    expect(approvals).toHaveLength(2);
    expect(approvals[0]).toContain("external_id=label 777");
    expect(
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")),
    ).toContain(
      "## Decision of [your label](https://github.com/o/r/issues/600#event-777)\n\n- Approved at the head listed: #7, #8\n",
    );
  });

  test("the label an agent put approves nothing, and a reply says why", async () => {
    const { gh, calls } = fakeGh(onLabel(labelEvent(VIA_CLAUDE)));

    await decideOnLabel(gh, started, "o/r", "bengous", 600);

    expect(writes(calls)).toHaveLength(1);
    expect(repliesOf(calls, 600)[0]).toStartWith(
      "[This label](https://github.com/o/r/issues/600#event-777) approves nothing: it came through the app `claude`",
    );
  });

  test("the label taken off before the run approves nothing", async () => {
    const { gh, calls } = fakeGh(onLabel(labelEvent(), labelEvent({ event: "unlabeled" })));

    await decideOnLabel(gh, started, "o/r", "bengous", 600);

    expect(writes(calls)).toEqual([]);
  });
});

const LABELS = "https://api.test/repos/o/r/issues/7/labels";

const routes = (fields: Routes): Routes => ({ ...APP_ROUTES, ...fields });

const labelled = (): Response => Response.json([{ name: RESTART_LABEL }]);

describe("restartAsApp", () => {
  test("takes the label off, then puts it back as the App, so GitHub reports a labeled event, and revokes the token", async () => {
    const { fetch, calls } = github(
      routes({
        [`DELETE ${LABELS}/${RESTART_LABEL}`]: () => new Response(null, { status: 200 }),
        [`POST ${LABELS}`]: labelled,
      }),
    );

    await restartAsApp(fetch, ENV, "o/r")(7);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.test/repos/o/r/installation",
      "POST https://api.test/app/installations/99/access_tokens",
      `DELETE ${LABELS}/${RESTART_LABEL}`,
      `POST ${LABELS}`,
      "DELETE https://api.test/installation/token",
    ]);
    expect(calls.slice(2).map((call) => call.auth)).toEqual([
      "Bearer app-token",
      "Bearer app-token",
      "Bearer app-token",
    ]);
    expect(calls[3]?.body).toEqual({ labels: [RESTART_LABEL] });
  });

  test("a label not on yet, which GitHub answers 404 to take off, still goes on", async () => {
    const { fetch, calls } = github(routes({ [`POST ${LABELS}`]: labelled }));

    await restartAsApp(fetch, ENV, "o/r")(7);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toContain(`POST ${LABELS}`);
  });

  test("a label GitHub refuses throws, and decide writes it in the brief's decision", async () => {
    const { fetch, calls } = github(
      routes({ [`POST ${LABELS}`]: () => new Response("forbidden", { status: 403 }) }),
    );

    await expect(restartAsApp(fetch, ENV, "o/r")(7)).rejects.toThrow(`POST ${LABELS}: HTTP 403`);

    const { gh, calls: written } = fakeGh(decideGithub(comment("ok #8")));

    await decide(gh, restartAsApp(fetch, ENV, "o/r"), "o/r", "bengous", 4242);

    expect(calls.at(-1)?.url).toBe("https://api.test/installation/token");
    expect(
      writes(written)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")),
    ).toContain(
      `its owner gate did not start again, so it stays red and comes back in the next brief: POST ${LABELS}: HTTP 403`,
    );
  });
});

describe("decisionOf", () => {
  test("lists nothing for a verdict no item got", () => {
    expect(
      decisionOf({ ...comment("ok"), kind: "comment" }, [
        { item: { kind: "pull", number: 7, sha: HEAD }, verdict: "left" },
      ]),
    ).toBe(
      "## Decision of [your comment](https://github.com/o/r/issues/600#issuecomment-4242)\n\n- Refused, left waiting: #7",
    );
  });
});

const mark = (fields: Partial<ApiApprovalRun> = {}): ApiApprovalRun =>
  run(APPROVAL, "success", { external_id: "4242", ...fields });

const gateGithub = (runs: readonly ApiApprovalRun[], said = comment("ok"), listed = brief()) => ({
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages(runs),
  [`repos/o/r/commits/${PUSHED}/check-runs`]: pages(waiting()),
  "repos/o/r/issues/comments/4242": said,
  "repos/o/r/issues/600": listed,
});

/** Pull request 7, its head marked by the comment on it. */
const markedOnPull = (said: string, fields: Partial<ApiDecisionComment> = {}) => ({
  ...onPull(said, fields),
  "repos/o/r/issues/8": issue(8, { pull_request: {} }),
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages([...waiting(), mark()]),
});

describe("gate", () => {
  test("the approval on the head, whose comment still approves it on a brief that lists it there, opens the gate", async () => {
    const { gh } = fakeGh(gateGithub([...waiting(), mark()]));

    expect(await gate(gh, "o/r", "bengous", 7, HEAD)).toBe(comment("ok").html_url);
    expect(waitsOnLabel(pull(7), [...waiting(), mark()])).toBe(true);
    expect(
      waitsOnLabel(pull(7), [
        run("test", "success"),
        run("review", "success"),
        run("owner-gate", "success"),
        mark(),
      ]),
    ).toBe(false);
  });

  test("his ok on the pull request, or his label on the brief, opens it too", async () => {
    expect(await gate(fakeGh(markedOnPull("ok")).gh, "o/r", "bengous", 7, HEAD)).toBe(
      "https://github.com/o/r/pull/7#issuecomment-4242",
    );

    const { gh } = fakeGh({
      "repos/o/r/issues/events/777": labelEvent(),
      ...gateGithub(
        [...waiting(), mark({ external_id: "label 777" })],
        comment("unread"),
        brief({ labels: [{ name: "brief" }, { name: "human-approved" }] }),
      ),
    });

    expect(await gate(gh, "o/r", "bengous", 7, HEAD)).toBe(
      "https://github.com/o/r/issues/600#event-777",
    );
  });

  test("a deleted comment approves nothing, and an ok beside it still opens the gate", async () => {
    const { gh } = fakeGh(
      gateGithub([...waiting(), mark({ id: 900, external_id: "4243" }), mark({ id: 899 })]),
    );

    const answering =
      (stderr: string): Gh =>
      async (args) => {
        if (args.at(-1) === "repos/o/r/issues/comments/4243") {
          throw Object.assign(new Error("Failed with exit code 1"), { stderr });
        }

        return await gh(args);
      };

    const deleted = answering("gh: Not Found (HTTP 404)\n");
    const unread = answering("gh: Server Error (HTTP 502)\n");

    expect(await gate(deleted, "o/r", "bengous", 7, HEAD)).toBe(comment("ok").html_url);
    await expect(gate(unread, "o/r", "bengous", 7, HEAD)).rejects.toThrow("exit code 1");
  });

  test("his ok on a pull request that quotes its number opens the gate", async () => {
    const { gh } = fakeGh(markedOnPull("> #7 waits on you\n\nok"));

    expect(await gate(gh, "o/r", "bengous", 7, HEAD)).toBe(
      "https://github.com/o/r/pull/7#issuecomment-4242",
    );
  });

  test("a push leaves the approval on the commit before: the new head is not approved", async () => {
    const { gh } = fakeGh(gateGithub([...waiting(), mark()]));

    expect(await gate(gh, "o/r", "bengous", 7, PUSHED)).toBeNull();
  });

  test.each<[string, Answers]>([
    ["a mark of another app", gateGithub([mark({ app: { slug: "claude" } })])],
    ["a mark that names no comment", gateGithub([mark({ external_id: null })])],
    ["a comment posted through an app", gateGithub([mark()], comment("ok", VIA_CLAUDE))],
    ["a comment that names the pull request", gateGithub([mark()], comment("ok #7"))],
    [
      "a comment edited since",
      gateGithub([mark()], comment("ok", { updated_at: "2026-12-03T08:31:00Z" })),
    ],
    [
      "a brief that lists it at another head",
      gateGithub(
        [mark()],
        comment("ok"),
        brief({ body: (brief().body ?? "").replaceAll(HEAD, PUSHED) }),
      ),
    ],
    [
      "an issue that is no brief",
      gateGithub([mark()], comment("ok"), brief({ user: { login: "bengous" } })),
    ],
    [
      "a label an agent put on the brief",
      {
        "repos/o/r/issues/events/777": labelEvent(VIA_CLAUDE),
        ...gateGithub([mark({ external_id: "label 777" })]),
      },
    ],
    [
      "a label he took off the brief",
      {
        "repos/o/r/issues/events/777": labelEvent(),
        ...gateGithub([mark({ external_id: "label 777" })]),
      },
    ],
    [
      "an event that is no approval",
      {
        "repos/o/r/issues/events/777": labelEvent({ label: { name: "ready" } }),
        ...gateGithub([mark({ external_id: "label 777" })]),
      },
    ],
    ["an ok on the pull request through an app", markedOnPull("ok", VIA_CLAUDE)],
    ["a comment on the pull request that says more", markedOnPull("ok, but rename it")],
    [
      "an ok on another pull request",
      markedOnPull("ok", { issue_url: "https://api.github.com/repos/o/r/issues/8" }),
    ],
    [
      "an ok older than the head",
      { ...markedOnPull("ok"), [GATE_RUNS]: gateRuns("2026-12-03T08:30:01Z") },
    ],
  ])("%s does not open the gate", async (_, answers) => {
    const { gh } = fakeGh(answers);

    expect(await gate(gh, "o/r", "bengous", 7, HEAD)).toBeNull();
  });
});

describe("parseArgs", () => {
  test("reads decide, withdraw and gate, and refuses anything else", () => {
    const who = ["--repo", "o/r", "--owner", "bengous"];

    expect(parseArgs(["decide", ...who, "--comment", "4242"])).toEqual({
      command: "decide",
      repo: "o/r",
      owner: "bengous",
      comment: 4242,
    });
    expect(parseArgs(["gate", ...who, "--pr", "7", "--head", HEAD])).toEqual({
      command: "gate",
      repo: "o/r",
      owner: "bengous",
      pr: 7,
      head: HEAD,
    });
    expect(parseArgs(["decide", ...who, "--label", "600"])).toEqual({
      command: "decide",
      repo: "o/r",
      owner: "bengous",
      brief: 600,
    });
    expect(parseArgs(["withdraw", ...who, "--comment", "4242", "--on", "7"])).toEqual({
      command: "withdraw",
      repo: "o/r",
      owner: "bengous",
      comment: 4242,
      on: 7,
    });
    expect(parseArgs(["withdraw", ...who, "--comment", "4242"])).toBeNull();
    expect(parseArgs(["decide", ...who, "--comment", "x"])).toBeNull();
    expect(parseArgs(["decide", ...who, "--pr", "7"])).toBeNull();
    expect(parseArgs(["gate", ...who, "--pr", "7", "--head", "main"])).toBeNull();
    expect(parseArgs(["approve", ...who, "--comment", "4242"])).toBeNull();
  });
});

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, string>>;
}

interface Workflow {
  readonly on: Readonly<Record<string, { readonly types: readonly string[] }>>;
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly if?: string;
        readonly permissions?: Readonly<Record<string, string>>;
        readonly steps?: readonly Step[];
      }
    >
  >;
}

async function workflowOf(file: string): Promise<Workflow> {
  // SAFETY: each workflow parses as a mapping of the fields `Workflow` names; a test that reads a missing one fails on its value.
  return parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows", file)).text(),
  ) as Workflow;
}

const SCRIPTS =
  "scripts/ci/owner-decision.ts\nscripts/ci/owner-brief.ts\nscripts/ci/owner-mention.ts\nscripts/ci/arm-auto-merge.ts\n";

/** dispatch.yml's checkout: the scripts of a brief's comment, and the trace of a fire. */
const DISPATCH_SCRIPTS = `${SCRIPTS}scripts/ci/trace-event.ts\n`;

describe("dispatch.yml and owner-gate.yml", () => {
  test("a comment of the owner, or his label on a brief, runs decide from dev, and fires nothing", async () => {
    const workflow = await workflowOf("dispatch.yml");
    const job = workflow.jobs["dispatch"];
    const steps = job?.steps ?? [];

    expect(workflow.on["issue_comment"]?.types).toEqual(["created", "edited", "deleted"]);
    expect(workflow.on["issues"]?.types).toEqual(["labeled", "unlabeled"]);
    expect(job?.if).toContain(
      "github.event.action == 'labeled' && github.event.label.name == 'ready' && github.event.sender.login == 'bengous'",
    );
    expect(job?.if).toContain(
      "github.event_name == 'issue_comment' && (github.event.issue.pull_request || contains(github.event.issue.labels.*.name, 'brief')) && github.event.comment.user.login == 'bengous'",
    );
    expect(job?.if).toContain(
      "github.event.label.name == 'human-approved' && contains(github.event.issue.labels.*.name, 'brief') && github.event.sender.login == 'bengous'",
    );
    expect(job?.permissions).toMatchObject({
      actions: "read",
      checks: "write",
      issues: "write",
      "pull-requests": "write",
    });
    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": DISPATCH_SCRIPTS,
    });
    expect(steps.find((step) => step.run?.includes("owner-decision.ts withdraw"))?.if).toBe(
      "github.event_name == 'issue_comment' && github.event.action != 'created'",
    );
    expect(steps.find((step) => step.run?.includes("owner-decision.ts decide"))?.if).toBe(
      "github.event.label.name != 'ready' && github.event.action != 'deleted'",
    );
    expect(steps.find((step) => step.id === "fire")?.if).toBe("github.event.label.name == 'ready'");
  });

  test("the owner gate checks the script out from the base and asks it once the label is missing", async () => {
    const steps = (await workflowOf("owner-gate.yml")).jobs["owner-gate"]?.steps ?? [];

    const checkedOut = String(
      steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.["sparse-checkout"],
    ).split("\n");

    expect(checkedOut).toEqual(expect.arrayContaining(SCRIPTS.trim().split("\n")));
    expect(
      steps.find((step) => step.name === "Hold a human change until the owner approves it")?.run,
    ).toContain(
      'bun ./scripts/ci/owner-decision.ts gate --repo "$REPO" --owner "$OWNER" --pr "$PR" --head "$HEAD"',
    );

    const ends = steps.find(
      (step) => step.name === "A push or a reopening ends the owner's approval",
    );

    expect(ends?.run).toContain(
      'gh api -X DELETE "repos/$REPO/issues/$PR/labels/brief-approved" --silent',
    );
    expect(ends?.run).toContain(
      `check-runs?check_name=${encodeURIComponent(APPROVAL)}&filter=all&per_page=100`,
    );
    expect(ends?.run).toContain('"repos/$REPO/check-runs/$mark" -f conclusion=neutral');
  });
});
