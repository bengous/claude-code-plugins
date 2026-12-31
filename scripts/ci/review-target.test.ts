import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly uses?: string;
  readonly if?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, string | number | boolean>>;
  readonly "working-directory"?: string;
}

interface Job {
  readonly if?: string;
  readonly "timeout-minutes"?: number;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly defaults?: { readonly run?: { readonly "working-directory"?: string } };
  readonly steps?: readonly Step[];
  readonly with?: Readonly<Record<string, string>>;
}

interface Workflow {
  readonly on: Readonly<Record<string, { readonly types?: readonly string[] } | null>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

const ROOT = join(import.meta.dir, "../..");

/** The review workflow of this repository, and the template other repositories get. */
const WORKFLOWS = [
  ".github/workflows/review.yml",
  "factory/templates/repo/.github/workflows/review.yml",
] as const;

const FORK_GUARD = "github.event.pull_request.head.repo.full_name == github.repository";

function textOf(file: string): Promise<string> {
  return Bun.file(join(ROOT, file)).text();
}

/** A workflow parsed; a template's placeholders, such as `{{OWNER}}`, read as `__OWNER__`. */
async function workflowOf(file: string): Promise<Workflow> {
  // SAFETY: each workflow parses as a mapping of the fields `Workflow` names; a test that reads a missing one fails on its value.
  return parse(
    (await textOf(file)).replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__"),
  ) as Workflow;
}

const stepsOf = (workflow: Workflow, job: string): readonly Step[] =>
  workflow.jobs[job]?.steps ?? [];

const runsModel = (step: Step): boolean =>
  step.uses?.startsWith("anthropics/claude-code-action") === true;

/** The jobs that run a model: the round's, and here the one of the native review that looks before it. */
const modelJobsOf = (workflow: Workflow): readonly (readonly [string, Job])[] =>
  Object.entries(workflow.jobs).filter(([, job]) => job.steps?.some(runsModel));

const modelsOf = (workflow: Workflow): readonly Step[] =>
  modelJobsOf(workflow).flatMap(([, job]) => job.steps?.filter(runsModel) ?? []);

const argsOf = (step: Step | undefined): string => String(step?.with?.["claude_args"] ?? "");

describe.each(WORKFLOWS)("%s", (file) => {
  test("runs as the default branch holds it: on pull_request_target, never on pull_request", async () => {
    const workflow = await workflowOf(file);

    expect(Object.keys(workflow.on)).toContain("pull_request_target");
    expect(Object.keys(workflow.on)).not.toContain("pull_request");
    expect(await textOf(file)).not.toContain("github.event_name == 'pull_request'");
  });

  test("a job that holds the model's token runs for a pull request of this repository alone, and writes no code", async () => {
    const jobs = modelJobsOf(await workflowOf(file));

    expect(jobs.map(([name]) => name)).toContain("read");

    for (const [, job] of jobs) {
      expect(job.if).toContain(FORK_GUARD);
      expect(job.permissions?.["contents"]).toBe("read");
    }
  });

  test("a fork's pull request is held red by the verdict job, which no round reads", async () => {
    const hold = stepsOf(await workflowOf(file), "review").find(
      (step) => step.name === "Hold a pull request from a fork",
    );

    expect(hold?.if).toBe("github.event.pull_request.head.repo.full_name != github.repository");
    expect(hold?.run).toContain("exit 1");
  });

  test("the root is the default branch; the head goes in pr-head/, with no credential left", async () => {
    for (const [, job] of modelJobsOf(await workflowOf(file))) {
      const checkouts = job.steps?.filter((step) => step.uses?.startsWith("actions/checkout"));
      const [root, head] = checkouts ?? [];

      expect(checkouts).toHaveLength(2);
      expect(root?.with?.["ref"]).toBeUndefined();
      expect(root?.with?.["repository"]).toBeUndefined();
      expect(root?.with?.["path"]).toBeUndefined();
      expect(head?.with).toMatchObject({
        repository: "${{ github.event.pull_request.head.repo.full_name }}",
        ref: "${{ github.event.pull_request.head.sha }}",
        path: "pr-head",
        "persist-credentials": false,
      });
    }
  });

  test("no skill, command or agent of the head reaches pr-head/, at any depth", async () => {
    for (const [, job] of modelJobsOf(await workflowOf(file))) {
      const head = job.steps?.find((step) => step.with?.["path"] === "pr-head");

      expect(head?.with?.["sparse-checkout-cone-mode"]).toBe(false);
      expect(String(head?.with?.["sparse-checkout"]).trim().split("\n")).toEqual([
        "/*",
        "!**/.claude/skills/",
        "!**/.claude/commands/",
        "!**/.claude/agents/",
      ]);
    }
  });

  test("nothing from pr-head/ runs: no script, no working directory, no action of it", async () => {
    const workflow = await workflowOf(file);

    for (const [, job] of Object.entries(workflow.jobs)) {
      expect(job.defaults?.run?.["working-directory"]).toBeUndefined();

      for (const step of job.steps ?? []) {
        expect(step.run ?? "").not.toContain("pr-head");
        expect(step["working-directory"]).toBeUndefined();
        expect(step.uses ?? "").not.toStartWith("./");
      }
    }
  });

  test("a model reads pr-head/ as text: its CLAUDE.md loads as no instruction, its skills run no shell", async () => {
    const models = modelsOf(await workflowOf(file));

    for (const step of models) {
      const settings = JSON.parse(
        /--settings '(?<json>[^']*)'/u.exec(argsOf(step))?.groups?.["json"] ?? "{}",
      );

      expect(settings).toEqual({
        disableAllHooks: true,
        disableSkillShellExecution: true,
        claudeMdExcludes: ["**/pr-head/**"],
      });
    }

    expect(argsOf(models.find((step) => step.id === "review"))).toContain(
      "checked out in pr-head/: read each changed file there",
    );
  });

