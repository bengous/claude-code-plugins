import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly run?: string;
}

interface Job {
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}

/**
 * Where each review workflow reads the pull request as it is now: this repository's turn job, and the job the
 * template other repositories get runs for it. `gate` is what the job that runs the model requires of it.
 */
const WORKFLOWS = [
  {
    file: ".github/workflows/review.yml",
    job: "turn",
    step: "turn",
    gate: "needs.turn.outputs.go == 'true'",
  },
  {
    file: "factory/templates/repo/.github/workflows/review.yml",
    job: "live",
    step: "pr",
    gate: "needs.live.outputs.draft == 'false'",
  },
] as const;

/** The workflow parsed; a template's placeholders, such as `{{OWNER}}`, read as `__OWNER__`. */
async function workflowOf(file: string): Promise<Workflow> {
  const text = await Bun.file(join(import.meta.dir, "../..", file)).text();

  // SAFETY: each workflow parses as a mapping of the fields `Workflow` names; a test that reads a missing one fails on its value.
  return parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__")) as Workflow;
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-live-"));
  // A gh that answers `gh api` through the call's own `--jq` filter: the pull request from PR_JSON, as GitHub gives
  // it now, its files, labels, events, comments and review threads from the files the test wrote, and every other call with
  // nothing. A file that says `refused` fails its call. It records the body of each comment posted.
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      'path=""; filter=.',
      'while [ $# -gt 0 ]; do case "$1" in',
      "  --jq) filter=$2; shift ;;",
      "  repos/* | graphql) path=$1 ;;",
      '  body=*) printf "%s\\n" "${1#body=}" >> "$DIR/posted"; exit 0 ;;',
      "esac; shift; done",
      'case "$path" in',
      '  "repos/$REPO/pulls/$PR") file=$PR_JSON ;;',
      '  "repos/$REPO/pulls/$PR/files"*) file=$DIR/files.json ;;',
      '  "repos/$REPO/issues/$PR/labels") file=$DIR/labels.json ;;',
      '  "repos/$REPO/issues/$PR/events"*) file=$DIR/events.json ;;',
      '  "repos/$REPO/issues/$PR/comments"*) file=$DIR/comments.json ;;',
      "  graphql) file=$DIR/threads.json ;;",
      "  *) exit 0 ;;",
      "esac",
      '[ -f "$file" ] || exit 0',
      'if [ "$(cat "$file")" = refused ]; then echo "Bad Gateway"; exit 1; fi',
      'exec jq -r "$filter" "$file"',
      "",
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Who opened the pull request, and from which branch. Renovate's needs no thread read and no body. */
interface Opened {
  readonly author: string;
  readonly branch: string;
}

const RENOVATE: Opened = { author: "renovate[bot]", branch: "renovate/oxlint" };

/** What the step writes to its outputs, for a pull request that GitHub says is a draft or not. */
function outputsOf(
  script: string,
  live: {
    readonly draft: boolean;
    readonly labels: readonly string[];
    readonly body?: string | null;
  },
  { author, branch }: Opened = RENOVATE,
): Readonly<Record<string, string>> {
  const pr = join(dir, "pr.json");
  const output = join(dir, "output");
  writeFileSync(pr, JSON.stringify({ ...live, labels: live.labels.map((name) => ({ name })) }));
  writeFileSync(output, "");

  const run = Bun.spawnSync(["bash", "-c", script], {
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      PR_JSON: pr,
      DIR: dir,
      GITHUB_OUTPUT: output,
      REPO: "acme/app",
      PR: "7",
      AUTHOR: author,
      BRANCH: branch,
      OWNER: "owner",
    },
    stderr: "pipe",
  });

  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);

  writeFileSync(join(dir, "log"), run.stdout);

  return Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

