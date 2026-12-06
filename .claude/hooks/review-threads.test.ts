import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  firstTelling,
  type Gh,
  type Thread,
  type ThreadComment,
  toldKey,
  wakeMessage,
  wakeOf,
  waitsOnAuthor,
} from "./review-threads.ts";

const REPO = "o/r";

const BRANCH = "fix/thing";

const HEAD = "abc1230000000000000000000000000000000000";

const bot = (body: string): ThreadComment => ({
  login: "github-actions[bot]",
  body,
  url: "https://github.com/o/r/pull/7#discussion_r1",
});

const author = (body: string): ThreadComment => ({ login: "bengous", body, url: "" });

const NIT = bot("**Nit**: the helper is named after its caller.");

const IMPORTANT = bot("**Important**: the gate passes a red check.");

function thread(id: string, comments: readonly ThreadComment[], resolved = false): Thread {
  return { id, resolved, path: "scripts/x.ts", comments };
}

describe("waitsOnAuthor", () => {
  test("a Nit not resolved waits, answered or not: GitHub merges once it is resolved", () => {
    expect(waitsOnAuthor(thread("1", [NIT]))).toBe(true);
    expect(waitsOnAuthor(thread("1", [NIT, author("Declined: the name is the repo's.")]))).toBe(
      true,
    );
  });

  test("an Important finding waits until the author answers it, then stays open for the next round", () => {
    expect(waitsOnAuthor(thread("1", [IMPORTANT]))).toBe(true);
    expect(
      waitsOnAuthor(thread("1", [IMPORTANT, author("Wrong: the gate reads the newest run.")])),
    ).toBe(false);
  });

  test("a resolved thread waits on nobody", () => {
    expect(waitsOnAuthor(thread("1", [NIT], true))).toBe(false);
    expect(waitsOnAuthor(thread("1", [IMPORTANT], true))).toBe(false);
  });
});

describe("wakeMessage", () => {
  test("names each thread and the way to resolve it where the session runs", () => {
    const pull = { number: 7, draft: false, sha: HEAD };
    const local = wakeMessage(REPO, pull, [thread("PRRT_1", [NIT])], false);

    expect(local).toContain("Pull request #7 of o/r has 1 review thread(s) waiting on your answer");
    expect(local).toContain("A Nit that names a real defect of the change is fixed");
    expect(local).toContain("resolveReviewThread");
    expect(local).toContain("`scripts/x.ts` (thread PRRT_1)");
    expect(local).toContain("**Nit**: the helper is named after its caller.");

    expect(wakeMessage(REPO, pull, [thread("41", [NIT])], true)).toContain(
      "gh api -X POST repos/o/r/pulls/7/ccr/comments/<thread>/resolve",
    );
  });

  test("the told key is the pull request and its waiting threads, in any order", () => {
    const pull = { number: 7, draft: false, sha: HEAD };

    expect(toldKey(pull, [thread("b", [NIT]), thread("a", [NIT])])).toBe("#7 a,b");
  });
});

describe("firstTelling", () => {
  test("tells a set of threads once, and a different set again", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "review-threads-")), "told");

    expect(await firstTelling(file, "#7 a,b")).toBe(true);
    expect(await firstTelling(file, "#7 a,b")).toBe(false);
    expect(await firstTelling(file, "#7 a,b,c")).toBe(true);
  });
});

/** A gh that answers each read by the start of its path, in turn where a list of answers is given. */
interface FakeGh {
  readonly gh: Gh;
  readonly calls: string[][];
}

function fakeGh(answers: Readonly<Record<string, readonly unknown[]>>): FakeGh {
  const calls: string[][] = [];
  const served = new Map<string, number>();

  const gh: Gh = (args) => {
    calls.push([...args]);

    const key = args.includes("graphql")
      ? "graphql"
      : Object.keys(answers).find((prefix) => (args.at(-1) ?? "").startsWith(prefix));

    if (key === undefined) return Promise.resolve("[]");

    const list = answers[key] ?? [];
    const n = served.get(key) ?? 0;

    served.set(key, n + 1);

    return Promise.resolve(JSON.stringify(list[Math.min(n, list.length - 1)]));
  };

  return { gh, calls };
}

const PULLS = `repos/${REPO}/pulls?state=open&head=`;

const CHECKS = `repos/${REPO}/commits/${HEAD}/check-runs?check_name=review`;

const open = [{ number: 7, draft: false, head: { sha: HEAD } }];

const ENDED = "2026-12-06T01:00:00Z";

const review = (status: string, suite: number, completedAt = ENDED) => ({
  check_runs: [
    {
      id: suite,
      status,
      completed_at: status === "completed" ? completedAt : null,
      check_suite: { id: suite },
    },
  ],
});

/** An older review run that ended, and a newer one in `status`. */
const runs = (status: string) => ({
  check_runs: [
    { id: 1, status: "completed", completed_at: ENDED, check_suite: { id: 4 } },
    { id: 2, status, completed_at: status === "completed" ? ENDED : null, check_suite: { id: 9 } },
  ],
});

