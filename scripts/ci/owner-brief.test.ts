import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import {
  type ApiAnnotation,
  type ApiClosedPull,
  type ApiIssue,
  type ApiOpenPull,
  type Args,
  brief,
  diagramsOf,
  due,
  gateRunOf,
  MAX_BODY,
  mergedSince,
  parseArgs,
  proposedOf,
  reasonOf,
  render,
  settle,
  titleOf,
  isEmpty,
  MAX_WAIT_MS,
  notPlayedOf,
  ownersCallsOf,
  reportsOf,
  unreadyOf,
  unplayedOf,
  untilNextHour,
} from "./owner-brief.ts";
import {
  type ApiBriefIssue,
  type ApiCheckRun,
  type ApiThreadPage,
  type Gh,
  itemsOf,
  waitsOnLabel,
} from "./owner-mention.ts";

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const HEAD = "abc1230000000000000000000000000000000000";

const OTHER = "def4560000000000000000000000000000000000";

const MERGE = "9876540000000000000000000000000000000000";

const DIAGRAM = "flowchart LR\n  A[before] --> B[after]";

const BODY = `## Change\n\n\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n\nMore.`;

function open(
  number: number,
  labels: readonly string[],
  fields: Partial<ApiOpenPull> = {},
): ApiOpenPull {
  return {
    number,
    title: `Pull ${number}`,
    html_url: `https://github.com/o/r/pull/${number}`,
    draft: false,
    body: BODY,
    head: { sha: HEAD },
    labels: labels.map((name) => ({ name, color: "ededed" })),
    ...fields,
  };
}

function closed(
  number: number,
  merged_at: string | null,
  labels: readonly string[] = [],
): ApiClosedPull {
  return {
    number,
    title: `Merged ${number}`,
    html_url: `https://github.com/o/r/pull/${number}`,
    updated_at: merged_at ?? "2026-12-03T05:00:00Z",
    body: null,
    merged_at,
    merge_commit_sha: MERGE,
    labels: labels.map((name) => ({ name })),
  };
}

function issue(
  number: number,
  labels: readonly string[] = [],
  fields: Partial<ApiIssue> = {},
): ApiIssue {
  return {
    number,
    title: `Issue ${number}`,
    html_url: `https://github.com/o/r/issues/${number}`,
    state: "open",
    created_at: "2026-12-01T08:00:00Z",
    labels: labels.map((name) => ({ name })),
    user: { login: "bengous" },
    ...fields,
  };
}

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
  run("owner-gate", "failure", { id: 999 }),
];

describe("waitsOnLabel", () => {
  test("a ready tier:human pull request, green, its gate ended, waits on the label", () => {
    expect(waitsOnLabel(open(7, ["tier:human"]), green())).toBe(true);
  });

  test("a report held for the owner to read waits on his merge-report, not his label", () => {
    expect(waitsOnLabel(open(7, ["tier:human", "exploratory"]), green())).toBe(false);
  });

  test("a report the owner released waits on his label as any tier:human pull request", () => {
    expect(waitsOnLabel(open(7, ["tier:human", "exploratory", "merge-report"]), green())).toBe(
      true,
    );
  });

  test.each<[string, ApiOpenPull, () => ApiCheckRun[]]>([
    ["a draft", open(7, ["tier:human"], { draft: true }), green],
    ["a tier:low one", open(7, ["tier:low"]), green],
    ["one approved", open(7, ["tier:human", "human-approved"]), green],
    ["one the factory stopped", open(7, ["tier:human", "needs-human"]), green],
    [
      "a red test",
      open(7, ["tier:human"]),
      () => [run("test", "failure"), run("review", "success"), run("owner-gate", "failure")],
    ],
    [
      "a review still running",
      open(7, ["tier:human"]),
      () => [run("test", "success"), run("review", null), run("owner-gate", "failure")],
    ],
    [
      "a gate that has not ended",
      open(7, ["tier:human"]),
      () => [run("test", "success"), run("review", "success"), run("owner-gate", null)],
    ],
  ])("%s is left out", (_, pull, runs) => {
    expect(waitsOnLabel(pull, runs())).toBe(false);
  });
});

describe("gateRunOf", () => {
  test("a re-run of an older workflow run does not hide the newest one's gate", () => {
    const older = run("owner-gate", "failure");
    const newest = run("owner-gate", "failure");
    const rerun = run("owner-gate", "success", { check_suite: older.check_suite });

    expect(gateRunOf([older, newest, rerun])).toBe(newest);
  });
});

