import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Workflow {
  readonly on: {
    readonly push?: { readonly branches?: readonly string[] };
    readonly pull_request_target?: {
      readonly branches?: readonly string[];
      readonly types?: readonly string[];
    };
  };
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly env?: Readonly<Record<string, string>>;
        readonly steps?: readonly { readonly run?: string }[];
      }
    >
  >;
}

/** The conflict workflow of this repository, and the template other repositories get. */
const WORKFLOWS = [
  ".github/workflows/conflict.yml",
  "factory/templates/repo/.github/workflows/conflict.yml",
] as const;

async function conflict(file: string = WORKFLOWS[0]): Promise<Workflow> {
  // A template's placeholders, such as `{{BRANCH}}`, are no YAML: each reads as `__BRANCH__` here.
  const text = await Bun.file(join(import.meta.dir, "../..", file)).text();

  // SAFETY: each workflow parses as a mapping of the fields `Workflow` names; a test that reads a missing one fails on its value.
  return parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__")) as Workflow;
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conflict-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });

  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  }

  return run.stdout.toString().trim();
}

function commit(cwd: string, file: string, text: string, message: string): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message);

  return git(cwd, "rev-parse", "HEAD");
}

interface Fixture {
  /** The clone, on `dev`. */
  readonly work: string;
  /** The head of pull request #7. */
  readonly head: string;
}

/** What the fake `gh` answers on an endpoint: the open pull requests, the commits of #7 or the
 * statuses of a commit. */
/** An event of #7, as the issue events endpoint gives it. */
interface IssueEvent {
  readonly event: string;
  readonly actor: { readonly login: string };
  readonly created_at: string;
  readonly label?: { readonly name: string };
}

/** A comment on #7, as the issue comments endpoint gives it. */
interface IssueComment {
  readonly user: { readonly login: string };
  readonly performed_via_github_app: { readonly slug: string } | null;
  readonly created_at: string;
}

type Answer =
  | readonly { readonly number: number }[]
  | readonly Commit[]
  | readonly Status[]
  | readonly IssueEvent[]
  | readonly IssueComment[]
  | { readonly draft: boolean }
  | { readonly workflow_runs: readonly { readonly id: number; readonly status: string }[] };

interface Status {
  readonly context: string;
  readonly state: string;
  readonly description: string;
}

/** The event the step runs on, and the commits #7 had before its head. */
interface Event {
  /** The pull request of the event, empty on a push to dev. */
  readonly pr: string;
  /** The head a push to #7 replaced. */
  readonly before?: string;
  /** Each earlier commit of #7, by its sha, with the description of the failed conflict status it
   * carries. */
  readonly earlier?: Readonly<Record<string, string>>;
  /** Whether #7 is a draft: true unless said, the worker's turn. */
  readonly draft?: boolean;
  /** The events of #7, as the issue events endpoint gives them. */
  readonly events?: readonly IssueEvent[];
  /** The comments on #7, as the issue comments endpoint gives them. */
  readonly comments?: readonly IssueComment[];
}

const CONFLICTS = "Conflicts with dev: merge dev into this branch and resolve.";

const STILL = "Still conflicts with dev: merge dev into this branch and resolve.";

interface Commit {
  readonly sha: string;
  readonly commit: { readonly message: string };
}

/**
 * An origin whose `dev` moved past the base of pull request #7, a clone checked out on `dev` as the
 * workflow's checkout leaves it, and the head of #7. `clash` makes `dev` change the line #7 changes.
 */
function repo(clash: boolean): Fixture {
  const origin = join(dir, "origin");
  git(dir, "init", "-q", "-b", "dev", origin);
  commit(origin, "a.txt", "base\n", "base");
  git(origin, "checkout", "-q", "-b", "feature");

  const head = commit(
    origin,
    "a.txt",
    "feature\n",
    "feat: change a\n\nClaude-Session: https://claude.ai/code/session_x",
  );

  git(origin, "checkout", "-q", "dev");
  commit(origin, clash ? "a.txt" : "b.txt", "dev\n", "dev moves");
  git(origin, "update-ref", "refs/pull/7/head", head);

  const work = join(dir, "work");
  git(dir, "clone", "-q", "--branch", "dev", origin, work);

  return { work, head };
}

/** Runs the job's step in `work` on `event` with a `gh` that records its calls and answers each
 * endpoint through the step's own `--jq` filter. */
