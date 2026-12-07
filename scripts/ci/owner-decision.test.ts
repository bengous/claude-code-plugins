import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import { APP_ROUTES, ENV, github, type Routes } from "./fake-github.ts";
import { type ApiIssue, itemsOf, render } from "./owner-brief.ts";
import {
  type ApiApprovalRun,
  type ApiBrief,
  type ApiDecisionComment,
  type ApiListedPull,
  answerOf,
  decide,
  decisionOf,
  gate,
  isOwners,
  judgeIssue,
  judgePull,
  parseArgs,
  RESTART_LABEL,
  restartAsApp,
  type Verdict,
} from "./owner-decision.ts";
import { APPROVAL, type ApiCheckRunPage, type Gh, waitsOnLabel } from "./owner-mention.ts";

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
    labels: [{ name: "tier:human" }],
    ...fields,
  };
}

function issue(number: number, fields: Partial<ApiIssue> = {}): ApiIssue {
  return {
    number,
    title: `Issue ${number}`,
    html_url: `https://github.com/o/r/issues/${number}`,
    state: "open",
    created_at: BEFORE,
    labels: [{ name: "proposed" }],
    user: { login: "bengous" },
    ...fields,
  };
}

/** A brief as owner-brief.ts renders it: pulls 7, 8 and 9 at HEAD, issues 10 and 11 proposed, or `issues`. */
function brief(fields: Partial<ApiBrief> = {}, issues: readonly number[] = [10, 11]): ApiBrief {
  const pulls = [7, 8, 9].map((number) => ({
    number,
    title: `Pull ${number}`,
    url: `u${number}`,
    head: HEAD,
    reason: null,
    diagrams: [],
  }));

  const proposed = issues.map((number) => ({
    number,
    title: `Issue ${number}`,
    url: `u${number}`,
  }));

  return {
    ...issue(600, {
      created_at: POSTED,
      labels: [{ name: "brief" }],
      user: { login: "github-actions[bot]" },
    }),
    body: render(
      // A report listed beside them, which no comment approves (`report-hold.ts`).
      {
        waiting: pulls,
        merged: [],
        proposed,
        others: 0,
        reports: [{ number: 12, title: "Report", url: "u12" }],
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
    body,
    user: { login: "bengous" },
    performed_via_github_app: null,
    ...fields,
  };
}

/** The Claude GitHub App, through which an agent writes with the owner's account. */
const VIA_CLAUDE = { performed_via_github_app: { slug: "claude" } };

/** One read's answer, as GitHub's REST API returns it, or as `--paginate --slurp` wraps its pages. */
type Answer = ApiDecisionComment | ApiBrief | ApiListedPull | ApiIssue | readonly ApiCheckRunPage[];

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
  test.each<[string, boolean, boolean, number[]]>([
    ["ok", true, false, []],
    ["OK, except #647", true, false, [647]],
    ["oui sauf #3 et #4, et encore #3", true, false, [3, 4]],
    ["Yes!", true, false, []],
    ["go", false, true, []],
    ["Lance sauf #12", false, true, [12]],
    ["okay", false, false, []],
    ["not ok", false, false, []],
    ["", false, false, []],
  ])("%p accepts %p, starts %p and leaves %p", (body, accepts, starts, left) => {
    expect(answerOf(body)).toEqual({ accepts, starts, left });
  });
});

describe("isOwners", () => {
  test("the owner's comment counts, the same words posted through an app do not", () => {
    expect(isOwners(comment("ok"), "bengous")).toBe(true);
    expect(isOwners(comment("ok", VIA_CLAUDE), "bengous")).toBe(false);
    expect(isOwners(comment("ok", { user: { login: "someone" } }), "bengous")).toBe(false);
  });
});

