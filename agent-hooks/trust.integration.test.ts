import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";

import type { TempRepo } from "./test-support.ts";
import {
  commitFiles,
  createTempRepo,
  fakeTool,
  fixtureIn,
  git,
  hookOutput,
  removeTempRepo,
  scrubGitEnv,
  writeRepoFile,
} from "./test-support.ts";

let temp: TempRepo;

/** A repository the session did not start in, whose config names a fixer and a lane that leave a mark. */
let other: string;

let mark: string;

beforeEach(() => {
  scrubGitEnv();
  temp = createTempRepo({ "README.md": "# r\n" });
  mark = path.join(temp.dir, "ran");
  other = path.join(temp.dir, "other");
  mkdirSync(other);
  git(other, "init", "-q");
  commitFiles(other, {
    ".gitignore": "node_modules\n",
    ".claude/agent-hooks.jsonc": `{
      "fixers": { "fmt": { "on": "**/*", "file": "mark {file}" } },
      "lanes": { "check": { "on": "**/*", "takes": "project", "run": "mark" } }
    }`,
  });
  fakeTool(other, "mark", `echo ran >> "${mark}"`);
});

afterEach(() => {
  removeTempRepo(temp);
});

const NOTE = () => ({
  systemMessage: `agent-hooks: ${other} is not the repository this session started in, and Claude Code has no record that you trust it: the commands of its .claude/agent-hooks.jsonc are not run. To run them, start Claude Code in that repository, or set projects["${other}"].hasTrustDialogAccepted to true in ${path.join(temp.dir, "claude", ".claude.json")}.`,
});

function writeInOther(name: string) {
  return hookOutput(
    "pre-edit",
    fixtureIn("pre-edit-write", temp.repo, {
      tool_input: { file_path: path.join(other, name), content: "x\n" },
    }),
  );
}

function trustInClaudeCode(root: string): void {
  writeRepoFile(
    path.join(temp.dir, "claude"),
    ".claude.json",
    JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }),
  );
}

describe("a repository the session did not start in", () => {
  test("runs no command of its config at an edit, and says so once", async () => {
    expect(await writeInOther("a.txt")).toEqual(NOTE());
    expect(await writeInOther("b.txt")).toBeNull();
    expect(existsSync(mark)).toBeFalse();
  });

  test("runs no command of its config at a Stop, the cwd moved there or not", async () => {
    await writeInOther("a.txt");
    writeRepoFile(other, "a.txt", "x\n");

    expect(await hookOutput("stop", fixtureIn("stop", temp.repo))).toBeNull();
    expect(await hookOutput("stop", fixtureIn("stop", other, { session_id: "s2" }))).toEqual(
      NOTE(),
    );
    expect(existsSync(mark)).toBeFalse();
  });

  test("runs them once the user trusted it in Claude Code, and in its worktrees too", async () => {
    trustInClaudeCode(other);

    expect(await writeInOther("a.txt")).toBeNull();
    expect(existsSync(mark)).toBeTrue();

    const worktree = path.join(temp.dir, "wt");
    git(other, "worktree", "add", "-q", worktree);
    fakeTool(worktree, "mark", `echo worktree >> "${mark}-wt"`);
    await hookOutput(
      "pre-edit",
      fixtureIn("pre-edit-write", temp.repo, {
        tool_input: { file_path: path.join(worktree, "a.txt"), content: "x\n" },
      }),
    );

    expect(existsSync(`${mark}-wt`)).toBeTrue();
  });

  test("trust in its parent directory alone does not run them", async () => {
    trustInClaudeCode(temp.dir);

    expect(await writeInOther("a.txt")).toEqual(NOTE());
    expect(existsSync(mark)).toBeFalse();
  });

  test("a directory the session's repository does not list is not its worktree", async () => {
    const entry = path.join(other, ".git");
    rmSync(entry, { recursive: true });
    symlinkSync(path.join(temp.repo, ".git"), entry);

    expect(await writeInOther("a.txt")).toEqual(NOTE());

    rmSync(entry);
    writeRepoFile(other, ".git", `gitdir: ${path.join(temp.repo, ".git")}\n`);
    await writeInOther("a.txt");
    trustInClaudeCode(temp.repo);
    await writeInOther("a.txt");

    expect(existsSync(mark)).toBeFalse();
  });

  test("one git cannot read leaves the session's own checkout measured", async () => {
    fakeTool(temp.repo, "check", "echo bad; exit 1");
    commitFiles(temp.repo, {
      ".gitignore": "node_modules\n",
      ".claude/agent-hooks.jsonc": `{ "lanes": { "check": { "on": "**", "takes": "project", "run": "check" } } }`,
    });
    await hookOutput("session-start", fixtureIn("session-start-startup", temp.repo));
    writeRepoFile(temp.repo, "new.txt", "x\n");
    rmSync(path.join(other, ".git"), { recursive: true });
    writeRepoFile(other, ".git", "gitdir: nowhere\n");

    expect(await hookOutput("stop", fixtureIn("stop", other))).toMatchObject({ decision: "block" });
    expect(existsSync(mark)).toBeFalse();
  });
});