async function runStep(
  work: string,
  head: string,
  event: Event,
  file: string = WORKFLOWS[0],
): Promise<{ code: number; calls: string[]; out: string }> {
  const script = (await conflict(file)).jobs["conflict"]?.steps?.[1]?.run ?? "";
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const calls = join(bin, "calls");

  const data = (name: string, value: Answer): string => {
    const path = join(bin, `${name}.json`);
    writeFileSync(path, JSON.stringify(value));

    return path;
  };

  const pulls = data("pulls", [{ number: 7 }]);

  const earlier = Object.entries(event.earlier ?? {});
  const message = "feat: change a\n\nClaude-Session: https://claude.ai/x";

  const commits = data(
    "commits",
    [...earlier.map(([sha]) => sha), head].map((sha) => ({ sha, commit: { message } })),
  );

  const statuses = earlier
    .map(
      ([sha, description]) =>
        `  *"/commits/${sha}/statuses"*) file=${data(sha, [{ context: "conflict", state: "failure", description }])} ;;`,
    )
    .join("\n");

  const pull = data("pull", { draft: event.draft ?? true });

  const runs = data("runs", {
    workflow_runs: [
      { id: 41, status: "in_progress" },
      { id: 42, status: "completed" },
    ],
  });

  const empty = data("empty", []);
  const events = data("events", event.events ?? []);
  const comments = data("comments", event.comments ?? []);

  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
line="gh $*"
printf '%s' "$line" | tr '\\n' ' ' >> "${calls}"
echo >> "${calls}"
filter=.
while [ $# -gt 0 ]; do [ "$1" = --jq ] && filter=$2; shift; done
case "$line" in
  *"-X POST"*) exit 0 ;;
  *"/pulls/7/commits"*) file=${commits} ;;
  *"/pulls?state=open"*) file=${pulls} ;;
  *"/pulls/7 "*) file=${pull} ;;
  *"/workflows/review.yml/runs"*) file=${runs} ;;
  *"/issues/7/events"*) file=${events} ;;
  *"/issues/7/comments"*) file=${comments} ;;
${statuses}
  *) file=${empty} ;;
esac
jq -r "$filter" "$file"
`,
  );
  chmodSync(join(bin, "gh"), 0o755);

  const step = Bun.spawn(["bash", "-c", script], {
    cwd: work,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"]}`,
      REPO: "o/r",
      BRANCH: "dev",
      OWNER: "owner",
      PR: event.pr,
      BEFORE: event.before ?? "",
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

test("it runs on a push to dev and on a pull request against dev that opens or moves", async () => {
  const workflow = await conflict();

  expect(workflow.on.push?.branches).toEqual(["dev"]);
  expect(workflow.on.pull_request_target?.branches).toEqual(["dev"]);
  expect(workflow.on.pull_request_target?.types).toEqual(["opened", "synchronize", "reopened"]);
  expect(workflow.jobs["conflict"]?.env?.["PR"]).toBe("${{ github.event.pull_request.number }}");
});

test("a pull request that conflicts when it opens gets a failed conflict status on its head", async () => {
  const { work, head } = repo(true);
  const { code, calls } = await runStep(work, head, { pr: "7" });

  expect(code).toBe(0);
  expect(calls.filter((call) => call.includes("/pulls?state=open"))).toEqual([]);
  expect(calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${head} -f state=failure -f context=conflict -f description=${CONFLICTS} --silent`,
  );
});

test("a push that leaves the pull request merging cleanly turns conflict green on its head", async () => {
  const { work, head } = repo(false);
  const { code, calls } = await runStep(work, head, { pr: "7" });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${head} -f state=success -f context=conflict -f description=Merges cleanly with dev. --silent`,
  );
  expect(calls.filter((call) => call.includes("state=failure"))).toEqual([]);
});

test("a push to dev checks every open pull request and marks only the one that conflicts", async () => {
  const clean = repo(false);
  const cleanRun = await runStep(clean.work, clean.head, { pr: "" });

  expect(cleanRun.code).toBe(0);
  // oxlint-disable-next-line typescript/no-unsafe-argument -- bun:test types its asymmetric matchers as `any`
  expect(cleanRun.calls).toContainEqual(expect.stringContaining("/pulls?state=open"));
  expect(cleanRun.calls.filter((call) => call.includes("-X POST"))).toEqual([]);

  rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(join(tmpdir(), "conflict-"));
  const clash = repo(true);
  const clashRun = await runStep(clash.work, clash.head, { pr: "" });

  expect(clashRun.code).toBe(0);
  expect(clashRun.calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${clash.head} -f state=failure -f context=conflict -f description=${CONFLICTS} --silent`,
  );
});

test("a push while the pull request still conflicts is no new conflict: it gets the status, and no needs-human", async () => {
  const { work, head } = repo(true);

  const { code, calls } = await runStep(work, head, {
    pr: "7",
    before: "b1",
    earlier: { a1: CONFLICTS, b1: STILL },
  });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${head} -f state=failure -f context=conflict -f description=${STILL} --silent`,
  );
  expect(calls.filter((call) => call.includes("labels[]=needs-human"))).toEqual([]);
});