describe("reasonOf and diagramsOf", () => {
  test("the reason is the gate's Tier human notice, none without it", () => {
    const annotations: ApiAnnotation[] = [
      { title: null, message: "Tier human: bengous adds the human-approved label" },
      { title: "Tier human", message: "touches .github/" },
    ];

    expect(reasonOf(annotations)).toBe("touches .github/");
    expect(reasonOf([annotations[0]!])).toBeNull();
  });

  test("an unlabelled body gives its first Mermaid block, none when the body has none", () => {
    const one = [{ label: null, text: DIAGRAM }];

    expect(diagramsOf(`${BODY}\n\n\`\`\`mermaid\nflowchart TB\n\`\`\``)).toEqual(one);
    expect(diagramsOf(BODY.replaceAll("\n", "\r\n"))).toEqual(one);
    expect(diagramsOf("```ts\nconst a = 1;\n```")).toEqual([]);
    expect(diagramsOf(null)).toEqual([]);
  });

  test("a body in the pr skill's shape gives its Before diagram, then its After one", async () => {
    const body = await Bun.file(
      join(import.meta.dir, "../../github-flow/skills/pr/references/bodies/flow.md"),
    ).text();

    const diagrams = diagramsOf(body);

    expect(diagrams.map((diagram) => diagram.label)).toEqual(["Before", "After"]);
    expect(diagrams[0]?.text).toContain("ready --> round: factory starts a review");
    expect(diagrams[1]?.text).toContain("ready --> handback: a thread unanswered");
  });

  test("a Before with no After gives the Before alone", () => {
    expect(diagramsOf(`**Before**\n\n${BODY.slice(BODY.indexOf("```"))}`)).toEqual([
      { label: "Before", text: DIAGRAM },
    ]);
  });
});

describe("ownersCallsOf and notPlayedOf", () => {
  test("read each line of a body that leads with the words, a bullet or a bold lead-in aside", () => {
    const body = [
      "**Decided**",
      "",
      "- Owner's call: the pane stays closed by default",
      "- **Owner’s call:** one key instead of two",
      "- **Not played**: the live session",
      "The owner's call: not a line of its own",
    ].join("\r\n");

    expect(ownersCallsOf(body)).toEqual([
      "the pane stays closed by default",
      "one key instead of two",
    ]);
    expect(notPlayedOf(body)).toEqual(["the live session"]);
    expect(ownersCallsOf(null)).toEqual([]);
  });

  test.each<[string, string | null, string[]]>([
    ["at the end of a line", "51 pass. Not played: a real model.", ["a real model."]],
    ["with a word more", "Not played here: Windows", ["Windows"]],
    ["in a table", "| the live flow | not played: no login |", ["what its page names under Proof"]],
    ["nothing left unplayed", "Every case ran.", []],
    ["no body", null, []],
  ])("what was not played, %s", (_, body, expected) => {
    expect(notPlayedOf(body)).toEqual(expected);
  });
});

const comment = (body: string, author_association = "OWNER", login = "someone") => ({
  user: { login },
  author_association,
  body,
});

describe("unplayedOf", () => {
  const RUN = "https://run/1";

  test.each<[string, ReturnType<typeof comment>[], string[]]>([
    ["no comment", [], ["the workflow"]],
    ["the run that shows it", [comment(`Played: ${RUN}`)], []],
    ["a run in bold, in a list", [comment(`Seen.\n\n- **Played:** [run](${RUN})`)], []],
    ["labels in bold", [comment(`- **Played**: ${RUN}\n- **Not played**: Windows`)], ["Windows"]],
    ["a word with no run", [comment("Played: yes")], ["the workflow"]],
    ["a run quoted in a sentence", [comment(`Not yet Played: ${RUN}`)], ["the workflow"]],
    ["a collaborator", [comment(`Played: ${RUN}`, "COLLABORATOR")], []],
    ["the bot of the owner's agents", [comment(`Played: ${RUN}`, "NONE", "agents[bot]")], []],
    ["someone who only contributed", [comment(`Played: ${RUN}`, "CONTRIBUTOR")], ["the workflow"]],
    ["one part of two", [comment(`Played: ${RUN}\nNot played: Windows`)], ["Windows"]],
    ["a sentence on the rest", [comment(`Played: ${RUN}\n\nNothing is left not played.`)], []],
    [
      "the rest, later",
      [comment(`Played: ${RUN}\nNot played: Windows`), comment(`Played: ${RUN}`)],
      [],
    ],
  ])("what is left after %s", (_, comments, expected) => {
    expect(unplayedOf("Not played: the workflow", comments)).toEqual(expected);
  });
});

