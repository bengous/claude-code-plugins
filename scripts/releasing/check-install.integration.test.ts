import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { gitReadSync } from "../../tools/platform/git.ts";
import { pluginDirAt } from "../lib/plugin-sources.ts";
import { checkInstall } from "./check-install.ts";

const SCRIPT = join(import.meta.dir, "check-install.ts");

/** `released` stands for the checkout of `main`, `served` for the marketplace a user adds. */
let root: string;

function write(path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A marketplace under `dir`: its catalog, and each plugin of `versions` at its version. */
function marketplace(dir: string, versions: Readonly<Record<string, string>>) {
  const names = Object.keys(versions);

  write(
    `${dir}/.claude-plugin/marketplace.json`,
    JSON.stringify({
      name: "m",
      owner: { name: "o" },
      plugins: names.map((name) => ({ name, source: `./${name}` })),
    }),
  );

  for (const [name, version] of Object.entries(versions)) {
    write(`${dir}/${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, version }));
  }
}

function released(versions: Readonly<Record<string, string>>) {
  marketplace("released", versions);

  const repo = join(root, "released");

  gitReadSync(["init", "-q", repo]);
  // Signing is on globally on the owner's machine.
  gitReadSync(["-C", repo, "config", "commit.gpgsign", "false"]);
  gitReadSync(["-C", repo, "add", "-A"]);
  gitReadSync([
    "-C",
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-qm",
    "release",
  ]);
}

function check() {
  const repo = pluginDirAt(join(root, "released"));

  if (repo === null) throw new Error("no released checkout");

  return checkInstall(repo, join(root, "served"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-install-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("every plugin a user installs is at the version published", () => {
  released({ atlas: "0.2.0", todos: "1.1.0" });
  marketplace("served", { atlas: "0.2.0", todos: "1.1.0" });

  expect(check()).toEqual({ right: ["atlas@0.2.0", "todos@1.1.0"], wrong: [] });
});

test("a plugin at another version, and one that does not install, are named beside the right ones", () => {
  released({ atlas: "0.2.0", griller: "0.1.0", todos: "1.1.0" });
  marketplace("served", { atlas: "0.1.0", todos: "1.1.0" });

  const { right, wrong } = check();

  expect(right).toEqual(["todos@1.1.0"]);
  expect(wrong).toHaveLength(2);
  expect(wrong[0]).toBe("atlas installs at 0.1.0, and 0.2.0 was published");
  expect(wrong[1]).toStartWith("griller does not install: ");
  expect(wrong[1]).toContain('"griller" not found');
});

test("a marketplace no user can add is one error, not one per plugin", () => {
  released({ atlas: "0.2.0", todos: "1.1.0" });

  expect(check).toThrow("no user can add");
});

test("the command fails on a wrong version, and says what to do", () => {
  released({ atlas: "0.2.0" });
  marketplace("served", { atlas: "0.1.0" });

  const { exitCode, stdout } = Bun.spawnSync([process.execPath, SCRIPT, join(root, "served")], {
    cwd: join(root, "released"),
  });

  expect(exitCode).toBe(1);

  expect(stdout.toString().split("\n")).toEqual([
    "::error::atlas installs at 0.1.0, and 0.2.0 was published",
    expect.stringContaining("Re-run this job alone first"),
    "",
  ]);
});
