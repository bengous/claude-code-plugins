import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { $ } from "bun";

const SCRIPT = join(import.meta.dir, "check-cited-paths.ts");

let base = "";

let count = 0;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "check-cited-paths-"));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  count += 1;
  const root = join(base, `repo-${count}`);
  mkdirSync(root);

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  return root;
}

async function probe(root: string, ...args: string[]) {
  const { stdout, stderr, exitCode } = await $`bun ${SCRIPT} ${root} ${args}`.quiet().nothrow();

  return { out: stdout.toString(), err: stderr.toString(), exitCode };
}

describe("citations", () => {
  test("a missing path is listed with its line, a present one is not", async () => {
    const root = repo({
      "src/a.ts": "// see src/b.ts\n// see src/gone.ts\n",
      "src/b.ts": "export {};\n",
    });

    const { out, exitCode } = await probe(root);

    expect(out).toContain("2 paths cited in comments, 1 not found.");
    expect(out).toContain('src/a.ts:2 — cites "src/gone.ts" — not found');
    expect(exitCode).toBe(0);
  });

  test.each([["}"], ["]"], ["foo"], ['"x"'], ["i++"]])(
    "a missing path is listed from a block comment glued to %s",
    async (code) => {
      const root = repo({ "a.ts": `\n\n\n${code}/* see src/gone.ts\n   don't **/\nb = 1;\n` });

      expect((await probe(root)).out).toContain('a.ts:4 — cites "src/gone.ts" — not found');
      expect((await probe(root, "--count")).out).toBe("a.ts\t2\n\n2 comment lines total.\n");
    },
  );

  test("a path cited from the root with a leading slash resolves", async () => {
    const root = repo({ "src/a.ts": "// see /src/b.ts\n", "src/b.ts": "export {};\n" });

    expect((await probe(root)).out).toContain("1 paths cited in comments, 0 not found.");
  });

  test("--root takes a path relative to the repo, or an absolute one", async () => {
    const root = repo({ "a/b/c/d/e/deep.ts": "export {};\n", "z/x.ts": "// see e/deep.ts\n" });

    expect((await probe(root)).out).toContain("1 not found.");
    expect((await probe(root, "--root", "a/b/c/d")).out).toContain("0 not found.");
    expect((await probe(root, "--root", join(root, "a/b/c/d"))).out).toContain("0 not found.");
  });

  test("a file given as the root is refused in one line", async () => {
    const root = repo({ "a.ts": "// hi\n" });
    const { err, exitCode } = await probe(join(root, "a.ts"));

    expect(err).toBe(
      `Error: ${join(root, "a.ts")} is not a directory: pass the repository's root\n`,
    );

    expect(exitCode).toBe(2);
  });
});

describe("--count", () => {
  test("block and line comments are counted, wherever code lets one open", async () => {
    const root = repo({
      "a.ts": [
        "/* one",
        "   two */",
        "// three",
        "const a = 1; // four",
        "const b = 2;/* five */",
        "call(/* six",
        "  seven */ 1);",
        "const c = 3;",
      ].join("\n"),
    });

    expect((await probe(root, "--count")).out).toBe("a.ts\t7\n\n7 comment lines total.\n");
  });

  test.each([
    ["a regex", "a.ts", "const r = /^\\/*$/;"],
    ["a template over several lines", "a.ts", "const t = `\nsrc/*.ts\n`;"],
    ["a string in a Vue file", "a.vue", "const m = glob('./modules/*.ts')"],
    ["two globs in a Vue file", "a.vue", "const m = glob(['./a/*.ts', '**/b.ts'])"],
    ["a glob of any depth", "a.ts", "const t = `\ntest/**/*.ts\n`;"],
    ["a glob ahead of a **/ one", "a.ts", "const t = `\nsrc/*.ts\n`;\nconst g = '**/*.ts';"],
  ])("a /* inside %s opens no comment", async (_case, name, source) => {
    const root = repo({ [name]: `${source}\nconst b = 1;\nconst c = 2;\n` });

    expect((await probe(root, "--count")).out).toBe("\n0 comment lines total.\n");
  });

  test("a glob before a comment does not reach it", async () => {
    const root = repo({ "a.ts": "const t = `\nsrc/*\n`;\nconst b = 1;\n/* one */\n" });

    expect((await probe(root, "--count")).out).toBe("a.ts\t1\n\n1 comment lines total.\n");
  });

  test("links to a parent directory are not followed, a link out of the repo is, once", async () => {
    const outside = repo({ "lib.ts": "// shared\n" });
    const root = repo({ "a.ts": "// hi\n", "docs/b.ts": "// there\n" });
    symlinkSync("..", join(root, "docs/latest"));
    symlinkSync("..", join(root, "docs/stable"));
    symlinkSync(outside, join(root, "shared"));
    symlinkSync(outside, join(root, "vendored"));

    expect((await probe(root, "--count")).out).toContain("\n3 comment lines total.\n");
  });
});