describe("mergedSince, unreadyOf and proposedOf", () => {
  const since = new Date("2026-12-02T18:00:00Z");

  test("lists the merges after the previous brief the owner neither approved nor merged", () => {
    const pulls = [
      closed(1, "2026-12-03T07:00:00Z"),
      closed(2, "2026-12-03T07:00:00Z", ["tier:human", "human-approved"]),
      closed(5, "2026-12-03T07:00:00Z", ["tier:low", "major"]),
      closed(3, null),
      closed(4, "2026-12-02T17:59:00Z"),
    ];

    expect(mergedSince(pulls, since).map((pull) => pull.number)).toEqual([1]);
  });

  test("lists the owner's open issues no ready or in-progress label moves, pull requests aside", () => {
    const issues = [
      issue(10),
      issue(11, ["ready"]),
      issue(12, ["in-progress"]),
      issue(13, ["blocked"]),
      issue(14, [], { pull_request: {} }),
      issue(15, [], { state: "closed" }),
    ];

    expect(unreadyOf(issues).map((item) => item.number)).toEqual([10, 13]);
  });

  test("proposes only the waiting issues labelled proposed: the rest of the stock is not listed", () => {
    const issues = [
      issue(10),
      issue(11, ["proposed"]),
      issue(12, ["proposed", "ready"]),
      issue(13, ["proposed", "in-progress"]),
      issue(14, ["proposed"], { state: "closed" }),
    ];

    expect(proposedOf(issues).map((item) => item.number)).toEqual([11]);
  });

  test("lists the ready reports the owner has not released, whatever their tier label", () => {
    const pulls = [
      open(20, ["exploratory"]),
      open(21, ["exploratory", "tier:human"]),
      open(22, ["exploratory", "merge-report"]),
      open(23, ["exploratory"], { draft: true }),
      open(24, ["tier:low"]),
    ];

    expect(reportsOf(pulls).map((item) => item.number)).toEqual([20, 21]);
  });
});

const at = (time: string): Date => new Date(time);

describe("due", () => {
  const hours = [9, 19];
  const zone = "Europe/Paris";

  test("once the hour passed in his zone, until a brief comes", () => {
    // 18:07 UTC is 19:07 in Paris in December.
    const evening = at("2026-12-03T18:07:00Z");

    expect(due(evening, [19], zone, null)).toBe(true);
    expect(due(evening, [19], zone, at("2026-12-02T18:07:00Z"))).toBe(true);
    expect(due(at("2026-12-03T18:40:00Z"), [19], zone, evening)).toBe(false);
  });

  test("one he asked for before the hour does not stand for the hour's", () => {
    expect(due(at("2026-12-03T18:07:00Z"), [19], zone, at("2026-12-03T17:50:00Z"))).toBe(true);
  });

  test("an evening GitHub served no run in is caught up by the first run after it, the next morning too", () => {
    const last = at("2026-12-02T18:00:00Z");

    expect(due(at("2026-12-03T17:59:00Z"), [19], zone, last)).toBe(false);
    expect(due(at("2026-12-03T22:50:00Z"), [19], zone, last)).toBe(true);
    expect(due(at("2026-12-04T06:00:00Z"), [19], zone, last)).toBe(true);
    // Caught up in the morning, the next one is the evening's.
    expect(due(at("2026-12-04T09:00:00Z"), [19], zone, at("2026-12-04T06:00:00Z"))).toBe(false);
    expect(due(at("2026-12-04T18:00:00Z"), [19], zone, at("2026-12-04T06:00:00Z"))).toBe(true);
  });

  test("each of several hours has its own", () => {
    expect(due(at("2026-12-03T08:07:00Z"), hours, zone, at("2026-12-02T18:07:00Z"))).toBe(true);
    expect(due(at("2026-12-03T10:07:00Z"), hours, zone, at("2026-12-03T08:07:00Z"))).toBe(false);
  });

  test("the wait until the next hour is his zone's, never null", () => {
    expect(untilNextHour(at("2026-12-03T17:59:30Z"), { hours: [19], tz: zone })).toBe(30_000);
    expect(untilNextHour(at("2026-12-03T18:00:00Z"), { hours: [19], tz: zone })).toBe(DAY_MS);
    expect(untilNextHour(at("2026-12-03T10:00:00Z"), { hours, tz: zone })).toBe(8 * HOUR_MS);
  });

  test("the title names the owner's date and hour", () => {
    expect(titleOf(new Date("2026-12-03T18:07:00Z"), zone)).toBe("Brief 2026-12-03 19:00");
  });
});

