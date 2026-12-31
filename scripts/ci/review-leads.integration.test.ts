import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly "continue-on-error"?: boolean;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Readonly<Record<string, string>>;
}

interface Job {
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly outputs?: Readonly<Record<string, string>>;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}

async function jobOf(name: string): Promise<Job> {
  const text = await Bun.file(join(import.meta.dir, "../../.github/workflows/review.yml")).text();
  const workflow: Workflow = parse(text);

  return workflow.jobs[name] ?? {};
}

async function stepOf(job: string, id: string): Promise<Step> {
  return (await jobOf(job)).steps?.find((step) => step.id === id) ?? {};
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-leads-"));
  // A gh that answers `gh api <path>` through the call's own `--jq` filter from the file the test wrote for the path,
  // its slashes turned into dashes.
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      "filter=.",
      'while [ $# -gt 0 ]; do case "$1" in --jq) filter=$2; shift ;; repos/*) path=${1#repos/o/r/} ;; esac; shift; done',
      'exec jq -r "$filter" "$DIR/${path//\\//-}.json"',
      "",
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly output: string;
}

/** The step's script, run in the scratch directory as GitHub runs it. */
async function run(job: string, id: string, env: Readonly<Record<string, string>>): Promise<Run> {
  const output = join(dir, "output");
  writeFileSync(output, "");

  const done = Bun.spawnSync(["bash", "-c", (await stepOf(job, id)).run ?? "exit 9"], {
    cwd: dir,
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      DIR: dir,
      GITHUB_OUTPUT: output,
      ...env,
    },
  });

  return { code: done.exitCode, out: done.stdout.toString(), output: readFileSync(output, "utf8") };
}

interface Compared {
  readonly merge_base_commit?: { readonly sha: string };
  readonly status?: string;
}

interface Review {
  readonly user: { readonly login: string };
  readonly commit_id: string;
  readonly body: string;
}

/** One event of the file the action leaves of its session. */
interface SessionEvent {
  readonly type: string;
  readonly subtype: string;
  readonly is_error?: boolean;
  readonly result?: string;
}

/** Writes what the fake gh answers for `path`, or the session's file. */
function write(path: string, content: Compared | readonly Review[] | readonly SessionEvent[]) {
  writeFileSync(join(dir, `${path.replaceAll("/", "-")}.json`), JSON.stringify(content));
}

const forkedAt = (sha: string): Compared => ({ merge_base_commit: { sha } });

/** The recap of a round on `commit`, which a clean round leaves too; or a review someone else wrote there. */
const recap = (
  commit: string,
  login = "github-actions[bot]",
  body = "<!-- factory:round 41 --> Tour 1: no blocking finding. Ready to merge.",
): Review => ({ user: { login }, commit_id: commit, body });

/** The file of a session that ended with `result`. */
const answer = (result: Omit<SessionEvent, "type">): readonly SessionEvent[] => [
  { type: "system", subtype: "init" },
  { type: "result", ...result },
];

describe("the change the native review reads", () => {
  const PULL = { REPO: "o/r", PR: "7", BASE: "dev", HEAD: "head" };

  const REVIEWS = "pulls/7/reviews?per_page=100";

  test("is the whole pull request, from where it left dev, when no round ended on it yet", async () => {
    write("compare/dev...head", forkedAt("fork"));
    write(REVIEWS, [recap("one", "bengous"), recap("one", "github-actions[bot]", "Labels read.")]);

    const { code, output } = await run("turn", "range", PULL);

    expect({ code, output }).toEqual({ code: 0, output: "from=fork\n" });
  });

  test("starts at the commit of the last round, a clean one too, whoever wrote a review since", async () => {
    write("compare/dev...head", forkedAt("fork"));
    write("compare/dev...two", forkedAt("fork"));
    write("compare/two...head", { status: "ahead" });
    write(REVIEWS, [recap("one"), recap("two"), recap("head", "bengous", "Fixed.")]);

    expect((await run("turn", "range", PULL)).output).toBe("from=two\n");
  });

  test("is the whole pull request once dev came into the branch since that round", async () => {
    write("compare/dev...head", forkedAt("newer-dev"));
    write("compare/dev...one", forkedAt("fork"));
    write("compare/one...head", { status: "ahead" });
    write(REVIEWS, [recap("one")]);

    expect((await run("turn", "range", PULL)).output).toBe("from=newer-dev\n");
  });

  test("is the whole pull request when the commit of that round left the branch", async () => {
    write("compare/dev...head", forkedAt("fork"));
    write("compare/dev...one", forkedAt("fork"));
    write("compare/one...head", { status: "diverged" });
    write(REVIEWS, [recap("one")]);

    expect((await run("turn", "range", PULL)).output).toBe("from=fork\n");
  });

  test("is none on the commit the last round read: nothing looks at it again", async () => {
    write("compare/dev...head", forkedAt("fork"));
    write(REVIEWS, [recap("one"), recap("head")]);

    const { code, output } = await run("turn", "range", PULL);

    expect({ code, output }).toEqual({ code: 0, output: "" });
    expect((await jobOf("look")).if).toContain(" && needs.turn.outputs.from != '' && ");
  });
});

