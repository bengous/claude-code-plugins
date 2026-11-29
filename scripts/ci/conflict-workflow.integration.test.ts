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

async function conflict(): Promise<Workflow> {
  return parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows/conflict.yml")).text(),
  );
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
type Answer =
  | readonly { readonly number: number }[]
  | readonly Commit[]
  | readonly Status[]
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
): Promise<{ code: number; calls: string[]; out: string }> {
  const script = (await conflict()).jobs["conflict"]?.steps?.[1]?.run ?? "";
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