describe("judgePull and judgeIssue", () => {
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
  ])("one %s is not approved", (_, listed, runs, verdict) => {
    expect(judgePull(item, listed, runs, posted, ok)).toBe(verdict);
  });

  test("naming it leaves it waiting", () => {
    expect(judgePull(item, pull(7), waiting(), posted, answerOf("ok sauf #7"))).toBe("left");
  });

  test("an issue of the owner's that waits on ready, opened before the brief, is started", () => {
    const listed = { kind: "issue" as const, number: 10, sha: null };

    expect(judgeIssue(listed, issue(10), posted, "bengous", ok)).toBe("accepted");
    expect(judgeIssue(listed, issue(10, { created_at: AFTER }), posted, "bengous", ok)).toBe(
      "late",
    );
    expect(
      judgeIssue(
        listed,
        issue(10, { labels: [{ name: "proposed" }, { name: "in-progress" }] }),
        posted,
        "bengous",
        ok,
      ),
    ).toBe("stale");
    expect(judgeIssue(listed, issue(10, { labels: [] }), posted, "bengous", ok)).toBe("stale");
    expect(
      judgeIssue(listed, issue(10, { user: { login: "someone" } }), posted, "bengous", ok),
    ).toBe("stale");
    expect(judgeIssue(listed, issue(10), posted, "bengous", answerOf("ok #10"))).toBe("left");
  });
});

const decideGithub = (said: ApiDecisionComment, listed: ApiBrief = brief()) => ({
  "repos/o/r/issues/comments/4242": said,
  "repos/o/r/issues/600": listed,
  "repos/o/r/pulls/7": pull(7),
  "repos/o/r/pulls/8": pull(8),
  "repos/o/r/pulls/9": pull(9, { head: { sha: PUSHED, ref: "feature/x" } }),
  [`repos/o/r/commits/${HEAD}/check-runs`]: pages(waiting()),
  "repos/o/r/issues/10": issue(10),
  "repos/o/r/issues/11": issue(11, { created_at: AFTER }),
});

/** A restart GitHub refuses, as when the App's secrets are not set. */
const refused = (): Promise<void> =>
  Promise.reject(new Error("the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set"));

