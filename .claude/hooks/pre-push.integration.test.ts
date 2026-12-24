import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What git exports to a hook it runs, which would send these commands to the repository under test's caller. */
const NO_GIT_ENV = { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };

/** What a project's thread has in its environment, and no other cloud session. */
const THREAD = { CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_PROJECTS_SESSION: "1" };

/** The hook setup.sh gives the clones: the text it writes in git's templates. */
function hookText(): string {
  const setup = readFileSync(join(import.meta.dir, "../../.github/factory/setup.sh"), "utf8");
  const text = /<<'EOF' &&\n(?<hook>#!\/bin\/sh\n.*?)^EOF$/msu.exec(setup)?.groups?.["hook"];

  if (text === undefined) throw new Error("setup.sh writes no git hook");

  return text;
}

let root = "";

let clone = "";

async function run(command: readonly string[], cwd: string, env = {}) {
  const proc = Bun.spawn([...command], {
    cwd,
    env: { ...process.env, ...NO_GIT_ENV, ...env },
    stdin: "ignore",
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

const push = (cwd = clone, env: Record<string, string | undefined> = THREAD) =>
  run(["git", "push", "origin", "HEAD"], cwd, env);

/** The verify skill's last step, run in `cwd`. */
const verified = (cwd = clone) =>
  run(["bash", ".claude/hooks/require-verify.sh", "verified"], cwd, THREAD);

/** What the PostToolUse hook of .claude/settings.json does once `skill` ran. */
function ran(skill: string) {
  const payload = JSON.stringify({ tool_name: "Skill", tool_input: { skill } });
  const command = `bash .claude/hooks/require-verify.sh record <<<'${payload}'`;

  return run(["bash", "-c", command], clone, THREAD);
}

function edit(content: string, directory = clone): void {
  writeFileSync(join(directory, "file.ts"), content);
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pre-push-hook-")));

  const source = join(root, "source");

  clone = source;
  mkdirSync(join(source, ".claude/hooks"), { recursive: true });

  for (const script of ["pre-push.sh", "require-verify.sh"]) {
    copyFileSync(join(import.meta.dir, script), join(source, ".claude/hooks", script));
  }

  edit("export {};\n");
  await git("init", "--quiet", "--template=", "--initial-branch=dev");
  await git("config", "user.email", "test@test.com");
  await git("config", "user.name", "Test");
  await git("config", "commit.gpgsign", "false");
  await git("add", ".");
  await git("commit", "--quiet", "-m", "base");
  await git("clone", "--quiet", "--bare", "--template=", source, join(root, "remote.git"));

  const templates = join(root, "templates");
  const hook = join(templates, "hooks/pre-push");

  mkdirSync(join(templates, "hooks"), { recursive: true });
  writeFileSync(hook, hookText());
  chmodSync(hook, 0o755);

  clone = join(root, "clone");
  await run(
    ["git", "clone", "--quiet", `--template=${templates}`, join(root, "remote.git"), clone],
    root,
  );
  await git("config", "user.email", "test@test.com");
  await git("config", "user.name", "Test");
  await git("config", "commit.gpgsign", "false");
  await git("switch", "--quiet", "-c", "work");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the pre-push hook of a project's thread", () => {
  test("lets a branch push that changes nothing the remote lacks", async () => {
    expect((await push()).code).toBe(0);
  });

  test("holds the push of an edit, then of its commit, and says what to do", async () => {
    edit("export const a = 1;\n");

    expect((await push()).code).toBe(1);

    await git("commit", "--quiet", "--all", "-m", "change");

    const { code, stderr } = await push();

    expect(code).toBe(1);
    expect(stderr).toContain("Run the verify skill on the change, down to its last step");
    expect(await git("ls-remote", "origin", "work")).toBe("");
  });

  test("holds it however often the push is tried again", async () => {
    edit("export const a = 1;\n");

    for (const _ of Array.from({ length: 5 })) expect((await push()).code).toBe(1);
  });

  test("lets it through once verify recorded that tree, and holds the next edit", async () => {
    edit("export const a = 1;\n");

    expect(await verified()).toEqual({ code: 0, stdout: "", stderr: "" });

    await git("commit", "--quiet", "--all", "-m", "change");

    expect((await push()).code).toBe(0);
    expect(await git("ls-remote", "origin", "work")).toContain(await git("rev-parse", "HEAD"));

    edit("export const a = 2;\n");

    expect((await push()).code).toBe(1);
  });

  test("sees an edit of the same size, in the second git last read the file", async () => {
    // The settings of a cloud session's git, which leave a file its size and the second of its date.
    await git("config", "core.checkStat", "minimal");
    await git("config", "core.trustctime", "false");

    const second = new Date("2026-01-01T00:00:00Z");
    const date = (path: string) => utimesSync(join(clone, path), second, second);

    edit("export const a = 1;\n");
    date("file.ts");
    await git("commit", "--quiet", "--all", "-m", "change");
    await verified();
    edit("export const a = 2;\n");
    date("file.ts");
    date(".git/index");

    expect((await push()).code).toBe(1);
  });

  test("takes no other skill for verify, where a hook records it", async () => {
    edit("export const a = 1;\n");
    await ran("pr");

    expect((await push()).code).toBe(1);

    await ran("verify");

    expect((await push()).code).toBe(0);
  });

  test("holds a worktree's push until verify ran in that worktree", async () => {
    const worktree = join(root, "worktree");

    await git("worktree", "add", "--quiet", "-b", "side", worktree);
    edit("export const side = 1;\n", worktree);
    await verified();

    expect((await push(worktree)).code).toBe(1);

    await verified(worktree);

    expect((await push(worktree)).code).toBe(0);
  });

  test("lets a branch older than the hook's script push", async () => {
    await git("rm", "--quiet", "-r", ".claude");
    await git("commit", "--quiet", "-m", "older");

    expect((await push()).code).toBe(0);
  });

  test("leaves alone a cloud session that reads the clone's settings, and one outside the cloud", async () => {
    edit("export const a = 1;\n");

    const worker = { ...THREAD, CLAUDE_CODE_PROJECTS_SESSION: undefined };
    const machine = { ...worker, CLAUDE_CODE_REMOTE: undefined };

    expect((await push(clone, worker)).code).toBe(0);
    expect((await push(clone, machine)).code).toBe(0);
  });
});
