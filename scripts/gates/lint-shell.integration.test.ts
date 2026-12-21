import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

const GATE = join(import.meta.dir, "lint-shell.ts");

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lint-shell-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The gate on a clean script of `lines` lines. */
async function lint(name: string, lines: number) {
  const path = join(dir, name);
  await Bun.write(path, `#!/usr/bin/env bash\n${"echo x\n".repeat(lines - 1)}`);
  const result = await $`bun ${GATE} ${path}`.nothrow().quiet();

  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
}

test("a shell script stops at 150 lines, with an extension or a shebang alone", async () => {
  expect(await lint("at-the-limit.sh", 150)).toEqual({ exitCode: 0, stderr: "" });

  const over = await lint("over.sh", 151);

  expect(over.exitCode).toBe(1);
  expect(over.stderr).toContain("over.sh: 151 lines, over 150");
  expect((await lint("over", 151)).exitCode).toBe(1);
});