describe("decide", () => {
  test("the owner's ok approves each listed pull request at its head but the one he names, and starts no issue", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok except #8")));

    const restarted: number[] = [];

    const outcome = await decide(
      gh,
      (pr) => {
        restarted.push(pr);

        return Promise.resolve();
      },
      "o/r",
      "bengous",
      4242,
    );

    expect(outcome.started).toEqual([]);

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
    expect(calls.some((call) => call.some((arg) => arg.includes("issues/10")))).toBe(false);

    const body =
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")) ?? "";

    expect(body).toContain("- Approved at the head listed: #7\n- Refused, left waiting: #8\n");
    expect(body).toContain("- Not approved: it moved or no longer waits on you: #9");
    expect(body).not.toContain("Started");
    expect(body).not.toContain("did not start again");
    expect(itemsOf(body)).toEqual(itemsOf(brief().body ?? ""));
  });

  test("the owner's go starts each proposed issue but the late one, and approves no pull request", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("go")));

    const outcome = await decide(gh, refused, "o/r", "bengous", 4242);

    expect(outcome.started).toEqual([10]);
    expect(writes(calls).filter((call) => call.includes("repos/o/r/check-runs"))).toEqual([]);
    expect(writes(calls)).toContainEqual([
      "api",
      "-X",
      "POST",
      "repos/o/r/issues/10/labels",
      "--silent",
      "-f",
      "labels[]=ready",
    ]);

    const body =
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")) ?? "";

    expect(body).toContain("- Started: #10\n- Not started: opened after this brief: #11");
    expect(body).not.toContain("Approved");
  });

  test("past the cap, go starts no issue and the decision says so; naming one brings it under", async () => {
    const listed = brief({}, [10, 13, 14]);

    const answers = {
      ...decideGithub(comment("go"), listed),
      "repos/o/r/issues/13": issue(13),
      "repos/o/r/issues/14": issue(14),
    };

    const { gh, calls } = fakeGh(answers);

    expect((await decide(gh, refused, "o/r", "bengous", 4242)).started).toEqual([]);
    expect(writes(calls).filter((call) => call.some((arg) => arg.endsWith("/labels")))).toEqual([]);
    expect(
      writes(calls)
        .find((call) => call.includes("PATCH"))
        ?.find((arg) => arg.startsWith("body=")),
    ).toContain(
      "- Not started: more than 2 issues to start, so none started; name the ones to leave: #10, #13, #14",
    );

    const named = fakeGh({ ...answers, "repos/o/r/issues/comments/4242": comment("go #14") });

    expect((await decide(named.gh, refused, "o/r", "bengous", 4242)).started).toEqual([10, 13]);
  });

  test("a go on a brief whose issues are no longer proposed starts none of them", async () => {
    const { gh, calls } = fakeGh({
      ...decideGithub(comment("go")),
      "repos/o/r/issues/10": issue(10, { labels: [] }),
    });

    expect((await decide(gh, refused, "o/r", "bengous", 4242)).started).toEqual([]);
    expect(writes(calls).filter((call) => call.some((arg) => arg.endsWith("/labels")))).toEqual([]);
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

  test("the same words posted through an app approve and start nothing", async () => {
    const { gh, calls } = fakeGh(decideGithub(comment("ok", VIA_CLAUDE)));

    expect((await decide(gh, refused, "o/r", "bengous", 4242)).started).toEqual([]);
    expect(writes(calls)).toEqual([]);
  });

  test("a comment that does not accept, or one on an issue that is no brief, does nothing", async () => {
    for (const answers of [
      decideGithub(comment("not now")),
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
      decisionOf(comment("ok"), [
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
  ])("%s does not open the gate", async (_, answers) => {
    const { gh } = fakeGh(answers);

    expect(await gate(gh, "o/r", "bengous", 7, HEAD)).toBeNull();
  });
});

describe("parseArgs", () => {
  test("reads decide and gate, and refuses anything else", () => {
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
    expect(parseArgs(["decide", ...who, "--comment", "x"])).toBeNull();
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

/** dispatch.yml's checkout: the scripts of a brief's comment, and the trace of each fire. */
const DISPATCH_SCRIPTS = `${SCRIPTS}scripts/ci/trace-event.ts\nscripts/ci/report-hold.ts\n`;

describe("dispatch.yml and owner-gate.yml", () => {
  test("a comment of the owner on a brief runs decide from dev, and fires the routine on each issue it starts", async () => {
    const workflow = await workflowOf("dispatch.yml");
    const job = workflow.jobs["dispatch"];
    const steps = job?.steps ?? [];

    expect(workflow.on["issue_comment"]?.types).toEqual(["created"]);
    expect(job?.if).toContain("contains(github.event.issue.labels.*.name, 'brief')");
    expect(job?.permissions).toMatchObject({ checks: "write", issues: "write" });
    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": DISPATCH_SCRIPTS,
    });
    expect(steps.some((step) => step.run?.includes("owner-decision.ts decide"))).toBe(true);
    expect(steps.find((step) => step.id === "fire")?.run).toContain(
      'done < "$RUNNER_TEMP/started"',
    );
  });

  test("the owner gate checks the script out from the base and asks it once the label is missing", async () => {
    const steps = (await workflowOf("owner-gate.yml")).jobs["owner-gate"]?.steps ?? [];

    const checkedOut = String(
      steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.["sparse-checkout"],
    ).split("\n");

    expect(checkedOut).toEqual(expect.arrayContaining(SCRIPTS.trim().split("\n")));
    expect(
      steps.find(
        (step) => step.name === "Hold a human change until the owner labels it human-approved",
      )?.run,
    ).toContain(
      'bun ./scripts/ci/owner-decision.ts gate --repo "$REPO" --owner "$OWNER" --pr "$PR" --head "$HEAD"',
    );
    expect(steps.find((step) => step.name === "A push ends the owner's approval")?.run).toContain(
      'gh api -X DELETE "repos/$REPO/issues/$PR/labels/brief-approved" --silent',
    );
  });
});
