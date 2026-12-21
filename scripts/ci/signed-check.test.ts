import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import { APP_ROUTES, ENV, github, type Routes } from "./fake-github.ts";
import { close, open, parseArgs, signedName } from "./signed-check.ts";

const REPO = "o/r";

const HEAD = "a".repeat(40);

describe("parseArgs", () => {
  test("reads an open and a close", () => {
    expect(parseArgs(["open", "--repo", REPO, "--check", "owner-gate", "--head", HEAD])).toEqual({
      kind: "open",
      repo: REPO,
      gate: "owner-gate",
      head: HEAD,
    });
    expect(parseArgs(["close", "--repo", REPO, "--id", "12", "--conclusion", "failure"])).toEqual({
      kind: "close",
      repo: REPO,
      id: 12,
      conclusion: "failure",
    });
  });

  test.each([
    [[]],
    [["open", "--repo", REPO, "--check", "owner-gate"]],
    [["open", "--repo", "o", "--check", "owner-gate", "--head", HEAD]],
    [["open", "--repo", REPO, "--check", "Owner Gate", "--head", HEAD]],
    [["open", "--repo", REPO, "--check", "owner-gate", "--head", "abc"]],
    [["close", "--repo", REPO, "--id", "0", "--conclusion", "success"]],
    [["close", "--repo", REPO, "--id", "12", "--conclusion", "skipped"]],
    [["close", "--repo", REPO, "--id", "12", "--conclusion", "success", "extra"]],
    [["sign", "--repo", REPO, "--id", "12", "--conclusion", "success"]],
  ])("refuses %p", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

const routes = {
  ...APP_ROUTES,
  "POST https://api.test/repos/o/r/check-runs": () => Response.json({ id: 555 }, { status: 201 }),
  "PATCH https://api.test/repos/o/r/check-runs/555": () => Response.json({ id: 555 }),
} satisfies Routes;

describe("open", () => {
  test("writes the signed check run in progress on the head as the App, and returns its id", async () => {
    const { fetch, calls } = github(routes);

    expect(await open(fetch, ENV, REPO, "owner-gate", HEAD, "https://run/1")).toBe(555);

    const write = calls.find((call) => call.url === "https://api.test/repos/o/r/check-runs");

    expect(write?.auth).toBe("Bearer app-token");
    expect(write?.body).toMatchObject({
      name: "owner-gate (signed)",
      head_sha: HEAD,
      status: "in_progress",
      details_url: "https://run/1",
    });
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  test("without the App's secrets it fails and names them, and writes nothing", async () => {
    const { fetch, calls } = github(routes);

    await expect(
      open(fetch, { ...ENV, appPrivateKey: "" }, REPO, "review", HEAD, undefined),
    ).rejects.toThrow("the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set");
    expect(calls).toHaveLength(0);
  });

  test("an App without the checks permission fails with GitHub's answer", async () => {
    const { fetch } = github({
      ...APP_ROUTES,
      "POST https://api.test/repos/o/r/check-runs": () =>
        new Response("Resource not accessible by integration", { status: 403 }),
    });

    await expect(open(fetch, ENV, REPO, "review", HEAD, undefined)).rejects.toThrow("HTTP 403");
  });
});

test("close gives the signed check run the job's status, as the App", async () => {
  const { fetch, calls } = github(routes);

  await close(fetch, ENV, REPO, 555, "failure");

  const update = calls.find((call) => call.method === "PATCH");

  expect(update?.auth).toBe("Bearer app-token");
  expect(update?.body).toMatchObject({ status: "completed", conclusion: "failure" });
});

test("signedName is the gate's name the ruleset of dev requires from the App", () => {
  expect(signedName("review")).toBe("review (signed)");
});

interface Step {
  readonly name?: string;
  readonly if?: string;
  readonly run?: string;
  readonly "continue-on-error"?: boolean;
}

interface Job {
  readonly environment?: { readonly name?: string; readonly deployment?: boolean } | string;
  readonly env?: Readonly<Record<string, string>>;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on: Readonly<Record<string, { readonly types?: readonly string[] } | null>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

async function workflowOf(file: string): Promise<Workflow> {
  // SAFETY: each workflow parses as a mapping of the fields `Workflow` names; a test that reads a missing one fails on its value.
  return parse(await Bun.file(join(WORKFLOWS, file)).text()) as Workflow;
}

/** The environment that holds the App's key, which only a run on dev can read. */
const ENVIRONMENT = { name: "factory", deployment: false };

test("the owner-gate job opens its signed check first and closes it with the job's status", async () => {
  const gate = "owner-gate";
  const job = (await workflowOf("owner-gate.yml")).jobs[gate];
  const steps = job?.steps ?? [];
  const opened = steps.findIndex((step) => step.run?.includes("signed-check.ts open") === true);
  const closed = steps.findIndex((step) => step.run?.includes("signed-check.ts close") === true);

  expect(job?.environment).toEqual(ENVIRONMENT);
  expect(steps[opened]?.run).toContain(`--check ${gate} `);
  // Nothing before the open can fail the job: a verdict signed must be the verdict of the whole job.
  expect(steps.slice(0, opened).every((step) => step.run === undefined)).toBe(true);
  expect(closed).toBe(steps.length - 1);
  expect(steps[closed]?.if).toContain("always()");
  expect(steps[closed]?.run).toContain("--conclusion");
});

test("every job that reads the App's key runs in the environment only dev reaches", async () => {
  const files = [...new Bun.Glob("*.yml").scanSync(WORKFLOWS)];
  const readers: string[] = [];

  for (const file of files) {
    const text = await Bun.file(join(WORKFLOWS, file)).text();
    const workflow: Workflow = parse(text);

    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (!JSON.stringify(job).includes("secrets.AGENTS_APP_KEY")) continue;

      readers.push(`${file}:${name}`);

      expect(workflow.on).not.toHaveProperty("pull_request");
      expect(job.environment).toEqual(ENVIRONMENT);
    }
  }

  expect(readers.toSorted()).toEqual([
    "auto-merge.yml:arm",
    "daily-release.yml:release",
    "dispatch.yml:dispatch",
    "merge-net.yml:merge",
    "owner-gate.yml:owner-gate",
    "review-relaunch.yml:relaunch",
  ]);
});
