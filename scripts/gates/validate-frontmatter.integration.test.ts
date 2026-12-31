import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

const GATE = join(import.meta.dir, "validate-frontmatter.ts");

let repo = "";

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "validate-frontmatter-"));
  await $`git init`.cwd(repo).quiet();
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

/** The gate, `--all`, on a repository whose one component is `path`. */
async function validate(path: string, source: string) {
  await Bun.write(join(repo, path), source);
  const result = await $`bun ${GATE} --all`.cwd(repo).nothrow().quiet();
  rmSync(join(repo, path));

  return { exitCode: result.exitCode, stdout: result.stdout.toString() };
}

const SKILL = "p/skills/s/SKILL.md";

const BODY = "\n```bash\nFOO=1 git push\n```\n";

test("a skill is held to its description, its rules and its example commands", async () => {
  const frontmatter = "---\ndescription: Pushes.\nallowed-tools:\n  - Write(//tmp/*)\n---\n";
  const { exitCode, stdout } = await validate(SKILL, `${frontmatter}${BODY}`);

  expect(exitCode).toBe(1);
  expect(stdout).toContain('no "Use when ..." clause');
  expect(stdout).toContain("allowed-tools `Write(//tmp/*)`");
  expect(stdout).toContain("Line 8: an environment assignment");
});

test("a skill only the user starts needs no Use when clause", async () => {
  const skill = "---\ndescription: Pushes.\ndisable-model-invocation: true\n---\n";

  expect((await validate(SKILL, skill)).exitCode).toBe(0);
});

test("a file a skill has Claude read is held to its pipes", async () => {
  const phase = "p/skills/s/audit.md";
  const text = "```\nrun `printf x \\\n  | a.ts`\n```\n";
  const wrong = await validate(phase, text);

  expect(wrong.exitCode).toBe(1);
  expect(wrong.stdout).toContain("Line 2: a pipe after a line break");
  expect((await validate(phase, "```\nrun `printf x |\n  a.ts`\n```\n")).exitCode).toBe(0);
  expect((await validate("p/hooks/notes.md", text)).exitCode).toBe(0);
});

test("a command is held to its allowed-tools alone", async () => {
  const command = "p/commands/c.md";

  expect((await validate(command, `---\ndescription: Pushes.\n---\n${BODY}`)).exitCode).toBe(0);

  const wrong = await validate(command, "---\nallowed-tools: Read, Grep(*:*)\n---\n");

  expect(wrong.exitCode).toBe(1);
  expect(wrong.stdout).toContain("allowed-tools `Grep(*:*)`");
});
