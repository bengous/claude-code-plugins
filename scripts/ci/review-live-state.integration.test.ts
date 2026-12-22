import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  // it now, its labels, events and comments from the files the test wrote, and every other call with nothing.
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      'path=""; filter=.',
      'while [ $# -gt 0 ]; do case "$1" in --jq) filter=$2; shift ;; repos/*) path=$1 ;; esac; shift; done',
      'case "$path" in',
      '  "repos/$REPO/pulls/$PR") file=$PR_JSON ;;',
      '  "repos/$REPO/issues/$PR/labels") file=$DIR/labels.json ;;',
      '  "repos/$REPO/issues/$PR/events"*) file=$DIR/events.json ;;',
      '  "repos/$REPO/issues/$PR/comments"*) file=$DIR/comments.json ;;',
      "  *) exit 0 ;;",
      "esac",
      '[ -f "$file" ] || exit 0',
      'exec jq -r "$filter" "$file"',
      "",
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** What the step writes to its outputs, for a pull request that GitHub says is a draft or not. */
function outputsOf(
  script: string,
  live: { readonly draft: boolean; readonly labels: readonly string[] },
): Readonly<Record<string, string>> {
  const pr = join(dir, "pr.json");
  const output = join(dir, "output");
  writeFileSync(
    pr,
    JSON.stringify({ draft: live.draft, labels: live.labels.map((name) => ({ name })) }),
  );
  writeFileSync(output, "");

  const run = Bun.spawnSync(["bash", "-c", script], {
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      PR_JSON: pr,
      DIR: dir,
      GITHUB_OUTPUT: output,
      REPO: "acme/app",
      PR: "7",
      // Renovate's pull request needs no thread read, which this gh does not answer.
      AUTHOR: "renovate[bot]",
      OWNER: "owner",
    },
    stderr: "pipe",
  });

  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);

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
