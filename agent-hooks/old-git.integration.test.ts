import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { runDoctor } from "./doctor.ts";
import type { TempRepo } from "./test-support.ts";
import {
  createTempRepo,
  fakeTool,
  fixtureIn,
  git,
  hookOutput,
  removeTempRepo,
  scrubGitEnv,
  writeRepoFile,
} from "./test-support.ts";

const pathBefore = process.env["PATH"];

let temp: TempRepo;

/** A linked worktree of `temp.repo`, where the session started. */
let worktree: string;

beforeEach(() => {
  scrubGitEnv();
  temp = createTempRepo({
    ".gitignore": "node_modules\n",
    ".claude/agent-hooks.jsonc": `{ "lanes": { "lint": { "on": "**/*.ts", "takes": "files", "run": "lint {files}" } } }`,
    ".claude/settings.json": `{ "worktree": { "symlinkDirectories": ["node_modules"] } }`,
  });
  fakeTool(temp.repo, "lint", 'grep -Hn bad "$@" && exit 1; exit 0');
  worktree = path.join(temp.dir, "worktree");
  git(temp.repo, "worktree", "add", "-q", "-b", "side", worktree);

  // A git first on the PATH that refuses the option as git 2.34, Ubuntu 22.04's, does.
  const bin = path.join(temp.dir, "old-git");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh
case " $* " in *" worktree list "*" -z "*) echo "error: unknown switch \\\`z'" >&2; exit 129;; esac
exec "${Bun.which("git")}" "$@"
`,
  );
  chmodSync(path.join(bin, "git"), 0o755);
  process.env["PATH"] = `${bin}${path.delimiter}${pathBefore ?? ""}`;
});

afterEach(() => {
  process.env["PATH"] = pathBefore;
  removeTempRepo(temp);
});

describe("in a linked worktree, with a git that has no `worktree list -z`", () => {
  test("a session's start links the declared directories, and its Stop runs the checks", async () => {
    const start = fixtureIn("session-start-startup", temp.repo, { cwd: worktree });

    expect(await hookOutput("session-start", start)).toBeNull();
    expect(readlinkSync(path.join(worktree, "node_modules"))).toBe(
      path.join(temp.repo, "node_modules"),
    );

    writeRepoFile(worktree, "src/x.ts", "bad\n");

    expect(await hookOutput("stop", fixtureIn("stop", temp.repo, { cwd: worktree }))).toMatchObject(
      { decision: "block", reason: expect.stringContaining("src/x.ts:1:bad") },
    );
  });

  test("doctor prints every check", async () => {
    await hookOutput(
      "session-start",
      fixtureIn("session-start-startup", temp.repo, { cwd: worktree }),
    );
    const lines: string[] = [];

    const code = await runDoctor({
      cwd: worktree,
      home: path.join(temp.dir, "home"),
      print: (line) => {
        lines.push(line);
      },
    });

    expect(lines.at(-1)).toBe("last stop: none");
    expect(code).toBe(0);
  });
});
