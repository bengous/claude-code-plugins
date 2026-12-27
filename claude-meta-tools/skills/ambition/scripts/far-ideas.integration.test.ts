import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { type RunResult, run } from "../../../lib/platform/process.ts";

const SCRIPT = join(import.meta.dir, "far-ideas.ts");

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function emptyBin(): string {
  const bin = mkdtempSync(join(tmpdir(), "far-ideas-bin-"));
  scratch.push(bin);

  return bin;
}

/** A directory whose `claude` runs `script`. */
function binWith(script: string): string {
  const bin = emptyBin();
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "claude"), 0o755);

  return bin;
}

function farIdeasOn(path: string, brief: string, ...args: string[]): Promise<RunResult> {
  return run([process.execPath, SCRIPT, ...args], { env: { PATH: path }, stdin: brief });
}

function farIdeasWith(claude: string, brief: string, ...args: string[]): Promise<RunResult> {
  const path = `${binWith(claude)}${delimiter}${process.env["PATH"] ?? ""}`;

  return farIdeasOn(path, brief, ...args);
}

function takenFile(stdout: string): string {
  const file = /^Ideas kept in: (.+)$/mu.exec(stdout)?.[1];

  if (file === undefined) throw new Error(`no file named in: ${stdout}`);
  scratch.push(dirname(file));

  return file;
}

const ANSWERS = `cat > /dev/null; echo "an idea"`;

test("prints the ideas and names the file a later run goes on from", async () => {
  const first = await farIdeasWith(ANSWERS, "a release system");

  if (first.kind !== "exited") throw new Error(first.kind);
  const file = takenFile(first.stdout);

  expect(first.code).toBe(0);
  expect(readFileSync(file, "utf8").match(/an idea/gu)).toHaveLength(3);

  const next = await farIdeasWith(ANSWERS, "a release system", "--taken", file);

  expect(next).toMatchObject({ kind: "exited", code: 0 });
  expect(readFileSync(file, "utf8").match(/an idea/gu)).toHaveLength(6);
});

test("starts claude with nothing of the conversation, the project or the user's setup", async () => {
  const bin = binWith(`printf '%s\\n' "$@" > "$0.args"; pwd -P > "$0.cwd"; ${ANSWERS}`);
  const path = `${bin}${delimiter}${process.env["PATH"] ?? ""}`;

  const result = await farIdeasOn(path, "a release system");

  if (result.kind !== "exited") throw new Error(result.kind);
  takenFile(result.stdout);
  const args = readFileSync(join(bin, "claude.args"), "utf8").split("\n");

  expect(args[0]).toBe("-p");
  expect(args).toContain("--safe-mode");
  expect(args).toContain("--no-session-persistence");
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args[args.indexOf("--system-prompt") + 1]).toBe("Answer in the language of the want.");
  expect(readFileSync(join(bin, "claude.cwd"), "utf8").trim()).toBe(realpathSync(tmpdir()));
});

test("says that claude is missing when the PATH holds none", async () => {
  const result = await farIdeasOn(emptyBin(), "a release system");

  if (result.kind !== "exited") throw new Error(result.kind);
  takenFile(result.stdout);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("far-ideas: claude is not on the PATH");
});

test.each([
  ["an empty brief", "cat", "", "far-ideas: no brief on stdin"],
  [
    "a claude that fails",
    "echo 'not signed in' >&2; exit 1",
    "a want",
    "claude exited 1: not signed in",
  ],
  ["a claude that answers nothing", "cat > /dev/null", "a want", "claude exited 0: no answer"],
])("refuses %s, and says why", async (_, claude, brief, message) => {
  const result = await farIdeasWith(claude, brief);

  expect(result).toMatchObject({ kind: "exited", code: 1 });

  if (result.kind !== "exited") return;

  expect(result.stderr).toContain(message);

  if (result.stdout !== "") takenFile(result.stdout);
});
