import { describe, expect, test } from "bun:test";

import {
  type ApiPull,
  closingRefs,
  marksOf,
  parseArgs,
  payload,
  send,
  sessionId,
} from "./trace-event.ts";

const RUN = { id: "555", attempt: "2" };

const pull = (fields: Partial<ApiPull>): string =>
  JSON.stringify({
    body: "Closes #701.",
    head: { sha: "abcdef1234" },
    merged_at: null,
    merge_commit_sha: null,
    ...fields,
  });

test("a fire's session, as id or URL, session_ or cse_, is the cse_ id Claude Code marks its events with", () => {
  expect(sessionId("cse_012abc")).toBe("cse_012abc");
  expect(sessionId("session_012abc")).toBe("cse_012abc");
  expect(sessionId("https://claude.ai/code/cse_012abc")).toBe("cse_012abc");
  expect(sessionId("https://claude.ai/code/session_012abc\n")).toBe("cse_012abc");
  expect(sessionId("")).toBeNull();
  expect(sessionId("null")).toBeNull();
  expect(sessionId("cse_01;rm")).toBeNull();
});

test("each step takes its own flags, each once, and nothing else", () => {
  expect(
    parseArgs([
      "dispatch",
      "--repo",
      "o/r",
      "--issue",
      "7",
      "--by",
      "trunk-red",
      "--session",
      "session_x1",
    ]),
  ).toEqual({
    step: "dispatch",
    repo: "o/r",
    issue: 7,
    by: "trunk-red",
    session: "cse_x1",
  });
  expect(
    parseArgs(["dispatch", "--repo", "o/r", "--issue", "7", "--by", "dispatch", "--session", ""]),
  ).toMatchObject({
    session: null,
  });
  expect(
    parseArgs(["gate", "--repo", "o/r", "--pr", "9", "--sha", "abcdef1", "--action", "opened"]),
  ).toEqual({
    step: "gate",
    repo: "o/r",
    pr: 9,
    sha: "abcdef1",
    action: "opened",
    tier: null,
  });
  expect(parseArgs(["merge", "--repo", "o/r", "--pr", "9"])).toEqual({
    step: "merge",
    repo: "o/r",
    pr: 9,
  });
  expect(parseArgs(["merge", "--repo", "o/r", "--pr", "9", "--pr", "10"])).toBeNull();
  expect(parseArgs(["merge", "--repo", "o/r"])).toBeNull();
  expect(parseArgs(["dispatch", "--repo", "o/r", "--issue", "#7", "--by", "dispatch"])).toBeNull();
  expect(
    parseArgs(["gate", "--repo", "o/r", "--pr", "9", "--sha", "zz", "--action", "opened"]),
  ).toBeNull();
  expect(parseArgs(["review", "--repo", "o/r"])).toBeNull();
});

test("a dispatch is marked with its issue, its workflow, its run and its session, read from nowhere", async () => {
  const marks = await marksOf(
    () => Promise.reject(new Error("no read")),
    {
      step: "dispatch",
      repo: "o/r",
      issue: 7,
      by: "dispatch",
      session: "cse_x1",
    },
    RUN,
  );

  expect(marks).toEqual({
    "github.repository": "o/r",
    "github.run_id": "555",
    "github.run_attempt": "2",
    "factory.issue": "7",
    "factory.by": "dispatch",
    "ccr.session.id": "cse_x1",
  });
});

test("a gate is marked with the issues the pull request's body closes, joined, and the tier of its head", async () => {
  const marks = await marksOf(
    () => Promise.resolve(pull({ body: "Closes #701. Fixes #702" })),
    {
      step: "gate",
      repo: "o/r",
      pr: 9,
      sha: "abcdef1",
      action: "synchronize",
      tier: "low",
    },
    RUN,
  );

  expect(marks).toMatchObject({
    "github.pr": "9",
    "github.sha": "abcdef1",
    "factory.issue": "701_702",
    "github.action": "synchronize",
    "factory.tier": "low",
  });
});

test("a pull request that closes no issue carries no issue mark", async () => {
  const marks = await marksOf(
    () => Promise.resolve(pull({ body: null })),
    {
      step: "gate",
      repo: "o/r",
      pr: 9,
      sha: "abcdef1",
      action: "opened",
      tier: null,
    },
    RUN,
  );

  expect(marks).not.toHaveProperty("factory.issue");
  expect(marks).not.toHaveProperty("factory.tier");
});

test("a merge is recorded with the head and the merge commit, a close without a merge not at all", async () => {
  const merged = await marksOf(
    () => Promise.resolve(pull({ merged_at: "2026-12-07T10:40:00Z", merge_commit_sha: "fedcba9" })),
    { step: "merge", repo: "o/r", pr: 9 },
    RUN,
  );

  expect(merged).toMatchObject({
    "github.sha": "abcdef1234",
    "factory.merge_sha": "fedcba9",
    "factory.issue": "701",
  });
  expect(
    await marksOf(() => Promise.resolve(pull({})), { step: "merge", repo: "o/r", pr: 9 }, RUN),
  ).toBeNull();
});

test("a record carries its marks on the resource and on the record, as Claude Code carries its own", () => {
  const body = payload("dispatch", { "factory.issue": "7" }, 1_796_598_519_355);

  const [resource] = body.resourceLogs;
  const record = resource?.scopeLogs[0]?.logRecords[0];

  expect(resource?.resource.attributes).toContainEqual({
    key: "factory.issue",
    value: { stringValue: "7" },
  });
  expect(resource?.resource.attributes).toContainEqual({
    key: "factory.job",
    value: { stringValue: "dispatch" },
  });
  expect(record?.attributes.map((attribute) => attribute.key)).toEqual([
    "service.name",
    "factory.job",
    "factory.issue",
    "event.name",
  ]);
  expect(record?.timeUnixNano).toBe("1796598519355000000");
  expect(record?.body.stringValue).toBe("factory.dispatch");
});

test("a send Axiom refuses or that cannot reach it says so in a line that holds no token", async () => {
  const refused = await send(
    () => Promise.resolve(new Response("no", { status: 403 })),
    "https://a",
    "xaat-secret",
    "gate",
    {},
    0,
  );

  const unreachable = await send(
    () => Promise.reject(new TypeError("fetch failed")),
    "https://a",
    "xaat-secret",
    "gate",
    {},
    0,
  );

  expect(refused).toEqual({ ok: false, line: "Axiom answered 403 to factory.gate" });
  expect(unreachable).toEqual({ ok: false, line: "factory.gate not sent: TypeError" });
});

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
