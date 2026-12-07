import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "trace.ts");

/** A tabular answer of Axiom: per field its name, per field one column. */
function tabular(table: readonly Readonly<Record<string, string | number>>[]) {
  const names = Object.keys(table[0] ?? {});

  return {
    format: "tabular",
    tables: [
      {
        name: "0",
        fields: names.map((name) => ({ name })),
        columns: names.map((name) => table.map((row) => row[name])),
      },
    ],
  };
}

const EMPTY = {
  pr: "",
  sha: "",
  run: "",
  attempt: "1",
  session: "",
  by: "",
  action: "",
  tier: "",
};

/** Issue 701 went all the way; the session of issue 702 sent nothing. */
const SKELETON = new Map([
  [
    "701",
    [
      {
        ...EMPTY,
        time: "2026-12-07T10:00:00Z",
        job: "dispatch",
        run: "100",
        session: "cse_a",
        by: "dispatch",
      },
      {
        ...EMPTY,
        time: "2026-12-07T10:20:00Z",
        job: "gate",
        pr: "750",
        sha: "1234567",
        action: "opened",
        tier: "low",
      },
      { ...EMPTY, time: "2026-12-07T10:40:00Z", job: "merge", pr: "750", sha: "1234567" },
    ],
  ],
  [
    "702",
    [
      {
        ...EMPTY,
        time: "2026-12-07T11:00:00Z",
        job: "dispatch",
        run: "101",
        session: "cse_b",
        by: "trunk-red",
      },
      {
        ...EMPTY,
        time: "2026-12-07T11:20:00Z",
        job: "gate",
        pr: "751",
        sha: "7654321",
        action: "opened",
        tier: "low",
      },
      { ...EMPTY, time: "2026-12-07T11:40:00Z", job: "merge", pr: "751", sha: "7654321" },
    ],
  ],
]);

const DETAIL = [
  // The fires' own records, which carry the sessions they started and are no event of theirs.
  {
    session: "cse_a",
    job: "dispatch",
    pr: "",
    sha: "",
    run: "100",
    n: 1,
    first: "2026-12-07T10:00:00Z",
    last: "2026-12-07T10:00:00Z",
    mentions: 0,
  },
  {
    session: "cse_b",
    job: "dispatch",
    pr: "",
    sha: "",
    run: "101",
    n: 1,
    first: "2026-12-07T11:00:00Z",
    last: "2026-12-07T11:00:00Z",
    mentions: 0,
  },
  {
    session: "cse_a",
    job: "",
    pr: "",
    sha: "",
    run: "",
    n: 300,
    first: "2026-12-07T10:00:05Z",
    last: "2026-12-07T10:19:00Z",
    mentions: 1,
  },
  {
    session: "",
    job: "review",
    pr: "750",
    sha: "1234567",
    run: "200",
    n: 80,
    first: "2026-12-07T10:22:00Z",
    last: "2026-12-07T10:30:00Z",
    mentions: 0,
  },
  {
    session: "",
    job: "review",
    pr: "751",
    sha: "7654321",
    run: "201",
    n: 80,
    first: "2026-12-07T11:22:00Z",
    last: "2026-12-07T11:30:00Z",
    mentions: 0,
  },
];

let server: ReturnType<typeof Bun.serve>;

let asked: { path: string; auth: string; apl: string }[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      // SAFETY: trace.ts sends `{ apl, startTime, endTime }`, the body Axiom's query endpoint documents.
      const { apl } = (await request.json()) as { apl: string };
      asked.push({
        path: new URL(request.url).pathname + new URL(request.url).search,
        auth: request.headers.get("authorization") ?? "",
        apl,
      });

      if (apl.includes("summarize")) return Response.json(tabular(DETAIL));

      const issue = /\(\^\|_\)(\d+)\(_\|\$\)/u.exec(apl)?.[1] ?? "";

      return Response.json(tabular(SKELETON.get(issue) ?? []));
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

async function run(args: readonly string[], token: string): Promise<{ code: number; out: string }> {
  asked = [];

  const child = Bun.spawn(["bun", SCRIPT, ...args], {
    env: {
      PATH: process.env["PATH"],
      AXIOM_QUERY_TOKEN: token,
      AXIOM_URL: `http://localhost:${server.port}`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { code: await child.exited, out: `${out}${err}` };
}

test("an issue the workflows and its session recorded end to end reads as one chronology, with no id given", async () => {
  const { code, out } = await run(["701"], "xaat-read");

  expect(code).toBe(0);
  expect(out).toBe(
    [
      "#701",
      "  2026-12-07T10:00:00Z  dispatch by dispatch, run 100#1 → session cse_a",
      "  2026-12-07T10:00:05Z  session cse_a: 300 events until 2026-12-07T10:19:00Z, its prompt names #701",
      "  2026-12-07T10:20:00Z  owner gate on PR #750 (opened) at 1234567, tier low",
      "  2026-12-07T10:22:00Z  review of PR #750 at 1234567, run 200: 80 events",
      "  2026-12-07T10:40:00Z  merge of PR #750 at 1234567",
      "1/1 issues complete",
      "",
    ].join("\n"),
  );
  expect(asked.map((ask) => ask.path)).toEqual([
    "/v1/query/_apl?format=tabular",
    "/v1/query/_apl?format=tabular",
  ]);
  expect(asked[0]?.auth).toBe("Bearer xaat-read");
  expect(asked[1]?.apl).toContain(`(session in ("cse_a") and job == "")`);
});

test("a silent session fails the check and is named", async () => {
  const { code, out } = await run(["701", "702"], "xaat-read");

  expect(code).toBe(1);
  expect(out).toContain("  GAP  silent session cse_b: no event of its own");
  expect(out).toContain("1/2 issues complete");
});

test("without a query token it stops in one line", async () => {
  const { code, out } = await run(["701"], "");

  expect(code).toBe(2);
  expect(out).toBe(
    "trace: AXIOM_QUERY_TOKEN is not set: an Axiom API token that can query claude-logs\n",
  );
  expect(asked).toEqual([]);
});
