import { describe, expect, test } from "bun:test";

import { assertionLinesOf, assertionReport, parseArgs, testRunOf, verdictOf } from "./proof.ts";

describe("parseArgs", () => {
  test("red-green takes a base, a pattern and the paths, and strips a leading ./", () => {
    expect(
      parseArgs(["red-green", "--base", "main", "-t", "empty", "./a.test.ts", "b.ts"]),
    ).toEqual({
      command: "red-green",
      base: "main",
      pattern: "empty",
      paths: ["a.test.ts", "b.ts"],
    });
  });

  test("the base is origin/dev unless named", () => {
    expect(parseArgs(["assertions"])).toEqual({
      command: "assertions",
      base: "origin/dev",
      pattern: null,
      paths: [],
    });
  });

  test("refuses what the usage does not have", () => {
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(["run", "a.test.ts"])).toBeNull();
    // red-green needs a test file to run.
    expect(parseArgs(["red-green"])).toBeNull();
    expect(parseArgs(["red-green", "helper.ts"])).toBeNull();
    expect(parseArgs(["red-green", "--base"])).toBeNull();
    expect(parseArgs(["red-green", "--base", "-t", "x", "a.test.ts"])).toBeNull();
    expect(parseArgs(["red-green", "--watch", "a.test.ts"])).toBeNull();
    expect(parseArgs(["assertions", "-t", "x"])).toBeNull();
  });
});

describe("testRunOf", () => {
  test("reads the counts and the failure lines of bun test", () => {
    const output = [
      "a.test.ts:",
      "(pass) sums",
      "(fail) an empty list sums to 0 [0.31ms]",
      "error: expect(received).toBe(expected)",
      "",
      " 1 pass",
      " 1 fail",
      "Ran 2 tests across 1 file.",
    ].join("\n");

    expect(testRunOf(1, output)).toEqual({
      code: 1,
      pass: 1,
      fail: 1,
      failures: [
        "(fail) an empty list sums to 0 [0.31ms]",
        "error: expect(received).toBe(expected)",
      ],
    });
  });

  test("a run with no summary counts nothing", () => {
    expect(testRunOf(1, "error: Cannot find module './sum.ts'")).toEqual({
      code: 1,
      pass: 0,
      fail: 0,
      failures: ["error: Cannot find module './sum.ts'"],
    });
  });
});

describe("verdictOf", () => {
  const red = { code: 1, pass: 0, fail: 1, failures: [] };
  const green = { code: 0, pass: 1, fail: 0, failures: [] };

  test("red then green is the proof", () => {
    expect(verdictOf(red, green)).toEqual({
      ok: true,
      line: "red on the base, green on the change",
    });
  });

  test("green on the base proves nothing, red on the change is no fix", () => {
    expect(verdictOf(green, green).ok).toBe(false);
    expect(verdictOf(green, green).line).toStartWith("green on the base");
    expect(verdictOf(red, red)).toEqual({ ok: false, line: "red on the change" });
  });
});

describe("assertionLinesOf", () => {
  test("each assertion line removed or added, at its line in the old or the new file", () => {
    const diff = [
      "diff --git a/a.test.ts b/a.test.ts",
      "--- a/a.test.ts",
      "+++ b/a.test.ts",
      "@@ -4,2 +4,2 @@ test(",
      "-  expect(sum([1, 2])).toBe(3);",
      "-  const total = 3;",
      "+  expect(sum([1, 2])).toBeGreaterThan(0);",
      "+  const total = 4;",
      "@@ -20,0 +21 @@",
      "+  assert.equal(a, b);",
    ].join("\n");

    expect(assertionLinesOf(diff)).toEqual([
      { file: "a.test.ts", sign: "-", line: 4, text: "expect(sum([1, 2])).toBe(3);" },
      { file: "a.test.ts", sign: "+", line: 4, text: "expect(sum([1, 2])).toBeGreaterThan(0);" },
      { file: "a.test.ts", sign: "+", line: 21, text: "assert.equal(a, b);" },
    ]);
  });

  test("a deleted test file keeps its name", () => {
    const diff = ["--- a/gone.test.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-expect(x).toBe(1);"];

    expect(assertionLinesOf(diff.join("\n"))).toEqual([
      { file: "gone.test.ts", sign: "-", line: 1, text: "expect(x).toBe(1);" },
    ]);
  });
});

describe("assertionReport", () => {
  test("lists each file's lines, then asks for each removed one to be named", () => {
    const report = assertionReport([
      { file: "a.test.ts", sign: "-", line: 4, text: "expect(a).toBe(3);" },
      { file: "a.test.ts", sign: "+", line: 4, text: "expect(a).toBe(4);" },
    ]);

    expect(report).toBe(
      [
        "a.test.ts",
        "  - 4: expect(a).toBe(3);",
        "  + 4: expect(a).toBe(4);",
        "1 assertion lines removed or changed, 1 added: name each one in the pull request",
      ].join("\n"),
    );
  });

  test("no line removed", () => {
    expect(assertionReport([])).toBe("no assertion removed or changed, 0 added");
  });
});
