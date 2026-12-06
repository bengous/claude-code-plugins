import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import {
  close,
  type Env,
  type Fetch,
  open,
  parseArgs,
  signedName,
} from "../templates/repo/.github/factory/signed-check.ts";
import { render } from "./render.ts";
import { readTemplates, REPO_PREFIX } from "./templates.ts";

const REPO = "o/r";

const HEAD = "a".repeat(40);

const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

const ENV: Env = {
  api: "https://api.test",
  appId: "42",
  appPrivateKey: PEM,
  nowSeconds: 1_000_000,
};

interface Call {
  readonly method: string;
  readonly url: string;
  readonly auth: string;
  readonly body: unknown;
}

type Routes = Readonly<Record<string, () => Response>>;

interface FakeGithub {
  readonly fetch: Fetch;
  readonly calls: Call[];
}

/** A GitHub that records each call and answers from `routes`, 404 where none answers. */
function github(routes: Routes): FakeGithub {
  const calls: Call[] = [];

  const fetch: Fetch = (url, init) => {
    const method = init.method ?? "GET";

    calls.push({
      method,
      url,
      auth: new Headers(init.headers).get("authorization") ?? "",
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });

    const answer = routes[`${method} ${url}`];

    return Promise.resolve(
      answer === undefined ? new Response("not found", { status: 404 }) : answer(),
    );
  };

  return { fetch, calls };
}

const ROUTES = {
  "GET https://api.test/repos/o/r/installation": () => Response.json({ id: 99 }),
  "POST https://api.test/app/installations/99/access_tokens": () =>
    Response.json({ token: "app-token" }, { status: 201 }),
  "DELETE https://api.test/installation/token": () => new Response(null, { status: 204 }),
  "POST https://api.test/repos/o/r/check-runs": () => Response.json({ id: 555 }, { status: 201 }),
  "PATCH https://api.test/repos/o/r/check-runs/555": () => Response.json({ id: 555 }),
} satisfies Routes;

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
  ])("refuses %p", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

describe("open", () => {
  test("writes the signed check run in progress on the head as the App, returns its id and revokes the token", async () => {
    const { fetch, calls } = github(ROUTES);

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

  test("without the App's secrets it fails, names them and where they live, and calls nothing", async () => {
    const { fetch, calls } = github(ROUTES);

    await expect(
      open(fetch, { ...ENV, appPrivateKey: "" }, REPO, "owner-gate", HEAD, undefined),
    ).rejects.toThrow("AGENTS_APP_ID and AGENTS_APP_KEY are not set in the environment factory");
    expect(calls).toHaveLength(0);
  });

  test("an App without the checks permission fails with GitHub's answer", async () => {
    const { fetch } = github({
      ...ROUTES,
      "POST https://api.test/repos/o/r/check-runs": () =>
        new Response("Resource not accessible by integration", { status: 403 }),
    });

    await expect(open(fetch, ENV, REPO, "owner-gate", HEAD, undefined)).rejects.toThrow("HTTP 403");
  });
});

test("close gives the signed check run the job's status, as the App", async () => {
  const { fetch, calls } = github(ROUTES);

  await close(fetch, ENV, REPO, 555, "failure");

  const update = calls.find((call) => call.method === "PATCH");

  expect(update?.auth).toBe("Bearer app-token");
  expect(update?.body).toMatchObject({ status: "completed", conclusion: "failure" });
});

test("signedName is the check the ruleset requires from the App", () => {
  expect(signedName("owner-gate")).toBe("owner-gate (signed)");
});

interface Step {
  readonly uses?: string;
  readonly if?: string;
  readonly run?: string;
}

interface Job {
  readonly environment?: unknown;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on: object;
  readonly jobs: Readonly<Record<string, Job>>;
}

function workflowOf(text: string): Workflow {
  // SAFETY: the templates' workflows are GitHub workflows, each with `on` and `jobs`; a test reads them alone.
  return Bun.YAML.parse(text) as Workflow;
}

/** The templates' workflows, rendered as an install writes them. */
function workflows(): ReadonlyMap<string, Workflow> {
  const result = render(readTemplates(), {
    OWNER: "octo",
    REPO: "octo/widgets",
    ROUTINE_ID: "trig_01AbC",
    BRANCH: "main",
    CI: "CI",
  });

  if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

  const prefix = `${REPO_PREFIX}.github/workflows/`;

  return new Map(
    result.files
      .filter(({ path }) => path.startsWith(prefix))
      .map(({ path, content }) => [path.slice(prefix.length), workflowOf(content)]),
  );
}

const ENVIRONMENT = { name: "factory", deployment: false };

test("the template's owner-gate opens its signed check first and closes it with the job's status", () => {
  const job = workflows().get("owner-gate.yml")?.jobs["owner-gate"];
  const steps = job?.steps ?? [];
  const opened = steps.findIndex((step) => step.run?.includes("signed-check.ts open") === true);
  const closed = steps.findIndex((step) => step.run?.includes("signed-check.ts close") === true);

  expect(job?.environment).toEqual(ENVIRONMENT);
  expect(opened).toBeGreaterThan(0);
  expect(steps[opened]?.run).toContain("--check owner-gate ");
  // Nothing before the open can fail the job: the verdict signed must be the verdict of the whole job.
  expect(steps.slice(0, opened).every((step) => step.run === undefined)).toBe(true);
  expect(closed).toBe(steps.length - 1);
  expect(steps[closed]?.if).toContain("always()");
  expect(steps[closed]?.run).toContain('--conclusion "$STATUS"');
});

test("every template job that reads the App's key runs in the environment only the default branch reaches", () => {
  const readers: string[] = [];

  for (const [file, workflow] of workflows()) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (!JSON.stringify(job).includes("secrets.AGENTS_APP_KEY")) continue;

      readers.push(`${file}:${name}`);

      expect(workflow.on).not.toHaveProperty("pull_request");
      expect(job.environment).toEqual(ENVIRONMENT);
    }
  }

  expect(readers).toEqual(["owner-gate.yml:owner-gate", "review-relaunch.yml:relaunch"]);
});
