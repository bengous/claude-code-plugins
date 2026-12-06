import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import type { Gh } from "./owner-mention.ts";
import {
  type ApiComment,
  type ApiEvent,
  type ApiIssue,
  type ApiPull,
  close,
  closingRefs,
  gate,
  judge,
  parseArgs,
  released,
} from "./report-hold.ts";

const OWNER = "bengous";

function labeled(
  name: string,
  login = OWNER,
  app: ApiEvent["performed_via_github_app"] = null,
  event = "labeled",
): ApiEvent {
  return { event, actor: { login }, label: { name }, performed_via_github_app: app };
}

const APP = { slug: "claude" };

function closedBy(login = OWNER, app: ApiEvent["performed_via_github_app"] = null): ApiEvent {
  return { event: "closed", actor: { login }, performed_via_github_app: app };
}

describe("closingRefs", () => {
  test("reads each issue a closing keyword names, once", () => {
    expect(closingRefs("Closes #695.\n\nfixes #12, Resolved: #7 and see #3. closes #695")).toEqual([
      695, 12, 7,
    ]);
  });

  test("a body without one, or none, names nothing", () => {
    expect(closingRefs("Part of #4")).toEqual([]);
    expect(closingRefs(null)).toEqual([]);
  });
});

describe("judge", () => {
  const none = new Map<number, ApiEvent[]>();

  test("a pull request whose issue is not exploratory is free: it lands as today", () => {
    expect(judge([labeled("tier:low")], new Map([[5, [labeled("ready")]]]), OWNER)).toEqual({
      kind: "free",
    });
  });

  test("one that answers an exploratory issue is held, and says why", () => {
    const verdict = judge([], new Map([[5, [labeled("exploratory")]]]), OWNER);

    expect(verdict.kind).toBe("held");
    expect(verdict.kind === "held" && verdict.why).toContain("it answers the exploratory #5");
  });

  test("the mark removed from the issue or from the pull request, by anyone, still holds it", () => {
    const removed = [labeled("exploratory"), labeled("exploratory", OWNER, null, "unlabeled")];

    expect(judge([], new Map([[5, removed]]), OWNER).kind).toBe("held");
    expect(judge(removed, none, OWNER).kind).toBe("held");
  });

  test("the owner's merge-report, added without an app, releases it", () => {
    expect(judge([labeled("exploratory"), labeled("merge-report")], none, OWNER)).toEqual({
      kind: "released",
    });
  });

  test.each<[string, ApiEvent[]]>([
    ["added through an app", [labeled("merge-report", OWNER, APP)]],
    ["added by someone else", [labeled("merge-report", "someone")]],
    [
      "added, then removed",
      [labeled("merge-report"), labeled("merge-report", "someone", null, "unlabeled")],
    ],
  ])("merge-report %s releases nothing", (_, events) => {
    expect(released(events, OWNER)).toBe(false);
    expect(judge([labeled("exploratory"), ...events], none, OWNER).kind).toBe("held");
  });
});

interface FakeGh {
  readonly gh: Gh;
  readonly writes: string[][];
}

/** A `gh` that answers each read by its exact path, 404 where none answers, and records each write. */
type Read =
  | ApiPull
  | ApiIssue
  | readonly (readonly ApiEvent[])[]
  | readonly (readonly ApiComment[])[];

function fakeGh(reads: Readonly<Record<string, Read>>): FakeGh {
  const writes: string[][] = [];

  const gh: Gh = (args) => {
    if (args.includes("-X")) {
      writes.push([...args]);

      return Promise.resolve("");
    }

    const path = args.at(-1) ?? "";

    return path in reads
      ? Promise.resolve(JSON.stringify(reads[path]))
      : Promise.reject(new Error(`gh api ${path}: gh: Not Found (HTTP 404)`));
  };

  return { gh, writes };
}

function pull(fields: Partial<ApiPull> = {}): ApiPull {
  return { body: "Closes #5", merged_at: null, labels: [{ name: "tier:low" }], ...fields };
}

/** The pages of an issue's events, as `--paginate --slurp` wraps them. */
const events = (number: number): string => `repos/o/r/issues/${number}/events?per_page=100`;

/** The pages of an issue's comments, as `--paginate --slurp` wraps them. */
const comments = (number: number): string => `repos/o/r/issues/${number}/comments?per_page=100`;

function comment(
  login = OWNER,
  app: ApiComment["performed_via_github_app"] = null,
  at = "2026-12-06T01:00:00Z",
): ApiComment {
  return { created_at: at, user: { login }, performed_via_github_app: app };
}

/** A move of the pull request under the owner's login with no app, at a time. */
function turn(event: string, at: string): ApiEvent {
  return { event, created_at: at, actor: { login: OWNER }, performed_via_github_app: null };
}