describe("render and itemsOf", () => {
  const since = new Date("2026-12-02T18:07:00Z");

  const listed = {
    waiting: [
      {
        number: 7,
        title: "Ask @someone",
        url: "u7",
        head: HEAD,
        reason: "touches .github/",
        diagrams: [
          { label: "Before" as const, text: DIAGRAM },
          { label: "After" as const, text: "flowchart LR\n  B --> C" },
        ],
      },
      { number: 8, title: "No diagram", url: "u8", head: OTHER, reason: null, diagrams: [] },
    ],
    merged: [
      { number: 1, title: "Merged", url: "u1", sha: MERGE, calls: ["off by default, for @all"] },
    ],
    proposed: [{ number: 10, title: "Issue", url: "u10" }],
    others: 61,
    reports: [{ number: 12, title: "Report", url: "u12" }],
  };

  test("one mention of the owner, each item with its head, reason and diagram, and no other mention", () => {
    const body = render(listed, "bengous", since);

    expect(body.match(/@\w/gu)).toEqual(["@b"]);
    expect(body).toStartWith("@bengous ");
    expect(body).toContain("Ask &#64;someone");
    expect(body).toContain("Head `abc1230`. Gate: touches .github/");
    expect(body).toContain(
      `**Before**\n\n\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n\n**After**\n\n\`\`\`mermaid\nflowchart LR\n  B --> C\n\`\`\``,
    );
    expect(body).toContain("The gate gave no reason.");
    expect(body).toContain("## Merged without you (1)");
    expect(body).toContain("\n  - Your call: off by default, for &#64;all\n");
    expect(body).toContain("## Issues proposed to start (1)");
  });

  test("one word approves the pull requests and starts no issue, another starts the proposed issues", () => {
    const body = render(listed, "bengous", since);

    expect(body).toContain(
      "Comment `ok`, `oui`, `yes` on this brief: it approves each pull request below at the head it shows, and starts no issue.",
    );
    expect(body).toContain(
      "`ok` approves it at `abc1230`; `#7` in your comment leaves it waiting.",
    );
    expect(body).toContain(
      "Comment `go`, `lance` on this brief, apart from your `ok`: it labels each issue below `ready`",
    );
    expect(body).toContain("- [#10](u10) Issue <!-- brief:issue 10 -->");
  });

  test("the rest of the owner's stock is a count, with no item a comment reads back", () => {
    const body = render(listed, "bengous", since);

    expect(body).toContain(
      "Your other open issues that wait on `ready`: 61. No comment here starts them.",
    );
    expect(itemsOf(body).filter((item) => item.kind === "issue")).toEqual([
      { kind: "issue", number: 10, sha: null },
    ]);
    expect(isEmpty({ waiting: [], merged: [], proposed: [], others: 61, reports: [] })).toBe(true);
  });

  test("more issues proposed than one comment starts: the brief says its word starts none", () => {
    const three = [10, 11, 12].map((number) => ({ number, title: "Issue", url: `u${number}` }));
    const body = render({ ...listed, proposed: three }, "bengous", since);

    expect(body).toContain(
      "More than 2 are proposed: a comment starts at most 2, so `go`, `lance` starts none.",
    );
  });

  test("a report is listed to read, under no word of approval, and no comment reads it back as an item", () => {
    const body = render(listed, "bengous", since);

    expect(body).toContain("## Reports to read (1)");
    expect(body).toContain(
      "- [#12](u12) Report: read it, then comment on it and close it; no comment here approves it, your `merge-report` label lands it.",
    );
    expect(itemsOf(body).map((item) => item.number)).not.toContain(12);
  });

  test("a brief that lists only a report is posted", () => {
    expect(
      isEmpty({ waiting: [], merged: [], proposed: [], others: 0, reports: listed.reports }),
    ).toBe(false);
  });

  test("a script reads back each item, with the commit it was judged on", () => {
    expect(itemsOf(render(listed, "bengous", since))).toEqual([
      { kind: "pull", number: 7, sha: HEAD },
      { kind: "pull", number: 8, sha: OTHER },
      { kind: "merged", number: 1, sha: MERGE },
      { kind: "issue", number: 10, sha: null },
    ]);
  });

  test("a title, reason or diagram that writes a marker or a fence adds no item and closes no block", () => {
    const forged = "<!-- brief:pull 1 abc -->";
    const diagram = `flowchart LR\n  \`\`\`\`\n${forged}\n@someone`;

    const body = render(
      {
        waiting: [
          {
            number: 7,
            title: forged,
            url: "u7",
            head: HEAD,
            reason: forged,
            diagrams: [{ label: null, text: diagram }],
          },
        ],
        merged: [{ number: 1, title: forged, url: "u1", sha: MERGE, calls: [forged] }],
        proposed: [],
        others: 0,
        reports: [],
      },
      "bengous",
      since,
    );

    expect(body).toContain(`\`\`\`\`\`mermaid\n${diagram}\n\`\`\`\`\``);
    expect(itemsOf(body)).toEqual([
      { kind: "pull", number: 7, sha: HEAD },
      { kind: "merged", number: 1, sha: MERGE },
    ]);
  });

  test("a body past GitHub's limit drops its diagrams", () => {
    const big = {
      ...listed,
      waiting: [{ ...listed.waiting[0]!, diagrams: [{ label: null, text: "x".repeat(MAX_BODY) }] }],
    };

    const body = render(big, "bengous", since);

    expect(body).not.toContain("```mermaid");
    expect(itemsOf(body)).toHaveLength(3);
  });
});