describe.each(WORKFLOWS)("$file", ({ file, job, step, gate }) => {
  test("never reads the draft state from the event, which can arrive late and stale", async () => {
    expect(await Bun.file(join(import.meta.dir, "../..", file)).text()).not.toContain(
      "github.event.pull_request.draft",
    );
  });

  test("a pull request marked ready since its event was sent gets its round", async () => {
    const workflow = await workflowOf(file);
    const script = workflow.jobs[job]?.steps?.find((s) => s.id === step)?.run ?? "";
    const outputs = outputsOf(script, { draft: false, labels: [] });

    expect(outputs["draft"]).toBe("false");
    expect([workflow.jobs["read"]?.needs].flat()).toContain(job);
    expect(workflow.jobs["read"]?.if).toContain(gate);
  });

  test("a pull request that is a draft now is held as one, whatever its event said", async () => {
    const workflow = await workflowOf(file);
    const script = workflow.jobs[job]?.steps?.find((s) => s.id === step)?.run ?? "";
    const hold = workflow.jobs["review"]?.steps?.find((s) => s.name?.startsWith("Hold a draft"));

    expect(outputsOf(script, { draft: true, labels: [] })["draft"]).toBe("true");
    expect(hold?.if).toBe(`needs.${job}.outputs.draft == 'true'`);
  });
});

test("this repository's turn job lets the round run on a pull request ready now, and holds one that is a draft now", async () => {
  const workflow = await workflowOf(".github/workflows/review.yml");
  const script = workflow.jobs["turn"]?.steps?.find((s) => s.id === "turn")?.run ?? "";

  expect(outputsOf(script, { draft: false, labels: [] })["go"]).toBe("true");
  expect(outputsOf(script, { draft: true, labels: [] })).toEqual({ draft: "true", go: "false" });
});

test("this repository's review runs no round on a pull request the factory stopped now, whatever its event said", async () => {
  const workflow = await workflowOf(".github/workflows/review.yml");
  const script = workflow.jobs["turn"]?.steps?.find((s) => s.id === "turn")?.run ?? "";

  expect(outputsOf(script, { draft: false, labels: ["needs-human"] })).toEqual({
    draft: "false",
    go: "false",
  });
});

/** A label event, as `GET /repos/{repo}/issues/{n}/events` gives it. */
interface LabelEvent {
  readonly event: "labeled" | "unlabeled";
  readonly label: { readonly name: string };
  readonly actor: { readonly login: string };
  readonly created_at: string;
}

/** A comment, as `GET /repos/{repo}/issues/{n}/comments` gives it. */
interface Comment {
  readonly user: { readonly login: string };
  readonly performed_via_github_app: { readonly slug: string } | null;
  readonly created_at: string;
}

function labelEvent(event: LabelEvent["event"], at: string): LabelEvent {
  return { event, label: { name: "needs-human" }, actor: { login: "owner" }, created_at: at };
}

/** A comment of the owner's, posted by hand or through an app. */
function comment(at: string, app: string | null = null): Comment {
  return {
    user: { login: "owner" },
    performed_via_github_app: app === null ? null : { slug: app },
    created_at: at,
  };
}

/** The factory stopped the pull request at 10:00, and the label came off at 11:00. */
const STOP = [
  labelEvent("labeled", "2026-01-02T10:00:00Z"),
  labelEvent("unlabeled", "2026-01-02T11:00:00Z"),
];

/** Writes the pull request's labels, events and comments where the fake `gh` reads them. */
function history(
  events: readonly LabelEvent[],
  comments: readonly Comment[],
  labels: readonly string[] = [],
): void {
  writeFileSync(join(dir, "events.json"), JSON.stringify(events));
  writeFileSync(join(dir, "comments.json"), JSON.stringify(comments));
  writeFileSync(join(dir, "labels.json"), JSON.stringify(labels.map((name) => ({ name }))));
}

/** The script of this repository's turn job. */
async function turn(): Promise<string> {
  const workflow = await workflowOf(".github/workflows/review.yml");

  return workflow.jobs["turn"]?.steps?.find((s) => s.id === "turn")?.run ?? "";
}

