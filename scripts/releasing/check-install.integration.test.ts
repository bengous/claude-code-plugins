import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkInstall } from "./check-install.ts";

const SCRIPT = join(import.meta.dir, "check-install.ts");

/** A marketplace of two plugins, `guard` with a hook and `notes` with none, which the real `claude` installs. */
let root: string;

function write(path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function hooks(type: string): string {
  return JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type, command: "true" }] }] },
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-install-test-"));

  const names = ["guard", "notes"];

  write(
    ".claude-plugin/marketplace.json",
    JSON.stringify({
      name: "m",
      owner: { name: "o" },
      plugins: names.map((name) => ({ name, source: `./${name}` })),
    }),
  );

  for (const name of names) {
    write(`${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, version: "1.0.0" }));
  }

  write("guard/hooks/hooks.json", hooks("command"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("plugins that install and load leave nothing to say", async () => {
  expect(await checkInstall(root)).toEqual({ plugins: 2, wrong: [] });
});

test.each([
  ["a hooks.json that is not JSON", "guard/hooks/hooks.json", "{", "guard@m does not load: "],
  ["an unknown hook type", "guard/hooks/hooks.json", hooks("nope"), "guard@m does not load: "],
  [
    "a plugin.json that is not JSON",
    "guard/.claude-plugin/plugin.json",
    "{",
    "guard does not install: ",
  ],
])("%s is the one plugin named", async (_case, path, content, says) => {
  write(path, content);

  const { wrong } = await checkInstall(root);

  expect(wrong).toHaveLength(1);
  expect(wrong[0]).toStartWith(says);
  expect(wrong[0]?.length).toBeGreaterThan(says.length);
});

test("the command fails on a broken plugin, which stops the release", () => {
  write("guard/hooks/hooks.json", "{");

  const { exitCode, stdout } = Bun.spawnSync([process.execPath, SCRIPT], { cwd: root });

  expect(exitCode).toBe(1);
  expect(stdout.toString()).toContain("::error::guard@m does not load: ");
  expect(stdout.toString()).toContain("Nothing was published");
});