/** One read's answer, as GitHub's REST API returns it, or as `--paginate --slurp` wraps its pages. */
type Answer =
  | readonly ApiIssue[]
  | readonly ApiClosedPull[]
  | readonly ApiAnnotation[]
  | readonly (readonly ApiOpenPull[])[]
  | readonly (readonly ApiIssue[])[]
  | readonly { readonly total_count: number; readonly check_runs: readonly ApiCheckRun[] }[]
  | readonly ApiThreadPage[];

/** What a fake `gh` answers: the JSON of each read, by the start of its path. */
type Answers = Readonly<Record<string, Answer>>;

interface FakeGh {
  readonly gh: Gh;
  readonly calls: string[][];
}

function fakeGh(answers: Answers): FakeGh {
  const calls: string[][] = [];

  const gh: Gh = (args) => {
    calls.push([...args]);

    if (args.includes("POST")) return Promise.resolve(JSON.stringify({ number: 900 }));

    if (args.includes("PATCH")) return Promise.resolve("");

    // A GraphQL read is answered by the pull request it names: `graphql pr=<n>`.
    const path = args.includes("graphql")
      ? `graphql ${args.find((arg) => arg.startsWith("pr=")) ?? ""}`
      : (args.at(-1) ?? "");

    const answer = Object.entries(answers).find(([prefix]) => path.startsWith(prefix));

    return Promise.resolve(JSON.stringify(answer?.[1] ?? []));
  };

  return { gh, calls };
}

/** The review threads of a pull request, as `THREADS_QUERY` pages them: `unresolved` of them not resolved. */
const threads = (unresolved: number): ApiThreadPage[] => [
  {
    data: {
      repository: {
        pullRequest: {
          reviewDecision: null,
          reviewThreads: {
            nodes: [
              ...Array.from({ length: unresolved }, () => ({ isResolved: false })),
              { isResolved: true },
            ],
          },
        },
      },
    },
  },
];

const ARGS: Args = {
  repo: "o/r",
  owner: "bengous",
  base: "dev",
  hours: [9, 19],
  tz: "Europe/Paris",
  settle: false,
  now: false,
};

/** The hours the workflow gives. */
const EVENING: Args = { ...ARGS, hours: [19] };

/** A brief the owner asks for. */
const ASKED: Args = { ...EVENING, now: true };

const AT_SEVEN_PM = new Date("2026-12-03T18:00:00Z");

const AT_NINE = new Date("2026-12-03T08:07:00Z");

/** Outside the owner's hours. */
const AT_ELEVEN = new Date("2026-12-03T10:07:00Z");

const previousBrief = issue(500, ["brief"], {
  created_at: "2026-12-02T18:07:00Z",
  user: { login: "github-actions[bot]" },
});

/** One pull request ready to merge (7), one with an open thread (6), one merged and one proposed issue. */
const READY = {
  "repos/o/r/issues?state=all&labels=brief": [
    issue(501, ["brief"], { created_at: "2026-12-03T07:00:00Z" }),
    previousBrief,
  ],
  "repos/o/r/pulls?state=open&base=dev": [
    [
      open(6, ["tier:human"]),
      open(7, ["tier:human"]),
      open(8, ["tier:low"]),
      open(9, ["tier:human"], { draft: true }),
    ],
  ],
  "graphql pr=6": threads(1),
  "graphql pr=7": threads(0),
  [`repos/o/r/commits/${HEAD}/check-runs`]: [{ total_count: 3, check_runs: green() }],
  "repos/o/r/check-runs/999/annotations": [{ title: "Tier human", message: "touches .github/" }],
  "repos/o/r/pulls?state=closed&base=dev": [
    closed(1, "2026-12-03T07:00:00Z"),
    closed(2, "2026-12-02T10:00:00Z"),
  ],
  "repos/o/r/issues?state=open&creator=bengous": [
    [issue(10), issue(11, ["ready"]), issue(13, ["proposed"])],
  ],
} satisfies Answers;