/** The exit code of the verdict job's hold of a review workflow, run with the fake `gh`. */
async function holdExit(file: string): Promise<number | null> {
  const workflow = await workflowOf(file);

  const script =
    workflow.jobs["review"]?.steps?.find(
      (s) => s.name === "Hold a pull request the factory stopped",
    )?.run ?? "";

  expect(script).not.toBe("");

  const run = Bun.spawnSync(["bash", "-c", script], {
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      DIR: dir,
      REPO: "acme/app",
      PR: "7",
      OWNER: "owner",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  return run.exitCode;
}

describe("a stopped pull request goes on only once the owner has commented since the stop", () => {
  test("the turn job runs no round when the label came off with no comment of the owner's since the stop", async () => {
    history(STOP, [comment("2026-01-02T09:00:00Z")]);

    expect(outputsOf(await turn(), { draft: false, labels: [] })["go"]).toBe("false");
  });

  test("the turn job runs no round on a comment posted through an app", async () => {
    history(STOP, [comment("2026-01-02T10:30:00Z", "claude")]);

    expect(outputsOf(await turn(), { draft: false, labels: [] })["go"]).toBe("false");
  });

  test("the turn job runs the round once the owner commented since the stop", async () => {
    history(STOP, [comment("2026-01-02T10:30:00Z")]);

    expect(outputsOf(await turn(), { draft: false, labels: [] })["go"]).toBe("true");
  });

  describe.each(WORKFLOWS.map(({ file }) => file))("%s", (file) => {
    test("the hold fails while the label is on, whatever the owner said", async () => {
      history(
        [labelEvent("labeled", "2026-01-02T10:00:00Z")],
        [comment("2026-01-02T10:30:00Z")],
        ["needs-human"],
      );

      expect(await holdExit(file)).toBe(1);
    });

    test("the hold fails when the label came off with no comment of the owner's since the stop", async () => {
      history(STOP, [comment("2026-01-02T09:00:00Z"), comment("2026-01-02T10:30:00Z", "claude")]);

      expect(await holdExit(file)).toBe(1);
    });

    test("the hold passes once the label is off and the owner commented since the stop", async () => {
      history(STOP, [comment("2026-01-02T10:30:00Z")]);

      expect(await holdExit(file)).toBe(0);
    });

    test("the hold passes a pull request the factory never stopped", async () => {
      history([], []);

      expect(await holdExit(file)).toBe(0);
    });
  });
});

/** The comments the fake `gh` posted, one after the other. */
function posted(): string {
  const file = join(dir, "posted");

  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

describe("a pull request marked ready says what ran in real conditions", () => {
  const SESSION: Opened = { author: "owner", branch: "fix/empty-comment" };
  const SAID = "**Proof** `bun test`: 3 pass.\n\n- Played: the hook, in a live session.\n";
  const SILENT = "**Proof** `bun test`: 3 pass.\n\nNot played: the hook, in a live session.\n";
  const REASON = "The body does not say what ran in real conditions.";

  const ready = async (body: string | null, opened = SESSION) =>
    outputsOf(await turn(), { draft: false, labels: [], body }, opened);

  test.each([
    ["what ran", SAID],
    ["that nothing ran", "Played: nothing, a comment no program reads."],
    ["it on lines GitHub's editor ended with CRLF", SAID.replaceAll("\n", "\r\n")],
  ])("the round runs on a body that says %s", async (_case, body) => {
    expect((await ready(body))["go"]).toBe("true");
    expect(posted()).toBe("");
  });

  test.each([
    ["only what was not played", SILENT],
    ["a label with nothing after it", "Played:\r\n\r\nNot played: Windows."],
    ["nothing at all", null],
  ])("a body that says %s goes back as a draft, with the line to add", async (_case, body) => {
    const outputs = await ready(body);

    expect(outputs["go"]).toBe("false");
    expect(outputs["why"]).toStartWith(REASON);
    expect(posted()).toContain("`Played: nothing, <why>`");
  });

  test("Renovate's pull request and the release's, which no session writes, are not held", async () => {
    const release: Opened = { author: "agents[bot]", branch: "release/0123456789ab" };

    expect((await ready("Bumps oxlint.", RENOVATE))["go"]).toBe("true");
    expect((await ready("The bumps of the release.", release))["go"]).toBe("true");
    expect((await ready("The bumps.", { ...release, branch: "fix/release" }))["go"]).toBe("false");
  });

  test("a thread unanswered and a silent body are told in one comment", async () => {
    const thread = {
      isResolved: false,
      comments: { totalCount: 1, nodes: [{ url: "https://x.test/r1", path: "a.ts" }] },
    };

    writeFileSync(
      join(dir, "threads.json"),
      JSON.stringify({
        data: { repository: { pullRequest: { reviewThreads: { nodes: [thread] } } } },
      }),
    );

    expect((await ready(SILENT))["why"]).toStartWith("Marked ready while a review thread waits");
    expect(posted()).toContain(`- \`a.ts\`: https://x.test/r1\n\n${REASON}`);
  });

  test("the worked bodies of the `pr` skill, which its own check passes, all get their round", async () => {
    const bodies = join(import.meta.dir, "../../github-flow/skills/pr/references/bodies");

    for (const file of readdirSync(bodies)) {
      expect([file, (await ready(readFileSync(join(bodies, file), "utf8")))["go"]]).toEqual([
        file,
        "true",
      ]);
    }
  });
});

describe("on trial, a change GitHub runs links its run on the `Played:` line", () => {
  const SESSION: Opened = { author: "owner", branch: "fix/recap" };

  const LINKED =
    "Played: the recap, https://github.com/bengous-labs/factory-native-trial/actions/runs/52990698624.";

  const UNLINKED = `Played: nothing, GitHub alone runs it.\n\n${LINKED.replace("Played", "See")}`;

  const WARNING = "::warning title=Rule on trial::";

  /** What the turn job writes to its run on a pull request marked ready that changes `files`. */
  const logOf = async (body: string, files: readonly string[], opened = SESSION) => {
    writeFileSync(join(dir, "files.json"), JSON.stringify(files.map((filename) => ({ filename }))));

    const outputs = outputsOf(await turn(), { draft: false, labels: [], body }, opened);

    expect(outputs["go"]).toBe("true");
    expect(posted()).toBe("");

    return readFileSync(join(dir, "log"), "utf8");
  };

  test.each([
    ".github/workflows/review.yml",
    "scripts/ci/owner-mention.ts",
    ".github/factory/tier.ts",
    "scripts/release.ts",
    "scripts/releasing/daily-release.ts",
  ])("warns that the line links no run of %s, and lets the round run", async (file) => {
    expect(await logOf(UNLINKED, ["README.md", file])).toStartWith(WARNING);
    expect(await logOf(UNLINKED, ["README.md", file])).toContain(`a change GitHub runs: ${file}. `);
  });

  test("names every file on the warning's one line", async () => {
    const log = await logOf(UNLINKED, [
      ".github/workflows/merge-net.yml",
      "scripts/ci/merge-net.ts",
    ]);

    expect(log).toContain(": .github/workflows/merge-net.yml, scripts/ci/merge-net.ts. ");
    expect(log.trimEnd()).not.toContain("\n");
  });

  test("says that the line links the run", async () => {
    expect(await logOf(LINKED, [".github/workflows/review.yml"])).toStartWith("::notice title=");
  });

  test("warns of a run of another repository, such as the pull request's own review", async () => {
    const own = LINKED.replace("bengous-labs/factory-native-trial", "bengous/claude-code-plugins");

    expect(await logOf(own, [".github/workflows/review.yml"])).toStartWith(WARNING);
  });

  test.each([
    "scripts/ci/owner-mention.test.ts",
    "scripts/ci/fake-github.ts",
    "scripts/release.integration.test.ts",
    "scripts/gates/affected.ts",
    "docs/workflows/a.md",
  ])("says nothing of %s, which no workflow runs against GitHub", async (file) => {
    expect(await logOf(UNLINKED, [file])).toBe("");
  });

  test.each([".github/workflows/ci.yml", "scripts/ci/flaky-report.ts"])(
    "says nothing of %s, which the pull request's own checks run",
    async (file) => {
      expect(await logOf(UNLINKED, [file])).toBe("");
    },
  );

  test("says nothing of a workflow the change deletes", async () => {
    const gone = { filename: ".github/workflows/merge-net.yml", status: "removed" };

    writeFileSync(join(dir, "files.json"), JSON.stringify([gone]));

    expect(
      outputsOf(await turn(), { draft: false, labels: [], body: UNLINKED }, SESSION)["go"],
    ).toBe("true");
    expect(readFileSync(join(dir, "log"), "utf8")).toBe("");
  });

  test("lets the round run when GitHub does not give the files", async () => {
    writeFileSync(join(dir, "files.json"), "refused");

    expect(
      outputsOf(await turn(), { draft: false, labels: [], body: UNLINKED }, SESSION)["go"],
    ).toBe("true");
    expect(readFileSync(join(dir, "log"), "utf8")).toBe("");
  });

  test("says nothing of an update of Renovate", async () => {
    expect(await logOf("Bumps checkout.", [".github/workflows/review.yml"], RENOVATE)).toBe("");
  });
});
