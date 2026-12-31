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

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });

  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);

  return result.stdout.toString();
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
  readonly code: number | null;
  readonly out: string;
}

function proof(...args: string[]): Ran {
  return proofWith({}, ...args);
}

function proofWith(env: Record<string, string>, ...args: string[]): Ran {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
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

  test("a directory is copied file by file: tracked, untracked, never ignored", () => {
    write(".gitignore", "fixtures/ignored.ts\n");
    write("fixtures/cases.ts", "export const empty = 0;\n");
    write("fixtures/gone.ts", "export {};\n");
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    rmSync(join(repo, "fixtures/gone.ts"));
    write("fixtures/more.ts", "export const none: number[] = [];\n");
    write("fixtures/ignored.ts", "export {};\n");
    write("sum.ts", FIXED);

    write(
      "sum.test.ts",
      [
        'import { existsSync } from "node:fs";',
        'import { join } from "node:path";',
        'import { expect, test } from "bun:test";',
        'import { sum } from "./sum.ts";',
        'import { empty } from "./fixtures/cases.ts";',
        'import { none } from "./fixtures/more.ts";',
        'test("an empty list sums to 0", () => {',
        "  expect(sum(none)).toBe(empty);",
        "});",
        // The working tree has both; a base the ignored file reached would have it with no .git.
        'test("the ignored file stays where git is", () => {',
        "  const here = (path: string) => existsSync(join(import.meta.dir, path));",
        '  expect(here("fixtures/ignored.ts")).toBe(here(".git"));',
        "});",
        "",
      ].join("\n"),
    );

    const { code, out } = proof("red-green", "--base", "dev", "sum.test.ts", "fixtures");

    expect(out).not.toContain("Cannot find module");
    expect(out).toMatch(/^base [0-9a-f]{7} \(merge-base with dev\): exit 1, 1 pass, 1 fail$/mu);
    expect(out).toContain("(fail) an empty list sums to 0");
    expect(out).toContain("change (the working tree): exit 0, 2 pass, 0 fail");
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

  test("a node_modules the base holds already is kept", () => {
    write("node_modules/dep/package.json", '{ "name": "dep", "main": "index.ts" }\n');
    write("node_modules/dep/index.ts", "export const empty = 0;\n");
    // A global excludes file may ignore node_modules: the base holds it all the same.
    git("add", "-f", "node_modules");
    git("commit", "-q", "-m", "vendored dep");
    write("sum.ts", FIXED);
    write("sum.test.ts", testImporting("dep"));

    // The base is this branch, whose commit holds node_modules.
    const { code, out } = proof("red-green", "--base", "fix", "sum.test.ts");

    expect(out).toContain("(fail) an empty list sums to 0");
    expect(out).toEndWith("red on the base, green on the change\n");
    expect(code).toBe(0);
  });

  test("a FORCE_COLOR of the caller leaves the counts readable", () => {
    write("sum.ts", FIXED);
    write("sum.test.ts", TEST);

    const { code, out } = proofWith(
      { FORCE_COLOR: "1" },
      "red-green",
      "--base",
      "dev",
      "sum.test.ts",
    );

    expect(out).toMatch(/^base [0-9a-f]{7} \(merge-base with dev\): exit 1, 0 pass, 1 fail$/mu);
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
    // A user's config that would name the files c/ and w/, colour the lines, or hand the diff to a tool.
    git("config", "diff.mnemonicPrefix", "true");
    git("config", "color.diff", "always");
    git("config", "diff.external", "true");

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

  test("names only the test files given", () => {
    write("sum.test.ts", TEST);
    write("other.test.ts", TEST);
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    write("sum.test.ts", TEST.replace("toBe(0)", "toBeNaN()"));
    write("other.test.ts", TEST.replace("toBe(0)", "toBe(1)"));

    const { out } = proof("assertions", "--base", "fix", "other.test.ts");

    expect(out).toContain("other.test.ts");
    expect(out).not.toContain("sum.test.ts");
  });

  test("a renamed test is read as the lines it changed, not as a file removed", () => {
    write("sum.test.ts", TEST);
    git("add", "-A");
    git("commit", "-q", "-m", "test");
    git("mv", "sum.test.ts", "total.test.ts");
    // A user's config that turns rename detection off.
    git("config", "diff.renames", "false");

    expect(proof("assertions", "--base", "fix").out).toBe(
      "no line of an existing test removed or changed\n",
    );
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

function lines(count: number): string {
  return "export {};\n".repeat(count);
}

function reader(): string {
  return proof("reader", "--base", "dev").out;
}

describe("reader", () => {
  test("past 20 added lines, committed or not, the prompt names the change by its base and its directory", () => {
    write("a.ts", lines(20));
    git("add", "-A");
    git("commit", "-q", "-m", "20 lines");

    expect(reader()).toBe("no reader due: 20 lines added outside tests, 20 or fewer\n");

    // No line break at the end: git counts the line all the same.
    write("b.ts", "export {};");

    const root = git("rev-parse", "--show-toplevel").trim();

    expect(reader()).toContain(
      `\`git diff --merge-base dev\` and \`git status\` show in \`${root}\``,
    );
    expect(git("status", "--porcelain")).toBe("?? b.ts\n");
  });

  test("tests and documentation count for nothing, a text a session follows does", () => {
    write("a.test.ts", lines(30));
    write("docs/a.md", lines(30));

    expect(reader()).toBe("no reader due: 0 lines added outside tests, 20 or fewer\n");

    write("skills/a/SKILL.md", lines(7));
    write("CLAUDE.md", lines(7));
    write(".github/factory/worker.md", lines(7));

    expect(reader()).toContain("You did not write the change");
  });

  test("once per branch, a merge of the base included, and again for the next change on its name", () => {
    const already = "no reader due: this branch had one already\n";

    write("a.ts", lines(21));

    expect(reader()).toContain("You did not write the change");

    write("b.ts", lines(21));

    expect(reader()).toBe(already);

    git("checkout", "-q", "-b", "other");

    expect(reader()).toContain("You did not write the change");

    git("checkout", "-q", "fix");

    expect(reader()).toBe(already);

    git("add", "-A");
    git("commit", "-q", "-m", "the change");
    git("checkout", "-q", "dev");
    write("elsewhere.ts", lines(1));
    git("add", "-A");
    git("commit", "-q", "-m", "another change lands");
    git("checkout", "-q", "fix");
    git("merge", "-q", "--no-edit", "dev");

    expect(reader()).toBe(already);

    // It lands squashed, and the next change takes the name from there.
    git("checkout", "-q", "dev");
    git("merge", "-q", "--squash", "fix");
    git("commit", "-q", "-m", "the change lands");
    git("checkout", "-q", "-B", "fix");
    write("c.ts", lines(21));

    expect(reader()).toContain("You did not write the change");
  });
});