  // The repository's allow-list lets sed run, and sed's `e` command runs a shell command; find's `-exec`
  // and `-delete` Claude Code refuses on its own, so find stays for the search.
  test("a model runs no command through sed, and keeps find", async () => {
    for (const step of modelsOf(await workflowOf(file))) {
      const denied = /--disallowedTools (?<list>.*)/u.exec(argsOf(step))?.groups?.["list"];

      expect(denied).toContain('"Bash(sed:*)"');
      expect(denied).not.toContain("find");
    }
  });

  test("the action works with the job's token: no OIDC exchange, which pull_request_target is refused", async () => {
    for (const step of modelsOf(await workflowOf(file))) {
      expect(step.with?.["github_token"]).toBe("${{ github.token }}");
    }

    expect(await textOf(file)).not.toContain("id-token");
  });

  // GitHub ends a job with no limit of its own after six hours, and the pull request waits on it.
  test("the jobs of a round end by themselves, within the 45 minutes the owner gate waits for it", async () => {
    const { jobs } = await workflowOf(file);
    const limits = Object.values(jobs).map((job) => job["timeout-minutes"] ?? Number.NaN);

    expect(limits.reduce((sum, limit) => sum + limit, 0)).toBeLessThanOrEqual(45);
  });

  test("a change to the review workflow has no branch of its own: no notice, no Split it", async () => {
    const text = await textOf(file);

    expect(text).not.toContain("Split it");
    expect(text).not.toContain("changes the review workflow");
    expect(text).not.toContain("SELF");
    expect(text).not.toContain("OUTSIDE");
  });
});

test("the owner gate finds the review run of a head among the pull_request_target runs", async () => {
  const text = await textOf(".github/workflows/owner-gate.yml");

  const lookups = [...text.matchAll(/actions\/workflows\/review\.yml\/runs\?[^"]*/gu)].map(
    ([query]) => query,
  );

  expect(lookups).toHaveLength(2);

  for (const query of lookups) {
    expect(query).toContain("event=pull_request_target&");
  }
});