test("the next conflict with dev after one resolved through pushes counts as the second, not the third", async () => {
  const { work, head } = repo(true);

  const { code, calls } = await runStep(work, head, {
    pr: "",
    earlier: { a1: CONFLICTS, b1: STILL },
  });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${head} -f state=failure -f context=conflict -f description=${CONFLICTS} --silent`,
  );
  expect(calls.filter((call) => call.includes("labels[]=needs-human"))).toEqual([]);
});

test("a third conflict with dev still stops the pull request", async () => {
  const { work, head } = repo(true);

  const { code, calls } = await runStep(work, head, {
    pr: "",
    earlier: { a1: CONFLICTS, c1: CONFLICTS },
  });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    "gh api -X POST repos/o/r/issues/7/labels -f labels[]=needs-human --silent",
  );
  expect(calls.filter((call) => call.includes("/statuses/") && call.includes("-X POST"))).toEqual(
    [],
  );
});

test("a push that conflicts over a head with no failed status is a new conflict, and counts", async () => {
  const { work, head } = repo(true);

  const { code, calls } = await runStep(work, head, {
    pr: "7",
    before: "b0",
    earlier: { a1: CONFLICTS },
  });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    `gh api -X POST repos/o/r/statuses/${head} -f state=failure -f context=conflict -f description=${CONFLICTS} --silent`,
  );
});

test("a ready pull request that conflicts turns back into a draft, and its running review is cancelled", async () => {
  const { work, head } = repo(true);
  const { code, calls } = await runStep(work, head, { pr: "7", draft: false });

  expect(code).toBe(0);
  expect(calls).toContainEqual("gh pr ready 7 --repo o/r --undo");
  expect(calls).toContainEqual("gh api -X POST repos/o/r/actions/runs/41/cancel --silent");
  expect(calls.filter((call) => call.includes("/runs/42/cancel"))).toEqual([]);
});

test("a draft that conflicts stays a draft, and no review is cancelled", async () => {
  const { work, head } = repo(true);
  const { code, calls } = await runStep(work, head, { pr: "7" });

  expect(code).toBe(0);
  expect(calls.filter((call) => call.includes("pr ready") || call.includes("/cancel"))).toEqual([]);
});

/** A force-push of #7. */
function forcePush(at: string): IssueEvent {
  return { event: "head_ref_force_pushed", actor: { login: "owner" }, created_at: at };
}

/** `needs-human` put on or taken off #7. */
function stopLabel(event: "labeled" | "unlabeled", at: string): IssueEvent {
  return { event, actor: { login: "owner" }, created_at: at, label: { name: "needs-human" } };
}

/** #7 was force-pushed at 09:00, then the factory stopped it at 10:00 and the label came off at 11:00. */
const STOPPED = [
  forcePush("2026-01-02T09:00:00Z"),
  stopLabel("labeled", "2026-01-02T10:00:00Z"),
  stopLabel("unlabeled", "2026-01-02T11:00:00Z"),
];

/** A comment of the owner's, posted by hand or through an app. */
function ownerComment(at: string, app: string | null = null): IssueComment {
  return {
    user: { login: "owner" },
    performed_via_github_app: app === null ? null : { slug: app },
    created_at: at,
  };
}

const NEEDS_HUMAN = "gh api -X POST repos/o/r/issues/7/labels -f labels[]=needs-human --silent";

for (const file of WORKFLOWS) {
  test(`${file}: a force-push before the stop still counts when the label came off with no comment of the owner's`, async () => {
    const { work, head } = repo(true);

    const { code, calls } = await runStep(
      work,
      head,
      {
        pr: "",
        events: STOPPED,
        comments: [ownerComment("2026-01-02T10:30:00Z", "claude")],
      },
      file,
    );

    expect(code).toBe(0);
    expect(calls).toContainEqual(NEEDS_HUMAN);
  });

  test(`${file}: the owner's comment since the stop restarts the count of force-pushes`, async () => {
    const { work, head } = repo(true);

    const { code, calls } = await runStep(
      work,
      head,
      { pr: "", events: STOPPED, comments: [ownerComment("2026-01-02T10:30:00Z")] },
      file,
    );

    expect(code).toBe(0);
    expect(calls).not.toContainEqual(NEEDS_HUMAN);
  });
}
