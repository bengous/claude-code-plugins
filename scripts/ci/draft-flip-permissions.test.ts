import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly uses?: string;
  readonly run?: string;
}

interface Job {
  readonly permissions?: Readonly<Record<string, string>> | "read-all" | "write-all";
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}

const workflows = join(import.meta.dir, "../../.github/workflows");

async function jobs(): Promise<readonly { readonly id: string; readonly job: Job }[]> {
  const found: { id: string; job: Job }[] = [];

  for (const file of readdirSync(workflows).filter((name) => name.endsWith(".yml"))) {
    const workflow: Workflow = parse(await Bun.file(join(workflows, file)).text());

    for (const [name, job] of Object.entries(workflow.jobs)) {
      found.push({ id: `${file}:${name}`, job });
    }
  }

  return found;
}

function contents(job: Job): string | undefined {
  if (job.permissions === "write-all") {
    return "write";
  }

  if (job.permissions === "read-all") {
    return "read";
  }

  return job.permissions?.["contents"];
}

// GitHub refuses the Actions token both `gh pr ready` and `gh pr ready --undo` under `contents: read`
// ("Resource not accessible by integration"), even with `pull-requests: write`.
test("a job that flips a pull request between draft and ready can write contents", async () => {
  const flipping = (await jobs()).filter(({ job }) =>
    (job.steps ?? []).some((step) => step.run?.includes("gh pr ready") === true),
  );

  expect(flipping.map(({ id }) => id).toSorted()).toEqual([
    "ci.yml:test",
    "conflict.yml:conflict",
    "review.yml:review",
    "review.yml:turn",
  ]);

  for (const { id, job } of flipping) {
    expect({ id, contents: contents(job) }).toEqual({ id, contents: "write" });
  }
});

test("no job that runs a model can write contents", async () => {
  const model = (await jobs()).filter(({ job }) =>
    (job.steps ?? []).some(
      (step) =>
        step.uses?.startsWith("anthropics/claude-code-action") === true ||
        step.run?.includes("@anthropic-ai/claude-code") === true,
    ),
  );

  expect(model.length).toBeGreaterThan(0);

  for (const { id, job } of model) {
    expect({ id, contents: contents(job) }).not.toEqual({ id, contents: "write" });
  }
});
