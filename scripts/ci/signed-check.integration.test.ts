import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly run?: string;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "signed-check-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The step of owner-gate.yml that opens the signed check, run with a `bun` that prints `printed` and exits `code`. */
async function openStep(
  printed: string,
  code: number,
): Promise<{ readonly stdout: string; readonly exitCode: number | null; readonly output: string }> {
  const text = await Bun.file(
    join(import.meta.dir, "../../.github/workflows/owner-gate.yml"),
  ).text();

  const workflow: Workflow = parse(text);
  const script = workflow.jobs["owner-gate"]?.steps?.find((step) => step.id === "signed")?.run;
  const output = join(dir, "output");

  writeFileSync(join(dir, "bun"), `#!/usr/bin/env bash\necho '${printed}'\nexit ${code}\n`);
  chmodSync(join(dir, "bun"), 0o755);
  writeFileSync(output, "");

  const run = Bun.spawnSync(["bash", "-c", script ?? "exit 99"], {
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      GITHUB_OUTPUT: output,
      REPO: "o/r",
      HEAD: "a".repeat(40),
    },
  });

  return {
    stdout: run.stdout.toString(),
    exitCode: run.exitCode,
    output: readFileSync(output, "utf8"),
  };
}

test("the open step hands the signed check's id to the close step", async () => {
  const { exitCode, output } = await openStep("555", 0);

  expect(exitCode).toBe(0);
  expect(output).toBe("id=555\n");
});

test("an App that cannot sign has its refusal in the log, and leaves no id to close", async () => {
  const refusal = "::error::POST https://api.github.com/repos/o/r/check-runs: HTTP 403: no checks";
  const { stdout, exitCode, output } = await openStep(refusal, 1);

  expect(exitCode).not.toBe(0);
  expect(stdout).toContain(refusal);
  expect(output).toBe("");
});
