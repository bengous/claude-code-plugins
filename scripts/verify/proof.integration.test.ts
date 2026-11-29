import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "proof.ts");

const BUGGY =
  "export const sum = (xs: number[]) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b));\n";

const FIXED = "export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\n";

const TEST = [
  'import { expect, test } from "bun:test";',
  'import { sum } from "./sum.ts";',
  'test("an empty list sums to 0", () => {',
  "  expect(sum([])).toBe(0);",
  "});",
  "",
].join("\n");

let repo = "";

function git(...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });

  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

function write(path: string, text: string): void {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), text);
}

/** A test of `sum([])` that takes its expected value from `from`, a module the base lacks. */
function testImporting(from: string, sum = "./sum.ts"): string {
  return [
    'import { expect, test } from "bun:test";',
    `import { sum } from "${sum}";`,
    `import { empty } from "${from}";`,
    'test("an empty list sums to 0", () => {',
    "  expect(sum([])).toBe(empty);",
    "});",
    "",
  ].join("\n");
}

interface Ran {
  readonly code: number;
  readonly out: string;
}

function proof(...args: string[]): Ran {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
  });

  return { code: result.exitCode, out: `${result.stdout.toString()}${result.stderr.toString()}` };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "proof-"));
  git("init", "-q", "-b", "dev");
  // A CI runner carries no identity, and signing is on globally here.
  git("config", "user.name", "Proof test");
  git("config", "user.email", "proof@example.test");
  git("config", "commit.gpgsign", "false");
  write("sum.ts", BUGGY);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "fix");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("red-green", () => {
  test("a fix with its new test: red on the base, green on the change", () => {
    write("sum.ts", FIXED);
    write("sum.test.ts", TEST);

    const { code, out } = proof("red-green", "--base", "dev", "sum.test.ts");

    expect(out).toContain("$ bun test ./sum.test.ts");
    expect(out).toMatch(/^base [0-9a-f]{7} \(merge-base with dev\): exit 1, 0 pass, 1 fail$/mu);
    expect(out).toContain("(fail) an empty list sums to 0");
    expect(out).toContain("change (the working tree): exit 0, 1 pass, 0 fail");
    expect(out).toEndWith("red on the base, green on the change\n");
    expect(code).toBe(0);
  });

  test("a test the base passes already proves nothing", () => {
    write("sum.test.ts", TEST.replace("sum([])).toBe(0)", "sum([2])).toBe(2)"));

    const { code, out } = proof("red-green", "--base", "dev", "sum.test.ts");

    expect(out).toContain("green on the base: the test proves nothing new");
    expect(code).toBe(1);
  });

  test("a new helper the test imports is copied with it, so the base is red for the bug", () => {
    write("sum.ts", FIXED);
    write("sum.test.ts", testImporting("./helper.ts"));
    write("helper.ts", "export const empty = 0;\n");

    const alone = proof("red-green", "--base", "dev", "sum.test.ts");
    const { code, out } = proof("red-green", "--base", "dev", "sum.test.ts", "helper.ts");

    expect(alone.out).toContain("error: Cannot find module './helper.ts'");
    expect(out).not.toContain("Cannot find module");
    expect(out).toContain("(fail) an empty list sums to 0");
    expect(out).toEndWith("red on the base, green on the change\n");
    expect(code).toBe(0);
  });

  test("a directory is copied file by file", () => {
    write("sum.ts", FIXED);
    write("sum.test.ts", testImporting("./fixtures/cases.ts"));
    write("fixtures/cases.ts", "export const empty = 0;\n");

    const { code, out } = proof("red-green", "--base", "dev", "sum.test.ts", "fixtures");

    expect(out).not.toContain("Cannot find module");
    expect(out).toEndWith("red on the base, green on the change\n");
    expect(code).toBe(0);
  });

  test("a new directory's node_modules is linked into the base", () => {
    write(".gitignore", "node_modules/\n");
    write("sum.ts", FIXED);
    write("newplug/a.test.ts", testImporting("dep", "../sum.ts"));
    write("newplug/node_modules/dep/package.json", '{ "name": "dep", "main": "index.ts" }\n');
    write("newplug/node_modules/dep/index.ts", "export const empty = 0;\n");

    const { code, out } = proof("red-green", "--base", "dev", "newplug/a.test.ts");

    expect(out).not.toContain("Cannot find");
    expect(out).toContain("(fail) an empty list sums to 0");
    expect(out).toContain("change (the working tree): exit 0, 1 pass, 0 fail");
    expect(code).toBe(0);
  });

  test("-t runs the named test alone, on both sides", () => {
    write("sum.ts", FIXED);
    write("sum.test.ts", `${TEST}test("red everywhere", () => {\n  expect(1).toBe(2);\n});\n`);

    const { code, out } = proof("red-green", "--base", "dev", "-t", "an empty list", "sum.test.ts");

    expect(out).toContain("$ bun test -t 'an empty list' ./sum.test.ts");
    expect(out).toMatch(/^base [0-9a-f]{7} \(merge-base with dev\): exit 1, 0 pass, 1 fail$/mu);
    expect(out).toContain("change (the working tree): exit 0, 1 pass, 0 fail");
    expect(code).toBe(0);
  });

  test("a path missing from the working tree is a usage error", () => {
    const { code, out } = proof("red-green", "--base", "dev", "none.test.ts");

    expect(out).toContain("proof: not in the working tree: none.test.ts");
    expect(code).toBe(2);
  });
});

describe("assertions", () => {
  test("names the assertion an edit loosened", () => {
    write("sum.test.ts", TEST);
    git("add", "-A");
    git("commit", "-q", "-m", "test");
    git("checkout", "-q", "-b", "edit");
    write("sum.test.ts", TEST.replace("toBe(0)", "toBeNaN()"));
    // A user's config that would name the files c/ and w/.
    git("config", "diff.mnemonicPrefix", "true");

    const { code, out } = proof("assertions", "--base", "fix");

    expect(out).toBe(
      [
        "sum.test.ts",
        "  - 4: expect(sum([])).toBe(0);",
        "  + 4: expect(sum([])).toBeNaN();",
        "1 lines of existing tests removed or changed: name each assertion among them in the pull request",
        "",
      ].join("\n"),
    );
    expect(code).toBe(0);
  });

  test("a new test file changes no existing test", () => {
    write("sum.test.ts", TEST);
    git("add", "-A");
    git("commit", "-q", "-m", "new test");

    expect(proof("assertions", "--base", "dev").out).toBe(
      "no line of an existing test removed or changed\n",
    );
  });

  test("a base git cannot resolve", () => {
    const { code, out } = proof("assertions", "--base", "nowhere");

    expect(out).toContain("proof: no merge-base with nowhere");
    expect(code).toBe(2);
  });
});
