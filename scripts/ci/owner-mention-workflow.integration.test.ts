import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Job {
  readonly permissions?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly steps?: readonly { readonly run?: string }[];
}

interface Workflow {
  readonly on: {
    readonly workflow_run?: {
      readonly workflows?: readonly string[];
      readonly types?: readonly string[];
    };
  };
  readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: boolean };
  readonly jobs: Readonly<Record<string, Job>>;
}

async function workflowOf(file: string): Promise<{ name?: string } & Workflow> {
  return parse(await Bun.file(join(import.meta.dir, "../../.github/workflows", file)).text());
}

let bin = "";

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "owner-mention-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

const HEAD = "abc123";

interface Pr {
  /** The labels of the pull request, as the list of open pull requests gives them. */
  readonly labels?: readonly string[];
  /** `status/conclusion` of the latest run of each check on the head, `none` for a check that has none. */
  readonly test?: string;
  readonly review?: string;
  readonly gate?: string;
  /** How many comments of github-actions[bot] already carry the marker of the head. */
  readonly posted?: number;
}

const WAITING: Pr = {
  labels: ["tier:human"],
  test: "completed/success",
  review: "completed/success",
  gate: "completed/failure",
  posted: 0,
};

/**
 * Runs the job's step on pull request #7, ready, against a `gh` that answers each call as GitHub would once its
 * `--jq` ran, and records the calls. A draft pull request is one the list leaves out, as its `--jq` filters it.
 */
async function runStep(pr: Pr | null): Promise<{ code: number; calls: string[]; out: string }> {
  const job = (await workflowOf("owner-mention.yml")).jobs["mention"];
  const script = job?.steps?.[0]?.run ?? "";
  const calls = join(bin, "calls");
  const p = { ...WAITING, ...pr };
  const list = pr === null ? "" : `7 ${HEAD} ${(p.labels ?? []).join(",")}`;
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
printf "%s\\n" "$(tr "\\n" " " <<<"$*")" >> "${calls}"
case "$*" in
  *"/pulls?state=open"*) printf '%s\\n' "${list}" ;;
  *"check_name=test&"*) echo "${p.test}" ;;
  *"check_name=review&"*) echo "${p.review}" ;;
  *"check_name=owner-gate&"*) echo "${p.gate}" ;;
  *"/issues/7/comments?"*) for _ in $(seq 1 ${p.posted ?? 0}); do echo 1; done ;;
  *"-X POST"*) ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(bin, "gh"), 0o755);

  const step = Bun.spawn(["bash", "-c", script], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"]}`,
      REPO: "o/r",
      BRANCH: job?.env?.["BRANCH"] ?? "",
      OWNER: job?.env?.["OWNER"] ?? "",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [out, err] = await Promise.all([
    new Response(step.stdout).text(),
    new Response(step.stderr).text(),
  ]);

  const code = await step.exited;
  const recorded = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];

  return { code, calls: recorded, out: `${out}${err}` };
}

const posts = (calls: readonly string[]): string[] => calls.filter((c) => c.includes("-X POST"));

test("it runs when CI, the review or the owner gate ends, one run at a time, with the right to comment", async () => {
  const workflow = await workflowOf("owner-mention.yml");

  const names = await Promise.all(
    ["ci.yml", "review.yml", "owner-gate.yml"].map(async (file) => (await workflowOf(file)).name),
  );

  expect(workflow.on.workflow_run?.workflows).toEqual(names.filter((n) => n !== undefined));
  expect(workflow.on.workflow_run?.types).toEqual(["completed"]);
  expect(workflow.concurrency).toEqual({ group: "owner-mention", "cancel-in-progress": false });
  expect(workflow.jobs["mention"]?.permissions).toMatchObject({
    "pull-requests": "write",
    issues: "write",
    checks: "read",
  });
});

test("a tier:human pull request with test and review green and no human-approved gets one mention of the owner", async () => {
  const { code, calls } = await runStep(WAITING);

  expect(code).toBe(0);
  expect(calls[0]).toContain("repos/o/r/pulls?state=open&base=dev&per_page=100");
  expect(calls[0]).toContain("select(.draft == false)");
  expect(posts(calls)).toHaveLength(1);
  expect(posts(calls)[0]).toStartWith("api -X POST repos/o/r/issues/7/comments --silent -f body=");
  expect(posts(calls)[0]).toContain("@bengous");
  expect(posts(calls)[0]).toContain("waits on your `human-approved` label alone");
  expect(posts(calls)[0]).toContain(`<!-- factory:owner-waits ${HEAD} -->`);
});

test("the checks are read on the head commit, from GitHub Actions' latest run of each", async () => {
  const { calls } = await runStep(WAITING);
  const reads = calls.filter((c) => c.includes("/check-runs?"));

  expect(reads.map((c) => /check_name=([^&]+)/u.exec(c)?.[1])).toEqual([
    "test",
    "review",
    "owner-gate",
  ]);

  for (const read of reads) {
    expect(read).toContain(`repos/o/r/commits/${HEAD}/check-runs?`);
    expect(read).toContain("filter=latest");
    expect(read).toContain('.app.slug == "github-actions"');
  }
});

test("a check that runs again on the same commit posts no second mention", async () => {
  const { code, calls, out } = await runStep({ ...WAITING, posted: 1 });

  expect(code).toBe(0);
  expect(posts(calls)).toEqual([]);
  expect(out).toContain(`already mentioned on ${HEAD}`);
  expect(calls.find((c) => c.includes("/issues/7/comments?"))).toContain(
    `<!-- factory:owner-waits ${HEAD} -->`,
  );
});

test.each<[string, Pr]>([
  ["a tier:low pull request", { labels: ["tier:low"] }],
  ["one already labelled human-approved", { labels: ["tier:human", "human-approved"] }],
  ["one the factory stopped", { labels: ["tier:human", "needs-human"] }],
  ["one with a red test", { test: "completed/failure" }],
  ["one with a red review", { review: "completed/failure" }],
  ["one whose test still runs", { test: "in_progress/" }],
  ["one with no review yet", { review: "none" }],
  ["one whose owner gate has not ended on the head", { gate: "in_progress/" }],
])("%s gets no mention", async (_, pr) => {
  const { code, calls } = await runStep(pr);

  expect(code).toBe(0);
  expect(posts(calls)).toEqual([]);
});

test("no ready pull request against dev, no call past the list", async () => {
  const { code, calls } = await runStep(null);

  expect(code).toBe(0);
  expect(calls).toHaveLength(1);
});
