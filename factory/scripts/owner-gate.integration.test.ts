import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { run } from "../lib/platform/process.ts";
import { render } from "./render.ts";
import { readTemplates, REPO_PREFIX } from "./templates.ts";

interface Step {
  readonly id?: string;
  readonly run?: string;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

function workflowOf(text: string): Workflow {
  // SAFETY: the template's owner-gate.yml is a GitHub workflow with `jobs`; a test reads it alone.
  return Bun.YAML.parse(text) as Workflow;
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The templates rendered into a fresh directory, as an install writes them. */
function installed(): string {
  const root = mkdtempSync(join(tmpdir(), "owner-gate-"));
  dirs.push(root);

  const result = render(readTemplates(), {
    OWNER: "octo",
    REPO: "octo/widgets",
    ROUTINE_ID: "trig_01AbC",
    BRANCH: "main",
    CI: "CI",
  });

  if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

  for (const { path, content } of result.files) {
    if (!path.startsWith(REPO_PREFIX)) continue;

    const target = join(root, path.slice(REPO_PREFIX.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  return root;
}

test("the open step of the template's gate prints why the App could not sign before it fails", async () => {
  const root = installed();
  const gate = readFileSync(join(root, ".github/workflows/owner-gate.yml"), "utf8");
  const open = workflowOf(gate).jobs["owner-gate"]?.steps?.find((step) => step.id === "signed");
  const output = join(root, "github-output");
  writeFileSync(output, "");

  const result = await run(["bash", "-c", open?.run ?? "exit 3"], {
    cwd: root,
    env: {
      REPO: "octo/widgets",
      HEAD: "a".repeat(40),
      APP_ID: "",
      APP_PRIVATE_KEY: "",
      GITHUB_OUTPUT: output,
    },
  });

  expect(result).toMatchObject({ kind: "exited", code: 1 });
  expect(result.kind === "exited" ? result.stdout : "").toContain(
    "::error::the secrets AGENTS_APP_ID and AGENTS_APP_KEY are not set in the environment factory",
  );
  expect(readFileSync(output, "utf8")).toBe("");
});
