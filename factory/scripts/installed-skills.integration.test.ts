import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeAtomicSync } from "../lib/platform/fs.ts";
import { run } from "../lib/platform/process.ts";

const INSTALL = join(import.meta.dir, "install.ts");

/** What git exports to a hook it runs, which would send `git init` to the caller's repository. */
const NO_GIT_ENV = { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };

let target = "";

async function exec(argv: readonly [string, ...string[]], cwd: string): Promise<number> {
  const result = await run(argv, { cwd, env: NO_GIT_ENV });

  if (result.kind !== "exited") throw new Error(`${argv.join(" ")}: ${JSON.stringify(result)}`);

  return result.code;
}

/** `argv` fed `stdin`, from the installed repository, as Claude Code runs a hook there. */
async function feed(
  argv: readonly [string, ...string[]],
  stdin: string,
): Promise<{ code: number; out: string }> {
  const result = await run(argv, {
    cwd: target,
    env: { ...NO_GIT_ENV, CLAUDE_PROJECT_DIR: target },
    stdin,
  });

  if (result.kind !== "exited") throw new Error(`${argv.join(" ")}: ${JSON.stringify(result)}`);

  return { code: result.code, out: `${result.stdout}${result.stderr}` };
}

/** A fresh repository with the factory installed, nothing of this repository beside it. */
beforeAll(async () => {
  target = mkdtempSync(join(tmpdir(), "factory-installed-"));
  expect(await exec(["git", "init", "-q"], target)).toBe(0);

  const flags = ["--owner", "octo", "--routine", "trig_1", "--branch", "main", "--ci", "CI"];

  expect(
    await exec([process.execPath, INSTALL, "repo", ...flags, "--target", target], target),
  ).toBe(0);
});

afterAll(() => {
  rmSync(target, { recursive: true, force: true });
});

/** The fixtures a skill ships under `fixtures/<kind>/`, as paths in the installed repository. */
function fixtures(skill: string, kind: "pass" | "refuse", extension: string): string[] {
  const dir = join(".claude", "skills", skill, "fixtures", kind);

  return readdirSync(join(target, dir))
    .filter((name) => name.endsWith(extension))
    .map((name) => join(dir, name));
}

describe("the issue skill's check, installed in a fresh repository", () => {
  const check = ".claude/skills/issue/scripts/check-issue.ts";

  test("passes every draft its pass fixtures hold", async () => {
    const drafts = fixtures("issue", "pass", ".md");

    expect(drafts.length).toBeGreaterThan(0);

    for (const draft of drafts) {
      // oxlint-disable-next-line no-await-in-loop -- one check at a time names the draft that failed.
      expect([draft, await exec([process.execPath, check, draft], target)]).toEqual([draft, 0]);
    }
  });

  test("refuses every draft its refuse fixtures hold", async () => {
    const drafts = fixtures("issue", "refuse", ".md");

    expect(drafts.length).toBeGreaterThan(0);

    for (const draft of drafts) {
      // oxlint-disable-next-line no-await-in-loop -- one check at a time names the draft that passed.
      expect([draft, await exec([process.execPath, check, draft], target)]).toEqual([draft, 1]);
    }
  });

  test("reads the caps the repository tuned", async () => {
    const draft = fixtures("issue", "pass", ".md")[0] ?? "";

    writeAtomicSync(
      join(target, ".github/github-flow.json"),
      JSON.stringify({ issue: { unknown: 1 } }),
      { mkdir: true },
    );

    try {
      expect(await exec([process.execPath, check, draft], target)).toBe(2);
    } finally {
      rmSync(join(target, ".github/github-flow.json"));
    }
  });
});

/** What Claude Code sends the body hook when a session opens a pull request with `body`. */
function createInput(body: string): string {
  return JSON.stringify({
    tool_name: "mcp__github__create_pull_request",
    tool_input: { title: "fix(gate): an empty comment is no comment", body },
  });
}

describe("the pr skill's check, installed in a fresh repository", () => {
  const check = ".claude/skills/pr/scripts/check-pr.ts";
  const bodies = join(".claude", "skills", "pr", "references", "bodies");

  const body = (): string =>
    readFileSync(join(target, bodies, "fix.md"), "utf8").replace(
      "<sub>",
      "**Left open** whether the hook should also read `--body-file`.\n\n<sub>",
    );

  test("passes every worked body the skill ships", async () => {
    const files = readdirSync(join(target, bodies)).map((name) => join(bodies, name));

    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop -- one check at a time names the body that failed.
      expect([file, await exec([process.execPath, check, file], target)]).toEqual([file, 0]);
    }
  });

  test("refuses a body that breaks the shape, read on stdin", async () => {
    const { code, out } = await feed([process.execPath, check, "-"], body());

    expect(code).toBe(1);
    expect(out).toContain("-:");
  });

  test("the body hook refuses a pull request whose body the check refuses", async () => {
    const hook = [process.execPath, ".claude/hooks/pr-body.ts"] as const;

    const refused = await feed(hook, createInput(body()));

    expect(refused.code).toBe(2);
    expect(refused.out).toContain("Rewrite it with the pr skill");

    const good = readFileSync(join(target, bodies, "fix.md"), "utf8");

    expect((await feed(hook, createInput(good))).code).toBe(0);
  });
});
