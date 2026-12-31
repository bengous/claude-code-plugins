import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly if?: string;
  readonly "continue-on-error"?: boolean;
  readonly run?: string;
  readonly with?: Readonly<Record<string, string>>;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

/** The steps of the review workflow's job that runs the models. */
async function steps(): Promise<readonly Step[]> {
  const text = await Bun.file(join(import.meta.dir, "../../.github/workflows/review.yml")).text();
  const workflow: Workflow = parse(text);

  return workflow.jobs["read"]?.steps ?? [];
}

const stepOf = async (id: string): Promise<Step> =>
  (await steps()).find((step) => step.id === id) ?? {};

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-leads-"));
  // A gh that answers `gh api <path>` through the call's own `--jq` filter from the file the test wrote for the path,
  // its slashes turned into dashes, and a git that records what it was asked.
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
  writeFileSync(join(dir, "git"), '#!/usr/bin/env bash\necho "$@" > "$DIR/git-ran"\n');
  chmodSync(join(dir, "gh"), 0o755);
  chmodSync(join(dir, "git"), 0o755);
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
async function run(id: string, env: Readonly<Record<string, string>>): Promise<Run> {
  const output = join(dir, "output");
  writeFileSync(output, "");

  const done = Bun.spawnSync(["bash", "-c", (await stepOf(id)).run ?? "exit 9"], {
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

    const { code, output } = await run("range", PULL);

    expect({ code, output }).toEqual({ code: 0, output: "range=fork..head\n" });
    expect(readFileSync(join(dir, "git-ran"), "utf8")).toBe(
      "fetch --quiet --depth=1 origin fork head\n",
    );
  });

  test("starts at the commit of the last round, a clean one too, whoever wrote a review since", async () => {
    write("compare/dev...head", forkedAt("fork"));
    write("compare/dev...two", forkedAt("fork"));
    write("compare/two...head", { status: "ahead" });
    write(REVIEWS, [recap("one"), recap("two"), recap("head", "bengous", "Fixed.")]);

    expect((await run("range", PULL)).output).toBe("range=two..head\n");
  });

  test("is the whole pull request once dev came into the branch since that round", async () => {
    write("compare/dev...head", forkedAt("newer-dev"));
    write("compare/dev...one", forkedAt("fork"));
    write("compare/one...head", { status: "ahead" });
    write(REVIEWS, [recap("one")]);

    expect((await run("range", PULL)).output).toBe("range=newer-dev..head\n");
  });

  test.each(["identical", "diverged"])(
    "is the whole pull request when the commit of that round is %s",
    async (status) => {
      write("compare/dev...head", forkedAt("fork"));
      write("compare/dev...one", forkedAt("fork"));
      write("compare/one...head", { status });
      write(REVIEWS, [recap("one")]);

      expect((await run("range", PULL)).output).toBe("range=fork..head\n");
    },
  );
});

describe("what the native review found", () => {
  test("reaches the round word for word, as a file its command names", async () => {
    const found = '[{"file": "a.ts", "summary": "it says `no` and \\"yes\\""}]';
    write("look", answer({ subtype: "success", is_error: false, result: found }));

    const { code, output } = await run("leads", { LOOK: join(dir, "look.json") });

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
    if (content !== undefined) write("look", content);

    const { code, out, output } = await run("leads", {
      LOOK: content === undefined ? "" : join(dir, "look.json"),
    });

    expect({ code, output }).toEqual({ code: 0, output: "" });
    expect(out).toStartWith("::warning::");
  });

  test("never holds the round: a failure of its steps leaves the round's step to run", async () => {
    const job = await steps();

    const [range, look, leads, review] = ["range", "look", "leads", "review"].map((id) =>
      job.find((step) => step.id === id),
    );

    expect([range, look, leads].map((step) => step?.["continue-on-error"])).toEqual([
      true,
      true,
      true,
    ]);
    expect(look?.if).toEndWith("&& steps.range.outcome == 'success'");
    expect(review?.if).toBe("steps.start.outputs.started == 'true'");
  });

  test("is an argument the review command names", async () => {
    const { with: inputs } = await stepOf("review");

    const command = await Bun.file(
      join(import.meta.dir, "../../.claude/commands/pr-review.md"),
    ).text();

    expect(inputs?.["prompt"]).toBe(
      "/pr-review --comment ${{ steps.leads.outputs.argument }}${{ steps.change.outputs.target }}",
    );
    expect(command).toContain("With `--candidates <file>`");
  });
});