/** `READY`, with nothing that waits on the owner's label. */
const QUIET = {
  ...READY,
  "repos/o/r/pulls?state=open&base=dev": [[open(8, ["tier:low"])]],
} satisfies Answers;

/** The newest brief, from `github-actions[bot]`, that lists pull request 7 at `sha`. */
const newestBrief = (sha: string, state: string): ApiIssue & ApiBriefIssue => ({
  ...issue(501, ["brief"], {
    state,
    created_at: "2026-12-03T07:00:00Z",
    user: { login: "github-actions[bot]" },
  }),
  body: `<!-- brief:pull 7 ${sha} -->`,
});

/** `READY`, with the newest brief that lists pull request 7 at `sha`. */
const listing = (sha: string, state = "open", answers: Answers = {}): FakeGh =>
  fakeGh({
    ...READY,
    ...answers,
    "repos/o/r/issues?state=all&labels=brief": [newestBrief(sha, state)],
  });

describe("brief", () => {
  test("posts one brief from GitHub's JSON, closes the previous one, and reads the gate's reason; a pull request with an open thread is not ready to merge", async () => {
    const { gh, calls } = fakeGh(READY);

    expect(await brief(gh, ARGS, AT_NINE)).toBe(
      "posted #900: 1 waiting, 1 merged, 1 proposed, 1 other issues, 0 reports",
    );

    const post = calls.find((call) => call.includes("POST"));
    const body = post?.find((arg) => arg.startsWith("body=")) ?? "";

    expect(post).toContain("repos/o/r/issues");
    expect(post).toContain("title=Brief 2026-12-03 09:00");
    expect(post).toContain("labels[]=brief");
    expect(itemsOf(body)).toEqual([
      { kind: "pull", number: 7, sha: HEAD },
      { kind: "merged", number: 1, sha: MERGE },
      { kind: "issue", number: 13, sha: null },
    ]);
    expect(body).toContain("Gate: touches .github/");
    expect(body).toContain("Your other open issues that wait on `ready`: 1.");
    expect(body).toContain("since 2026-12-02T18:07:00.000Z");
    expect(calls.find((call) => call.includes("PATCH"))).toEqual([
      "api",
      "-X",
      "PATCH",
      "repos/o/r/issues/500",
      "--silent",
      "-f",
      "state=closed",
    ]);
  });

  test("a brief with nothing to list is not posted", async () => {
    const { gh, calls } = fakeGh({ "repos/o/r/issues?state=all&labels=brief": [previousBrief] });

    expect(await brief(gh, ARGS, AT_NINE)).toBe(
      "nothing to list since 2026-12-02T18:07:00.000Z: no brief",
    );
    expect(calls.filter((call) => call.includes("POST") || call.includes("PATCH"))).toEqual([]);
  });

  test("asked for before the owner's hour, posts once a pull request waits on his label", async () => {
    const { gh, calls } = fakeGh(READY);

    expect(await brief(gh, ASKED, AT_ELEVEN)).toBe(
      "posted #900: 1 waiting, 1 merged, 1 proposed, 1 other issues, 0 reports",
    );
    expect(calls.find((call) => call.includes("POST"))).toContain("title=Brief 2026-12-03 11:00");
  });

  test("asked for before the owner's hour, posts nothing when no pull request waits on his label", async () => {
    const { gh, calls } = fakeGh(QUIET);

    expect(await brief(gh, ASKED, AT_ELEVEN)).toBe("nothing waits on bengous: no brief");
    expect(calls.filter((call) => call.includes("POST") || call.includes("PATCH"))).toEqual([]);
  });

  test("at one of the owner's hours, posts the brief that is due even when nothing waits", async () => {
    expect(await brief(fakeGh(QUIET).gh, ARGS, AT_NINE)).toBe(
      "posted #900: 0 waiting, 1 merged, 1 proposed, 1 other issues, 0 reports",
    );
  });

  test("at one of the owner's hours, posts the brief that is due even when the open brief lists each waiting pull request", async () => {
    expect(await brief(listing(HEAD).gh, ARGS, AT_NINE)).toStartWith("posted #900: 1 waiting");
  });

  test.each(["open", "closed"])(
    "asked for before the owner's hour, posts nothing when the newest brief, %s, lists each waiting pull request at its head, and posts once one moved",
    async (state) => {
      const listed = listing(HEAD, state);

      expect(await brief(listed.gh, ASKED, AT_ELEVEN)).toBe(
        "every pull request that waits is in #501 already: no brief",
      );
      expect(
        listed.calls.filter((call) => call.includes("POST") || call.includes("PATCH")),
      ).toEqual([]);

      expect(await brief(listing(MERGE, state).gh, ASKED, AT_ELEVEN)).toStartWith("posted #900:");
    },
  );
});