const refusing: Gh = () => Promise.reject(new Error("gh api: Server Error (HTTP 502)"));

const issue = (fields: Partial<ApiIssue> = {}): ApiIssue => ({
  state: "open",
  labels: [{ name: "in-progress" }],
  ...fields,
});

describe("gate", () => {
  test("a green tier:low pull request of an exploratory issue is held: labelled exploratory, its tier label off", async () => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull(),
      [events(9)]: [[]],
      [events(5)]: [[labeled("exploratory")]],
    });

    const outcome = await gate(gh, "o/r", 9, OWNER);

    expect(outcome.pass).toBe(false);
    expect(outcome.message).toContain("held for bengous to read");
    expect(writes).toEqual([
      ["api", "-X", "POST", "repos/o/r/issues/9/labels", "-f", "labels[]=exploratory", "--silent"],
      ["api", "-X", "DELETE", "repos/o/r/issues/9/labels/tier%3Alow", "--silent"],
    ]);
  });

  test("a body that names an issue that does not exist leaves the pull request free", async () => {
    const { gh, writes } = fakeGh({ "repos/o/r/pulls/9": pull(), [events(9)]: [[]] });

    expect((await gate(gh, "o/r", 9, OWNER)).pass).toBe(true);
    expect(writes).toEqual([]);
  });

  test("a report the owner released passes on to its tier, its label kept", async () => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull({ labels: [{ name: "exploratory" }] }),
      [events(9)]: [[labeled("exploratory"), labeled("merge-report")]],
      [events(5)]: [[]],
    });

    expect(await gate(gh, "o/r", 9, OWNER)).toEqual({
      pass: true,
      message: "a report bengous released with merge-report: the tier judges it",
    });
    expect(writes).toEqual([]);
  });

  test("a read GitHub refuses otherwise fails the gate, which holds the merge", async () => {
    await expect(gate(refusing, "o/r", 9, OWNER)).rejects.toThrow("HTTP 502");
  });
});

describe("close", () => {
  test("a report the owner commented and closed without a merge closes its issue and takes in-progress off", async () => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull(),
      [events(9)]: [[labeled("exploratory"), closedBy()]],
      [comments(9)]: [[comment(OWNER, APP), comment()]],
      [events(5)]: [[]],
      "repos/o/r/issues/5": issue(),
    });

    expect(await close(gh, "o/r", 9, OWNER)).toBe("#9, a report closed unmerged, closes #5");
    expect(writes).toEqual([
      [
        "api",
        "-X",
        "PATCH",
        "repos/o/r/issues/5",
        "-f",
        "state=closed",
        "-f",
        "state_reason=completed",
        "--silent",
      ],
      ["api", "-X", "DELETE", "repos/o/r/issues/5/labels/in-progress", "--silent"],
    ]);
  });

  test.each<[string, ApiEvent]>([
    ["someone else", closedBy("someone")],
    ["the owner's login through an app", closedBy(OWNER, APP)],
  ])("a report closed by %s leaves its issue open", async (_, closing) => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull(),
      [events(9)]: [[closing]],
      [events(5)]: [[labeled("exploratory")]],
      "repos/o/r/issues/5": issue(),
    });

    expect(await close(gh, "o/r", 9, OWNER)).toBe(
      "#9, a report, was not closed by bengous without an app: its issues stay as they are",
    );
    expect(writes).toEqual([]);
  });

  test.each<[string, readonly ApiComment[]]>([
    ["no comment", []],
    ["only comments through an app", [comment(OWNER, APP)]],
    ["only comments of someone else", [comment("someone")]],
  ])(
    "a report closed under the owner's login without an app, with %s, leaves its issue open",
    async (_, said) => {
      const { gh, writes } = fakeGh({
        "repos/o/r/pulls/9": pull(),
        [events(9)]: [[labeled("exploratory", OWNER, APP), closedBy()]],
        [comments(9)]: [said],
        [events(5)]: [[]],
        "repos/o/r/issues/5": issue(),
      });

      expect(await close(gh, "o/r", 9, OWNER)).toBe(
        "#9, a report, carries no comment of bengous without an app: its issues stay as they are",
      );
      expect(writes).toEqual([]);
    },
  );

  test.each<[string, ApiEvent]>([
    ["marked ready", turn("ready_for_review", "2026-12-06T02:00:00Z")],
    ["reopened", turn("reopened", "2026-12-06T02:00:00Z")],
  ])(
    "a comment of his from before the report was last %s leaves its issue open on a close alone",
    async (_, since) => {
      const { gh, writes } = fakeGh({
        "repos/o/r/pulls/9": pull(),
        [events(9)]: [[labeled("exploratory", OWNER, APP), closedBy("someone"), since, closedBy()]],
        [comments(9)]: [[comment(OWNER, null, "2026-12-06T01:00:00Z")]],
        [events(5)]: [[]],
        "repos/o/r/issues/5": issue(),
      });

      expect(await close(gh, "o/r", 9, OWNER)).toBe(
        "#9, a report, carries no comment of bengous without an app: its issues stay as they are",
      );
      expect(writes).toEqual([]);
    },
  );

  test("his comment after the report was last marked ready, then his close, closes its issue", async () => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull(),
      [events(9)]: [
        [
          labeled("exploratory", OWNER, APP),
          turn("ready_for_review", "2026-12-06T01:00:00Z"),
          closedBy(),
        ],
      ],
      [comments(9)]: [[comment(OWNER, null, "2026-12-06T02:00:00Z")]],
      [events(5)]: [[]],
      "repos/o/r/issues/5": issue({ labels: [] }),
    });

    expect(await close(gh, "o/r", 9, OWNER)).toBe("#9, a report closed unmerged, closes #5");
    expect(writes.length).toBe(1);
  });

  test("a pull request that is no report, closed without a merge, leaves its issue open", async () => {
    const { gh, writes } = fakeGh({
      "repos/o/r/pulls/9": pull(),
      [events(9)]: [[closedBy()]],
      [events(5)]: [[labeled("ready")]],
    });

    expect(await close(gh, "o/r", 9, OWNER)).toBe("#9 is no report: its issues stay as they are");
    expect(writes).toEqual([]);
  });

  test("a merged one leaves its issues to its Closes", async () => {
    const { gh, writes } = fakeGh({ "repos/o/r/pulls/9": pull({ merged_at: "2026-12-04" }) });

    expect(await close(gh, "o/r", 9, OWNER)).toBe("#9 merged: its Closes closed its issues");
    expect(writes).toEqual([]);
  });
});

