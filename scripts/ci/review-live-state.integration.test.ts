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

  return parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__"));
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-live-"));
  // A gh that answers `gh api repos/<repo>/pulls/<n> --jq <filter>` from the pull request in PR_JSON, as GitHub
  // gives it now, and every other call with nothing: no review, no comment.
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      'if [ "$1" = api ] && [ "$2" = "repos/$REPO/pulls/$PR" ] && [ "$3" = --jq ]; then',
      '  exec jq -r "$4" "$PR_JSON"',
      "fi",
      "exit 0",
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