/** `settle` at `now`, with how long it slept. */
async function settled(fake: FakeGh, now: Date): Promise<{ post: boolean; slept: number[] }> {
  const slept: number[] = [];

  const { post } = await settle(fake.gh, EVENING, now, (ms) => {
    slept.push(ms);

    return Promise.resolve();
  });

  return { post, slept };
}

describe("settle", () => {
  const EVENING_BEFORE = { ...READY, "repos/o/r/issues?state=all&labels=brief": [previousBrief] };

  const QUIET_BEFORE = { ...QUIET, "repos/o/r/issues?state=all&labels=brief": [previousBrief] };

  test("a pull request that waits on his label has the run wait for his hour, and post then", async () => {
    // 15:00 in Paris.
    expect(await settled(fakeGh(EVENING_BEFORE), new Date("2026-12-03T14:00:00Z"))).toEqual({
      post: true,
      slept: [4 * HOUR_MS],
    });
  });

  test("the hour is further than a job lasts: a later run has the brief", async () => {
    expect(await settled(fakeGh(EVENING_BEFORE), AT_ELEVEN)).toEqual({ post: false, slept: [] });
    expect(
      (await settled(fakeGh(EVENING_BEFORE), new Date(AT_SEVEN_PM.getTime() - MAX_WAIT_MS))).post,
    ).toBe(true);
  });

  test("nothing waits on his label: no wait", async () => {
    expect(await settled(fakeGh(QUIET_BEFORE), new Date("2026-12-03T14:00:00Z"))).toEqual({
      post: false,
      slept: [],
    });
  });

  test("a review thread still open starts the wait too: no event tells when it is resolved", async () => {
    const threaded = fakeGh({
      ...EVENING_BEFORE,
      "repos/o/r/pulls?state=open&base=dev": [[open(6, ["tier:human"])]],
    });

    expect((await settled(threaded, new Date("2026-12-03T14:00:00Z"))).post).toBe(true);
  });

  test("past his hour with no brief since, the first run posts at once, that evening or the next morning", async () => {
    for (const time of ["2026-12-03T18:00:00Z", "2026-12-03T22:50:00Z", "2026-12-04T06:00:00Z"]) {
      expect(await settled(fakeGh(QUIET_BEFORE), new Date(time))).toEqual({
        post: true,
        slept: [],
      });
    }
  });

  test("the day's brief came: no other until the next evening, whatever turns green", async () => {
    const came = fakeGh({
      ...READY,
      "repos/o/r/issues?state=all&labels=brief": [
        { ...previousBrief, created_at: "2026-12-03T18:01:00Z" },
      ],
    });

    expect(await settled(came, new Date("2026-12-03T18:30:00Z"))).toEqual({
      post: false,
      slept: [],
    });
    // Two runs found it due: the second, which reads GitHub again, posts none.
    expect(await brief(came.gh, EVENING, new Date("2026-12-03T18:30:00Z"))).toBe(
      "a brief came since the owner's last hour: no brief",
    );
    expect(came.calls.filter((call) => call.includes("POST"))).toEqual([]);
  });
});

describe("parseArgs", () => {
  test("reads the repository, the owner, the base, the hours and the zone, and refuses anything else", () => {
    const args = [
      "--repo",
      "o/r",
      "--owner",
      "bengous",
      "--base",
      "dev",
      "--hours",
      "9,19",
      "--tz",
    ];

    expect(parseArgs([...args, "Europe/Paris"])).toEqual(ARGS);
    expect(parseArgs([...args, "Mars/Olympus"])).toBeNull();
    expect(parseArgs([...args.slice(0, 7), "9,24", "--tz", "UTC"])).toBeNull();
    expect(parseArgs([...args.slice(0, 7), "nine", "--tz", "UTC"])).toBeNull();
    expect(parseArgs([...args, "UTC", "extra"])).toBeNull();
    expect(parseArgs([...args, "Europe/Paris", "--settle"])).toEqual({ ...ARGS, settle: true });
    expect(parseArgs([...args, "Europe/Paris", "--now"])).toEqual({ ...ARGS, now: true });
    expect(parseArgs([...args, "Europe/Paris", "--settle", "--now"])).toBeNull();
  });
});

