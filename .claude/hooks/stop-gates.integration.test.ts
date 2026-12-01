import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

import { commit, git } from "./git.fixture.ts";

/** The fields of Claude Code's Stop payload these tests send. */
interface Payload {
  cwd?: string;
  stop_hook_active?: boolean;
}

const HOOK = join(import.meta.dir, "stop-gates.ts");

// Stands in for scripts/gates/run-gates.ts: red while the checkout holds a file named `red`.
const FAKE_GATES = `import { existsSync } from "node:fs";

if (existsSync("red")) {
  console.log("Red gates: lint");
  process.exit(1);
}
`;

let base: string;

let project: string;

async function stop(payload: Payload, env: Record<string, string> = {}) {
  const run = await $`bun ${HOOK} < ${new Response(JSON.stringify(payload))}`
    .cwd(project)
    .env({ ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CODE_REMOTE: "", ...env })
    .nothrow()
    .quiet();

  return { code: run.exitCode, stderr: run.stderr.toString() };
}

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "stop-gates-")));
  project = join(base, "project");
  mkdirSync(join(project, "scripts", "gates"), { recursive: true });
  writeFileSync(join(project, "scripts", "gates", "run-gates.ts"), FAKE_GATES);
  await git(["init", "-q", "-b", "dev"], project);
  await git(["add", "-A"], project);
  await commit(["-m", "init"], project);
  await git(["clone", "-q", "--bare", project, join(base, "origin.git")], base);
  await git(["remote", "add", "origin", join(base, "origin.git")], project);
  await git(["fetch", "-q", "origin"], project);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("stop-gates", () => {
  test("lets the turn end, the gates not run, in a checkout that holds what origin/dev holds", async () => {
    writeFileSync(join(project, "scripts", "gates", "run-gates.ts"), "process.exit(1);\n");
    await git(["add", "-A"], project);
    await commit(["-m", "always red"], project);
    await git(["push", "-q", "origin", "dev"], project);
    await git(["fetch", "-q", "origin"], project);

    expect(await stop({ cwd: project })).toEqual({ code: 0, stderr: "" });
  });

  test("lets the turn end, the gates not run, in a checkout whose only untracked entries are an agent worktree and a nested repository", async () => {
    writeFileSync(join(project, "scripts", "gates", "run-gates.ts"), "process.exit(1);\n");
    await git(["add", "-A"], project);
    await commit(["-m", "always red"], project);
    await git(["push", "-q", "origin", "dev"], project);
    await git(["fetch", "-q", "origin"], project);
    await git(["worktree", "add", "-q", ".claude/worktrees/agent", "-b", "agent"], project);
    writeFileSync(join(project, ".claude", "worktrees", "agent", "edited"), "");
    mkdirSync(join(project, "nested"));
    await git(["init", "-q"], join(project, "nested"));
    writeFileSync(join(project, "nested", "file"), "");

    expect(await stop({ cwd: project })).toEqual({ code: 0, stderr: "" });
  });

  test("blocks when the only work is a file in a new directory, which git names whole without -uall", async () => {
    writeFileSync(join(project, "scripts", "gates", "run-gates.ts"), "process.exit(1);\n");
    await git(["add", "-A"], project);
    await commit(["-m", "always red"], project);
    await git(["push", "-q", "origin", "dev"], project);
    await git(["fetch", "-q", "origin"], project);
    mkdirSync(join(project, "new", "dir"), { recursive: true });
    writeFileSync(join(project, "new", "dir", "file"), "");

    expect((await stop({ cwd: project })).code).toBe(2);
  });

  test("runs the gates in the project when the payload names no cwd", async () => {
    writeFileSync(join(project, "red"), "");

    const run = await stop({});

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(`is red in ${project}`);
  });

  test("blocks on red gates over a dirty tree, with the report and the checkout", async () => {
    writeFileSync(join(project, "red"), "");

    const run = await stop({ cwd: project });

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(`\`bun ./scripts/gates/run-gates.ts\` is red in ${project}`);
    expect(run.stderr).toContain("Red gates: lint");
  });

  test("blocks on red gates over a commit origin/dev lacks", async () => {
    writeFileSync(join(project, "red"), "");
    await git(["add", "-A"], project);
    await commit(["-m", "work"], project);

    expect((await stop({ cwd: project })).code).toBe(2);
  });

  test("lets the turn end on green gates", async () => {
    writeFileSync(join(project, "note"), "");

    expect(await stop({ cwd: project })).toEqual({ code: 0, stderr: "" });
  });

  test("lets the Stop that follows a block end the turn, the gates still red", async () => {
    writeFileSync(join(project, "red"), "");

    expect((await stop({ cwd: project, stop_hook_active: true })).code).toBe(0);
  });

  test("runs the gates in the worktree the payload's cwd names, not in the project", async () => {
    const worktree = join(base, "worktree");
    await git(["worktree", "add", "-q", worktree, "-b", "side"], project);
    writeFileSync(join(worktree, "red"), "");

    const run = await stop({ cwd: worktree });

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(`is red in ${worktree}`);
    expect((await stop({ cwd: project })).code).toBe(0);
  });

  test("fails without blocking, on one line that names the hook, when git cannot read origin/dev", async () => {
    await git(["remote", "remove", "origin"], project);

    const run = await stop({ cwd: project });

    expect(run.code).toBe(1);
    expect(run.stderr.split("\n")[0]).toStartWith("stop-gates: git -C ");
  });

  test("lets a cloud session end its turn on red gates", async () => {
    writeFileSync(join(project, "red"), "");

    expect((await stop({ cwd: project }, { CLAUDE_CODE_REMOTE: "true" })).code).toBe(0);
  });
});
