import { expect, test } from "bun:test";

import {
  chronology,
  type Detail,
  detailQuery,
  parseArgs,
  rows,
  skeletonQuery,
  type Step,
  trace,
} from "./trace.ts";

const step = (fields: Partial<Step> & Pick<Step, "time" | "job">): Step => ({
  pr: "",
  sha: "",
  run: "",
  attempt: "1",
  session: "",
  by: "",
  action: "",
  tier: "",
  ...fields,
});

const DISPATCH = step({
  time: "2026-12-07T10:00:00Z",
  job: "dispatch",
  run: "100",
  session: "cse_abc",
  by: "dispatch",
});

const GATE = step({
  time: "2026-12-07T10:20:00Z",
  job: "gate",
  pr: "750",
  sha: "1234567890abcdef",
  action: "opened",
  tier: "low",
});

const MERGE = step({
  time: "2026-12-07T10:40:00Z",
  job: "merge",
  pr: "750",
  sha: "1234567890abcdef",
});

const SESSION: Detail = {
  session: "cse_abc",
  job: "",
  pr: "",
  sha: "",
  run: "",
  n: 420,
  first: "2026-12-07T10:00:05Z",
  last: "2026-12-07T10:19:00Z",
  mentions: 1,
};

const ROUND: Detail = {
  session: "",
  job: "review",
  pr: "750",
  sha: "1234567890abcdef",
  run: "200",
  n: 90,
  first: "2026-12-07T10:22:00Z",
  last: "2026-12-07T10:30:00Z",
  mentions: 0,
};

/** The fire's own record, which carries the session it started: no event of that session. */
const FIRED: Detail = {
  session: "cse_abc",
  job: "dispatch",
  pr: "",
  sha: "",
  run: "100",
  n: 1,
  first: "2026-12-07T10:00:00Z",
  last: "2026-12-07T10:00:00Z",
  mentions: 0,
};

test("an issue dispatched, spoken for, gated, reviewed and merged in order is complete, its steps in time order", () => {
  const result = chronology(701, [MERGE, GATE, DISPATCH], [ROUND, FIRED, SESSION]);

  expect(result.gaps).toEqual([]);
  expect(result.lines.map((line) => line.text)).toEqual([
    "dispatch by dispatch, run 100#1 → session cse_abc",
    "session cse_abc: 420 events until 2026-12-07T10:19:00Z, its prompt names #701",
    "owner gate on PR #750 (opened) at 1234567, tier low",
    "review of PR #750 at 1234567, run 200: 90 events",
    "merge of PR #750 at 1234567",
  ]);
});

test("a dispatched session that sent nothing of its own is a silent session, its fire's record aside", () => {
  expect(chronology(701, [DISPATCH, GATE, MERGE], [FIRED, ROUND]).gaps).toEqual([
    "silent session cse_abc: no event of its own",
  ]);
});

test("a session whose prompt does not name the issue, as where prompts are not exported, is no gap", () => {
  const result = chronology(701, [DISPATCH, GATE, MERGE], [{ ...SESSION, mentions: 0 }, ROUND]);

  expect(result.gaps).toEqual([]);
  expect(result.lines.map((line) => line.text)).toContain(
    "session cse_abc: 420 events until 2026-12-07T10:19:00Z",
  );
});

test("a fire that answered no session is a gap", () => {
  expect(chronology(701, [{ ...DISPATCH, session: "" }, GATE, MERGE], [ROUND]).gaps).toEqual([
    "dispatch run 100 recorded no session",
  ]);
});

test("an issue no workflow dispatched, with no pull request, has both gaps", () => {
  expect(chronology(701, [], []).gaps).toEqual([
    "no dispatch recorded",
    "no pull request recorded",
  ]);
});

test("a pull request with no review round and no merge names both", () => {
  expect(chronology(701, [DISPATCH, GATE], [SESSION]).gaps).toEqual([
    "PR #750: no review round, no merge",
  ]);
});

test("one merged pull request through gate and review completes the issue beside an abandoned one", () => {
  const abandoned = step({ ...GATE, pr: "749", time: "2026-12-07T10:10:00Z" });

  expect(chronology(701, [DISPATCH, abandoned, GATE, MERGE], [SESSION, ROUND]).gaps).toEqual([]);
});

test("a merge before any review round is a gap", () => {
  const early = { ...ROUND, first: "2026-12-07T10:50:00Z" };

  expect(chronology(701, [DISPATCH, GATE, MERGE], [SESSION, early]).gaps).toEqual([
    "PR #750: merged before its gate or its review",
  ]);
});

test("a pull request gated before its issue was dispatched is a gap", () => {
  const late = { ...DISPATCH, time: "2026-12-07T10:30:00Z" };

  expect(chronology(701, [late, GATE, MERGE], [SESSION, ROUND]).gaps).toEqual([
    "PR #750 was gated before the issue was dispatched",
  ]);
});

test("the skeleton query matches the issue alone among the issues a step answers", () => {
  expect(skeletonQuery(70)).toContain(`matches regex "(^|_)70(_|$)"`);
});

test("the detail query reads the sessions and the review rounds of the pull requests", () => {
  const apl = detailQuery(701, ["cse_abc"], ["750"]);

  expect(apl).toContain(
    `where (session in ("cse_abc") and job == "") or (job == "review" and pr in ("750"))`,
  );
  expect(apl).toContain(`contains "#701"`);
});

test("a tabular answer turns into rows by field name", () => {
  expect(
    rows({
      tables: [
        {
          fields: [{ name: "job" }, { name: "n" }],
          columns: [
            ["dispatch", "gate"],
            [1, 2],
          ],
        },
      ],
    }),
  ).toEqual([
    { job: "dispatch", n: "1" },
    { job: "gate", n: "2" },
  ]);
  expect(rows({})).toEqual([]);
});

test("trace asks for the detail of the sessions and pull requests the skeleton names, and of nothing else", async () => {
  const asked: string[] = [];

  const result = await trace((apl) => {
    asked.push(apl);

    return Promise.resolve({ tables: [{ fields: [], columns: [] }] });
  }, 701);

  expect(asked).toHaveLength(1);
  expect(result.gaps).toEqual(["no dispatch recorded", "no pull request recorded"]);
});

test("the arguments are issue numbers and an optional window in days", () => {
  expect(parseArgs(["701", "702", "--days", "7"])).toEqual({ issues: [701, 702], days: 7 });
  expect(parseArgs(["701", "701"])).toEqual({ issues: [701], days: 30 });
  expect(parseArgs([])).toBeNull();
  expect(parseArgs(["#701"])).toBeNull();
  expect(parseArgs(["701", "--days"])).toBeNull();
});
