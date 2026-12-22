import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What git exports to a hook it runs, which would send these commands to the repository under test's caller. */
const NO_GIT_ENV = { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };

let root = "";

let clone = "";

let remote = "";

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

/** The exit code of a push as git runs it from `cwd`: 0 once the remote has the commit, 1 when the hook holds it. */
const push = async (cwd = clone): Promise<number> =>
  (await run(["git", "push", "--quiet", remote, "HEAD"], cwd, { CLAUDE_CODE_REMOTE: "true" })).code;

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
  remote = join(root, "remote.git");
  mkdirSync(join(clone, ".claude/hooks"), { recursive: true });

  for (const script of ["thread-hook.sh", "require-verify.sh"]) {
    copyFileSync(join(import.meta.dir, script), join(clone, ".claude/hooks", script));
  }

  writeFileSync(join(clone, ".claude/hooks/where.sh"), 'echo "$PWD $CLAUDE_PROJECT_DIR $*"; cat\n');
  edit("export {};\n");

  await run(["git", "init", "--quiet", "--bare", remote], root);
  await git("init", "--quiet", "--template=", "--initial-branch=dev");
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

describe("the pre-push hook thread-hook.sh require-verify.sh start gives the clone", () => {
  test("holds the push of an edit, then of its commit, and says what to do", async () => {
    expect(await push()).toBe(0);

    edit("export const a = 1;\n");

    expect(await push()).toBe(1);

    await git("commit", "--quiet", "--all", "-m", "change");

    const { code, stderr } = await run(["git", "-C", "clone", "push", remote, "HEAD"], root, {
      CLAUDE_CODE_REMOTE: "true",
    });

    expect(code).toBe(1);
    expect(stderr).toContain("Run the verify skill again");
    expect(await git("ls-remote", remote, "dev")).not.toContain(await git("rev-parse", "HEAD"));
  });

  test("lets it through once verify ran, in the directory a thread starts in", async () => {
    edit("export const a = 1;\n");
    await verified(root);
    await git("commit", "--quiet", "--all", "-m", "change");

    expect(await push()).toBe(0);
    expect(await git("ls-remote", remote, "dev")).toContain(await git("rev-parse", "HEAD"));
  });

  test("lets another repository push, whose verify says nothing of the clone", async () => {
    const other = join(root, "other");

    await run(["git", "clone", "--quiet", clone, other], root);
    edit("export const a = 1;\n");
    await verified(other);

    expect(await push(other)).toBe(0);
    expect(await push()).toBe(1);
  });

  test("holds a worktree's push until verify ran in that worktree", async () => {
    const worktree = join(root, "worktree");

    await git("worktree", "add", "--quiet", "-b", "side", worktree);
    writeFileSync(join(worktree, "file.ts"), "export const side = 1;\n");
    await verified(clone);

    expect(await push(worktree)).toBe(1);

    await verified(join(worktree, ".claude"));

    expect(await push(worktree)).toBe(0);
  });

  test("lets a branch without require-verify.sh push", async () => {
    await git("rm", "--quiet", "-r", ".claude");
    await git("commit", "--quiet", "-m", "older");

    expect(await push()).toBe(0);
  });

  test("takes the place of no other pre-push hook", async () => {
    const other = join(clone, ".git/hooks/pre-push");

    writeFileSync(other, "#!/bin/sh\nexit 0\n");
    await hook(["require-verify.sh", "start"]);

    expect(readFileSync(other, "utf8")).toBe("#!/bin/sh\nexit 0\n");
  });

  test("is not written in a session that reads the clone's settings", async () => {
    const written = join(clone, ".git/hooks/pre-push");

    rmSync(written);
    await hook(["require-verify.sh", "start"], {
      CLAUDE_CODE_PROJECTS_SESSION: undefined,
      CLAUDE_PROJECT_DIR: clone,
    });

    expect(existsSync(written)).toBe(false);
  });
});