interface Workflow {
  readonly name: string;
  readonly on: {
    readonly workflow_run?: {
      readonly workflows: readonly string[];
      readonly types: readonly string[];
    };
    readonly schedule?: readonly { readonly cron: string }[];
    readonly workflow_dispatch?: unknown;
  };
  readonly concurrency?: { readonly group: string };
  readonly env?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly if?: string;
        readonly needs?: string;
        readonly concurrency?: { readonly group: string };
        readonly outputs?: Readonly<Record<string, string>>;
        readonly permissions?: Readonly<Record<string, string>>;
        readonly steps?: readonly {
          readonly id?: string;
          readonly uses?: string;
          readonly run?: string;
          readonly env?: Readonly<Record<string, string>>;
          readonly with?: Readonly<Record<string, string>>;
        }[];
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

const RUN =
  'bun ./scripts/ci/owner-brief.ts --repo "$REPO" --owner "$OWNER" --base "$BRANCH" --hours "$HOURS" --tz "$ZONE"';

describe("owner-brief.yml", () => {
  test("the end of CI, the review or the owner gate starts it, and no schedule alone", async () => {
    const workflow = await workflowOf("owner-brief.yml");

    const watched = await Promise.all(
      ["ci.yml", "review.yml", "owner-gate.yml"].map(async (file) => (await workflowOf(file)).name),
    );

    expect(workflow.on.workflow_run).toEqual({ workflows: watched, types: ["completed"] });
    expect(workflow.on.schedule).toEqual([{ cron: "7,37 * * * *" }]);
    expect(workflow.on.workflow_dispatch).toEqual({
      inputs: {
        now: {
          description: "Post now, at any hour, once a pull request waits on the owner's label",
          type: "boolean",
          default: false,
        },
      },
    });
    expect(workflow.env).toMatchObject({
      HOURS: "${{ vars.OWNER_BRIEF_HOURS || '19' }}",
      ZONE: "${{ vars.OWNER_BRIEF_TZ || 'Europe/Paris' }}",
    });
  });

  test("a run waits for the hour, then posts, both from dev, unless OWNER_BRIEF is off", async () => {
    const { settle: settles, brief: posts } = (await workflowOf("owner-brief.yml")).jobs;

    for (const job of [settles, posts]) {
      expect(
        job?.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))?.with,
      ).toMatchObject({
        ref: "dev",
        "sparse-checkout": "scripts/ci/owner-brief.ts\nscripts/ci/owner-mention.ts\n",
      });
    }

    expect(settles?.permissions).toMatchObject({ issues: "read", checks: "read" });
    expect(settles?.outputs).toEqual({ post: "${{ steps.settle.outputs.post }}" });
    expect(settles?.steps?.at(-1)).toMatchObject({
      id: "settle",
      run: `${RUN} --settle >> "$GITHUB_OUTPUT"`,
    });
    expect(posts?.needs).toBe("settle");
    expect(posts?.permissions).toMatchObject({ issues: "write", checks: "read" });
    expect(posts?.steps?.at(-1)).toMatchObject({
      env: { NOW: "${{ inputs.now && '--now' || '' }}" },
      run: `${RUN} \${NOW:+"$NOW"}`,
    });
  });

  test("a run asked for now skips the wait, waits behind no run that waits for the hour, and never posts beside another", async () => {
    const workflow = await workflowOf("owner-brief.yml");

    expect(workflow.jobs["settle"]?.if).toBe("vars.OWNER_BRIEF != 'off' && !inputs.now");
    // The skipped settle job skips the one that needs it, unless its condition calls a status function.
    expect(workflow.jobs["brief"]?.if).toBe(
      "${{ !cancelled() && vars.OWNER_BRIEF != 'off' && (inputs.now || needs.settle.outputs.post == 'true') }}",
    );
    expect(workflow.concurrency?.group).toBe("owner-brief-${{ inputs.now && 'now' || 'settle' }}");
    expect(workflow.jobs["brief"]?.concurrency?.group).toBe("owner-brief");
  });
});
