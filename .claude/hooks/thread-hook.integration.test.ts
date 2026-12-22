import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VERIFY = JSON.stringify({ tool_name: "Skill", tool_input: { skill: "verify" } });

/** What git exports to a hook it runs, which would send these commands to the repository under test's caller. */
const NO_GIT_ENV = { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };

let root = "";

let clone = "";

async function run(command: readonly string[], cwd: string, env = {}, stdin = "") {
  const proc = Bun.spawn([...command], {
    cwd,
    env: { ...process.env, ...NO_GIT_ENV, ...env },
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

async function git(...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await run(["git", ...args], clone);

  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);

  return stdout;
}

/** The hook as a project's thread runs it: from the directory that holds the clones. */
function hook(args: readonly string[], env: Record<string, string | undefined> = {}, stdin = "{}") {
  return run(
    ["bash", join(clone, ".claude/hooks/thread-hook.sh"), ...args],
    root,
    {
      CLAUDE_CODE_REMOTE: "true",
      CLAUDE_CODE_PROJECTS_SESSION: "1",
      CLAUDE_PROJECT_DIR: root,
      ...env,
    },
    stdin,
  );
}

/** The exit code of the hook on a Bash call: 2 holds it. */
async function push(command = "git push", cwd = root): Promise<number> {
  const call = JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd });

  return (await hook(["require-verify.sh", "stop"], {}, call)).code;
}

function edit(content: string): void {
  writeFileSync(join(clone, "file.ts"), content);
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "thread-hook-")));
  clone = join(root, "clone");
  mkdirSync(join(clone, ".claude/hooks"), { recursive: true });

  for (const script of ["thread-hook.sh", "require-verify.sh"]) {
    copyFileSync(join(import.meta.dir, script), join(clone, ".claude/hooks", script));
  }

  writeFileSync(join(clone, ".claude/hooks/where.sh"), 'echo "$PWD $CLAUDE_PROJECT_DIR $*"; cat\n');
  edit("export {};\n");

  await git("init", "--quiet", "--initial-branch=dev");
  await git("config", "user.email", "test@test.com");
  await git("config", "user.name", "Test");
  await git("config", "commit.gpgsign", "false");
  await git("add", ".");
  await git("commit", "--quiet", "-m", "base");
  // A fresh clone's reflog names no commit made there.
  await git("reflog", "expire", "--expire=now", "--all");
  await hook(["require-verify.sh", "start"]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("thread-hook.sh", () => {
  test("runs the hook in the clone, with its arguments and its input", async () => {
    const { code, stdout } = await hook(["where.sh", "a", "b c"], {}, "the payload");

    expect(code).toBe(0);
    expect(stdout).toBe(`${clone} ${clone} a b c\nthe payload`);
  });

  test("runs it in a project's thread that starts in the clone", async () => {
    expect((await hook(["where.sh"], { CLAUDE_PROJECT_DIR: clone })).stdout).toContain(clone);
  });

  test("runs it in a session with several repositories outside a project", async () => {
    const env = { CLAUDE_CODE_PROJECTS_SESSION: undefined };

    expect((await hook(["where.sh"], env)).stdout).toContain(clone);
  });

  test("leaves alone a session that reads the clone's settings, and one outside the cloud", async () => {
    const worker = { CLAUDE_CODE_PROJECTS_SESSION: undefined, CLAUDE_PROJECT_DIR: clone };

    expect(await hook(["where.sh"], worker)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect((await hook(["where.sh"], { CLAUDE_CODE_REMOTE: undefined })).stdout).toBe("");
  });
});

describe("thread-hook.sh require-verify.sh stop", () => {
  test("holds the push of an edit or a commit until verify ran on it", async () => {
    expect(await push()).toBe(0);

    edit("export const a = 1;\n");

    expect(await push()).toBe(2);

    await git("commit", "--quiet", "--all", "-m", "change");

    expect(await push()).toBe(2);

    await hook(["require-verify.sh", "record"], {}, VERIFY);

    expect(await push()).toBe(0);
  });

  test.each([
    "git push",
    "git add . && git push -u origin x",
    "git -C /anywhere push",
    "(git push)",
    "git commit -m x\ngit push",
  ])("reads %j as a push", async (command) => {
    edit("export const a = 1;\n");

    expect(await push(command)).toBe(2);
  });

  test.each(["git status", "git stash push", "git log --grep push", "git commit -m 'git pushes'"])(
    "lets %j through",
    async (command) => {
      edit("export const a = 1;\n");

      expect(await push(command)).toBe(0);
    },
  );

  test("lets another clone's push through, named by the command or by its directory", async () => {
    const other = join(root, "other");

    mkdirSync(join(other, ".git"), { recursive: true });
    edit("export const a = 1;\n");

    expect(await push(`cd ${other} && git push`, clone)).toBe(0);
    expect(await push("git push", other)).toBe(0);
    expect(await push(`cd ${clone} && git push`, other)).toBe(2);
  });
});
