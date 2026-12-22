import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { TempRepo } from "../test-support.ts";
import {
  createTempRepo,
  removeTempRepo,
  scrubGitEnv,
  writeConfig,
  writeRepoFile,
} from "../test-support.ts";

let temp: TempRepo;

const manifest: { hooks: { PostToolUse: [{ hooks: [{ command: string }] }] } } = JSON.parse(
  readFileSync(path.join(import.meta.dir, "hooks.json"), "utf8"),
);

beforeEach(() => {
  scrubGitEnv();
  temp = createTempRepo();
  mkdirSync(path.join(temp.repo, "with space", "deep"), { recursive: true });
  writeRepoFile(temp.dir, "bin/bun", '#!/bin/sh\necho "$@"\n');
  chmodSync(path.join(temp.dir, "bin", "bun"), 0o755);
});

afterEach(() => {
  removeTempRepo(temp);
});

/** What a fake `bun` was started with by the wired command, run from a subdirectory of the checkout. */
function postBash(): string {
  const [{ hooks }] = manifest.hooks.PostToolUse;

  const ran = Bun.spawnSync(["sh", "-c", hooks[0].command], {
    cwd: path.join(temp.repo, "with space", "deep"),
    env: {
      ...process.env,
      PATH: `${path.join(temp.dir, "bin")}${path.delimiter}${process.env["PATH"] ?? ""}`,
      CLAUDE_PLUGIN_ROOT: "/plugin",
    },
  });

  expect(ran.exitCode).toBe(0);

  return ran.stdout.toString();
}

describe("hooks/hooks.json: PostToolUse post-bash", () => {
  test("starts nothing where no directory above holds the kit's config", () => {
    expect(postBash()).toBe("");
  });

  test("starts the kit in a subdirectory of a checkout that holds it", () => {
    writeConfig(temp.repo, "{}");

    expect(postBash()).toBe("/plugin/agent-hooks.ts post-bash\n");
  });
});