/** A sleep that returns at once and records how long it was asked for. */
function recorder(slept: number[]): (ms: number) => Promise<void> {
  return (ms) => {
    slept.push(ms);

    return Promise.resolve();
  };
}

const noSleep = (): Promise<void> => Promise.resolve();

/** A page of review threads as GraphQL gives it. */
const graphPage = (...threads: readonly Thread[]) => ({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: threads.map((one) => ({
            id: one.id,
            isResolved: one.resolved,
            path: one.path,
            comments: {
              nodes: one.comments.map((comment) => ({
                author: { login: comment.login },
                body: comment.body,
                url: comment.url,
              })),
            },
          })),
        },
      },
    },
  },
});

describe("wakeOf", () => {
  test("off the cloud, waits for the review of the head to end, then wakes on its Nit", async () => {
    const slept: number[] = [];

    const { gh } = fakeGh({
      [PULLS]: [open],
      [CHECKS]: [{ check_runs: [] }, review("in_progress", 5), review("completed", 5)],
      graphql: [[graphPage(thread("PRRT_1", [NIT]), thread("PRRT_2", [NIT], true))]],
    });

    const wake = await wakeOf(gh, REPO, BRANCH, false, recorder(slept));

    expect(slept).toHaveLength(2);
    expect(wake?.key).toBe("#7 PRRT_1");
    expect(wake?.message).toContain("has 1 review thread(s) waiting on your answer");
  });

  test("a newer review run still running is waited for, though an older one ended", async () => {
    const slept: number[] = [];

    const { gh } = fakeGh({
      [PULLS]: [open],
      [CHECKS]: [runs("queued"), runs("completed")],
      graphql: [[graphPage()]],
    });

    expect(await wakeOf(gh, REPO, BRANCH, false, recorder(slept))).toBeNull();
    expect(slept).toHaveLength(1);
  });

  test("a review run that held the draft and ended before the ready is waited past", async () => {
    const slept: number[] = [];

    const { gh } = fakeGh({
      [PULLS]: [open],
      [`repos/${REPO}/issues/7/events`]: [
        [[{ event: "ready_for_review", created_at: "2026-12-06T01:05:00Z" }]],
      ],
      [CHECKS]: [review("completed", 5), review("completed", 8, "2026-12-06T01:09:00Z")],
      graphql: [[graphPage(thread("PRRT_1", [NIT]))]],
    });

    const wake = await wakeOf(gh, REPO, BRANCH, false, recorder(slept));

    expect(slept).toHaveLength(1);
    expect(wake?.key).toBe("#7 PRRT_1");
  });

  test("gives up waiting after its budget, and still reads the threads", async () => {
    const { gh } = fakeGh({
      [PULLS]: [open],
      [CHECKS]: [review("in_progress", 5)],
      graphql: [[graphPage(thread("PRRT_1", [IMPORTANT]))]],
    });

    const wake = await wakeOf(gh, REPO, BRANCH, false, noSleep, 60_000);

    expect(wake?.key).toBe("#7 PRRT_1");
  });

  test("no open pull request for the branch: nothing, and no thread read", async () => {
    const { gh, calls } = fakeGh({ [PULLS]: [[]] });

    expect(await wakeOf(gh, REPO, BRANCH, false, noSleep)).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.at(-1)).toBe(`${PULLS}o%3Afix%2Fthing`);
  });

  test("in the cloud, reads the threads once through REST, with the comments' bodies", async () => {
    const { gh, calls } = fakeGh({
      [PULLS]: [open],
      [`repos/${REPO}/pulls/7/ccr/review_threads`]: [
        [
          { resolved: false, path: "a.ts", comment_ids: [41, 42] },
          { resolved: false, path: "b.ts", comment_ids: [43, 44] },
        ],
      ],
      [`repos/${REPO}/pulls/7/comments`]: [
        [
          [
            {
              id: 41,
              user: { login: "github-actions[bot]" },
              body: IMPORTANT.body,
              html_url: "u41",
            },
            {
              id: 42,
              user: { login: "bengous" },
              body: "Wrong: it reads the newest.",
              html_url: "u42",
            },
            { id: 43, user: { login: "github-actions[bot]" }, body: NIT.body, html_url: "u43" },
          ],
          [
            {
              id: 44,
              user: { login: "bengous" },
              body: "Declined: out of scope.",
              html_url: "u44",
            },
          ],
        ],
      ],
    });

    const wake = await wakeOf(gh, REPO, BRANCH, true, () =>
      Promise.reject(new Error("a cloud session never waits")),
    );

    expect(wake?.key).toBe("#7 43");
    expect(wake?.message).toContain("ccr/comments/<thread>/resolve");
    expect(calls.some((call) => call.includes("graphql"))).toBe(false);
    expect(calls.some((call) => (call.at(-1) ?? "").includes("check-runs"))).toBe(false);
  });
});