describe("parseArgs", () => {
  test("reads each command", () => {
    expect(parseArgs(["gate", "--repo", "o/r", "--pr", "9", "--owner", OWNER])).toEqual({
      command: "gate",
      repo: "o/r",
      pr: 9,
      owner: OWNER,
    });
    expect(parseArgs(["close", "--repo", "o/r", "--pr", "9", "--owner", OWNER])).toEqual({
      command: "close",
      repo: "o/r",
      pr: 9,
      owner: OWNER,
    });
  });

  test.each([
    [["gate", "--repo", "o/r", "--pr", "9"]],
    [["close", "--repo", "o/r", "--pr", "x"]],
    [["close", "--repo", "o/r", "--pr", "9"]],
    [["hold", "--repo", "o/r", "--pr", "9"]],
  ])("refuses %p", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

interface Step {
  readonly name?: string;
  readonly run?: string;
  readonly with?: { readonly "sparse-checkout"?: string; readonly ref?: string };
}

interface Workflow {
  readonly on: Readonly<Record<string, { readonly types?: readonly string[] } | null>>;
  readonly jobs: Readonly<
    Record<string, { readonly if?: string; readonly steps: readonly Step[] }>
  >;
}

async function workflow(name: string): Promise<Workflow> {
  // SAFETY: each workflow parses as a mapping of `on` and `jobs`, the fields `Workflow` names; a test that reads a
  // missing one fails on its value.
  return parse(
    await Bun.file(join(import.meta.dir, `../../.github/workflows/${name}`)).text(),
  ) as Workflow;
}

describe("the workflows", () => {
  test("the owner gate holds a report before any tier is judged, with the script checked out from dev", async () => {
    const steps = (await workflow("owner-gate.yml")).jobs["owner-gate"]?.steps ?? [];
    const hold = steps.findIndex((step) => step.run?.includes("report-hold.ts gate") === true);
    const tier = steps.findIndex((step) => step.name === "Tier of the head commit");

    expect(hold).toBeGreaterThan(-1);
    expect(hold).toBeLessThan(tier);
    expect(steps[0]?.with?.["sparse-checkout"]).toContain("scripts/ci/report-hold.ts");
  });

  test("a pull request closed without a merge runs the close, from dev", async () => {
    const unclaim = await workflow("unclaim.yml");
    const job = unclaim.jobs["report-closed"];

    expect(unclaim.on["pull_request_target"]?.types).toEqual(["closed"]);
    expect(job?.if).toContain("!github.event.pull_request.merged");
    expect(job?.steps[0]?.with?.ref).toBe("dev");
    expect(job?.steps[0]?.with?.["sparse-checkout"]).toContain("scripts/ci/report-hold.ts");
    expect(job?.steps.at(-1)?.run).toContain(
      'report-hold.ts close --repo "$REPO" --pr "$PR" --owner "$OWNER"',
    );
  });
});