/** What the round gets of a session that left `content`, its answer passed from one job to the other. */
async function handed(content: readonly SessionEvent[] | undefined): Promise<Run> {
  if (content !== undefined) write("look", content);

  const { code, output } = await run("look", "leads", {
    LOOK: content === undefined ? "" : join(dir, "look.json"),
  });

  expect(code).toBe(0);

  return await run("read", "leads", {
    LEADS: /^leads=(?<leads>.*)$/mu.exec(output)?.groups?.["leads"] ?? "",
  });
}

describe("what the native review found", () => {
  test("reaches the round word for word, as a file its command names", async () => {
    const found = '[{"file": "a.ts", "summary": "it says `no` and \\"yes\\""}]\nleads=$(id) \'é\'';

    const { code, output } = await handed(
      answer({ subtype: "success", is_error: false, result: found }),
    );

    expect({ code, output }).toEqual({ code: 0, output: "argument=--candidates candidates.md \n" });
    expect(readFileSync(join(dir, "candidates.md"), "utf8")).toBe(`${found}\n`);
  });

  test.each([
    ["it failed", answer({ subtype: "error_during_execution", is_error: true })],
    // How a session whose model did not answer ends.
    ["it ended on an error", answer({ subtype: "success", is_error: true, result: "API Error" })],
    ["it answered with nothing", answer({ subtype: "success", is_error: false, result: "" })],
    ["it left no file", undefined],
  ])("is left out of the round when %s, with a warning", async (_, content) => {
    const { code, out, output } = await handed(content);

    expect({ code, output }).toEqual({ code: 0, output: "" });
    expect(out).toStartWith("::warning::");
  });

  test("never holds the round, which starts whatever became of the job that looks", async () => {
    const round = await jobOf("read");

    expect(round.needs).toEqual(["turn", "look"]);
    expect(round.if).toStartWith("${{ !cancelled() && needs.turn.result == 'success' && ");
    expect((await stepOf("read", "leads"))["continue-on-error"]).toBe(true);
    expect((await stepOf("turn", "range"))["continue-on-error"]).toBe(true);
  });

  // Its session reads the author's text with tools that can write: nothing it leaves on its machine reaches the judge.
  test("is all that reaches the round: one text, from a job of its own", async () => {
    const sessions = await Promise.all(
      ["look", "read"].map(async (job) =>
        (await jobOf(job)).steps
          ?.filter((step) => step.uses?.startsWith("anthropics/claude-code-action"))
          .map((step) => step.id),
      ),
    );

    expect(sessions).toEqual([["look"], ["review"]]);
    expect(await jobOf("look")).toMatchObject({
      permissions: { contents: "read", "pull-requests": "read" },
      outputs: { leads: "${{ steps.leads.outputs.leads }}" },
    });
  });

  test("is an argument the review command names", async () => {
    const { with: inputs } = await stepOf("read", "review");

    const command = await Bun.file(
      join(import.meta.dir, "../../.claude/commands/pr-review.md"),
    ).text();

    expect(inputs?.["prompt"]).toBe(
      "/pr-review --comment ${{ steps.leads.outputs.argument }}${{ needs.turn.outputs.target }}",
    );
    expect(command).toContain("With `--candidates <file>`");
  });
});
