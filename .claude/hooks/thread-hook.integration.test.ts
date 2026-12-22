import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

/** The hook once the verify skill ran in a session whose directory is `cwd`. */
const verified = (cwd: string) =>
  hook(
    ["require-verify.sh", "record"],
    {},
    JSON.stringify({ tool_name: "Skill", tool_input: { skill: "verify" }, cwd }),
  );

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

    await verified(root);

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

  describe("beside other repositories, one named as a directory of the clone, one as the start of its name", () => {
    beforeEach(async () => {
      for (const name of ["docs", "clone-fork"]) {
        await run(["git", "init", "--quiet", join(root, name)], root);
      }

      edit("export const a = 1;\n");
    });

    test.each([
      ["cd ../docs && git push", "clone"],
      ['git -C "../clone-fork" push', "clone"],
      ["cd .. && cd docs && git -C . push", "clone"],
      ["cd ../docs || exit 1\ngit push", "clone"],
      ["git push", "docs"],
    ])("lets %j through from %s", async (command, from) => {
      expect(await push(command, join(root, from))).toBe(0);
    });

    test.each([
      ["git add docs/a.md && git push", "clone"],
      ["git -C ../docs status && git push", "clone"],
      ["cd ../clone && git push", "docs"],
      ["cd $SOMEWHERE && git push", "docs"],
      ["git push && cd ../docs", "clone"],
      ['git commit -m "cd ../docs" && git push', "clone"],
      ['git commit -m "then cd ../docs" && git push', "clone"],
      ['git commit -m "fix; cd ../docs" && git push', "clone"],
      ["git commit -F - <<'E'\ncd ../docs\nE\ngit push", "clone"],
      ["(cd ../docs && git status) && git push", "clone"],
      ["git status && cd ../clone && git push", "docs"],
      ["git -C ../docs push && git push", "clone"],
    ])("holds %j from %s", async (command, from) => {
      expect(await push(command, join(root, from))).toBe(2);
    });

    test.each(["{ cd ../docs; git push; }", "if cd ../docs; then git push; fi"])(
      "holds %j, whose directory it does not read, and says how to push",
      async (command) => {
        const { code, stderr } = await hook(
          ["require-verify.sh", "stop"],
          {},
          JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: clone }),
        );

        expect(code).toBe(2);
        expect(stderr).toContain("git -C <directory> push");
      },
    );

    test("verify run in another one says nothing of the clone", async () => {
      await verified(join(root, "docs"));

      expect(await push()).toBe(2);
    });
  });

  test("holds a worktree's push until verify ran in that worktree", async () => {
    const worktree = join(root, "worktree");

    await git("worktree", "add", "--quiet", "-b", "side", worktree);
    writeFileSync(join(worktree, "file.ts"), "export const side = 1;\n");

    await verified(clone);

    expect(await push(`cd ${worktree} && git push`)).toBe(2);

    await verified(worktree);

    expect(await push(`cd ${worktree} && git push`)).toBe(0);
  });
});
