import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly name?: string;
  readonly run?: string;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

let bin = "";

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "chromium-install-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

/** Runs the install step of `e2e-window` with a `bunx` that fails its first `failures` calls, and a `sleep` that returns at once. */
async function runStep(failures: number): Promise<{ code: number; calls: string[]; out: string }> {
  const workflow: Workflow = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows/ci.yml")).text(),
  );

  const script =
    workflow.jobs["e2e-window"]?.steps?.find(
      (step) => step.name === "Install Chromium for Playwright",
    )?.run ?? "";

  const calls = join(bin, "calls");
  writeFileSync(calls, "");
  writeFileSync(
    join(bin, "bunx"),
    `#!/usr/bin/env bash\necho "$*" >> "${calls}"\n[ "$(wc -l < "${calls}")" -gt ${failures} ]\n`,
  );
  writeFileSync(join(bin, "sleep"), `#!/usr/bin/env bash\necho "sleep $*" >> "${calls}.sleep"\n`);
  chmodSync(join(bin, "bunx"), 0o755);
  chmodSync(join(bin, "sleep"), 0o755);

  const step = Bun.spawn(["bash", "-e", "-c", script], {
    env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [out, err] = await Promise.all([
    new Response(step.stdout).text(),
    new Response(step.stderr).text(),
  ]);

  const code = await step.exited;

  return { code, calls: readFileSync(calls, "utf8").trim().split("\n"), out: `${out}${err}` };
}

test("an install that fails once is tried again, and the step passes", async () => {
  const { code, calls, out } = await runStep(1);

  expect(code).toBe(0);
  expect(calls).toEqual([
    "--bun playwright install --with-deps chromium",
    "--bun playwright install --with-deps chromium",
  ]);
  expect(out).toContain("Chromium's install failed on try 1 of 3.");
});

test("an install that fails three times fails the step, with no fourth try", async () => {
  const { code, calls } = await runStep(3);

  expect(code).toBe(1);
  expect(calls).toHaveLength(3);
});
