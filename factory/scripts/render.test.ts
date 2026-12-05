import { describe, expect, test } from "bun:test";

import { isBranch, isLogin, isRepo, isRoutineId, isWorkflowName, render } from "./render.ts";
import { readTemplates } from "./templates.ts";

const PARAMS = {
  OWNER: "octo-cat",
  REPO: "octo-org/widgets",
  ROUTINE_ID: "trig_01AbC",
  BRANCH: "trunk",
  CI: "Build & test",
};

describe("render", () => {
  test("replaces every parameter and leaves GitHub expressions alone", () => {
    const result = render(
      [
        {
          path: "a.yml",
          content: "if: x == '{{OWNER}}'\nrepo: {{REPO}} ${{ github.token }}\n",
        },
      ],
      PARAMS,
    );

    expect(result).toEqual({
      kind: "rendered",
      files: [
        {
          path: "a.yml",
          content: "if: x == 'octo-cat'\nrepo: octo-org/widgets ${{ github.token }}\n",
        },
      ],
    });
  });

  test("refuses a missing parameter, a malformed one, and an unknown placeholder, all at once", () => {
    const result = render([{ path: "b.md", content: "{{OWNER}} {{TAG}} {{ROUTINE_ID}}" }], {
      OWNER: "-bad",
      REPO: "no-slash",
    });

    expect(result).toEqual({
      kind: "refused",
      errors: [
        "b.md names an unknown parameter {{TAG}}",
        'OWNER is not a GitHub login: "-bad"',
        'REPO is not owner/name: "no-slash"',
        "ROUTINE_ID is missing",
      ],
    });
  });

  test("needs only the parameters the templates name", () => {
    expect(render([{ path: "p.md", content: "{{REPO}}" }], { REPO: "o/r" })).toEqual({
      kind: "rendered",
      files: [{ path: "p.md", content: "o/r" }],
    });
  });

  test("renders the shipped templates with no placeholder left", () => {
    const result = render(readTemplates(), PARAMS);

    if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

    for (const file of result.files) expect(file.content).not.toMatch(/\{\{[A-Z_]+\}\}/u);

    const dispatch = result.files.find(
      (file) => file.path === "repo/.github/workflows/dispatch.yml",
    );

    expect(dispatch?.content).toContain("/routines/trig_01AbC/fire");
    expect(dispatch?.content).toContain("github.event.issue.user.login == 'octo-cat'");

    const worker = result.files.find((file) => file.path === "repo/.github/factory/worker.md");

    expect(worker?.content).toContain("Open a pull request against `trunk`");
    expect(worker?.content).toContain("gh api repos/octo-org/widgets/issues/");

    const trunkRed = result.files.find(
      (file) => file.path === "repo/.github/workflows/trunk-red.yml",
    );

    expect(trunkRed?.content).toContain('workflows: ["Build & test"]');
    expect(trunkRed?.content).toContain("branches: [trunk]");
    expect(trunkRed?.content).toContain('if [ "$conclusion" = success ]; then');

    const unclaim = result.files.find((file) => file.path === "repo/.github/workflows/unclaim.yml");

    expect(unclaim?.content).toContain("types: [closed]");
    expect(unclaim?.content).toContain("issues/$ISSUE/labels/in-progress");

    const review = result.files.find((file) => file.path === "repo/.github/workflows/review.yml");

    expect(review?.content).toContain("- name: Write what the round read to the summary");
    expect(review?.content).toContain('"required":["findings","read","issue","round"]');
    expect(review?.content).toContain(
      '--settings \'{"disableAllHooks":true,"disableSkillShellExecution":true,"claudeMdExcludes":["**/pr-head/**"]}\'',
    );
    expect(review?.content).toContain("- name: Hold a draft, which no round reads");
  });

  test("a CI name YAML reads as syntax reaches the review's TRUNK_CI as it is", () => {
    const name = "Tests (unit, e2e): main";
    const result = render(readTemplates(), { ...PARAMS, CI: name });

    if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

    const review = result.files.find((file) => file.path === "repo/.github/workflows/review.yml");

    expect(Bun.YAML.parse(review?.content ?? "")).toMatchObject({
      jobs: { review: { env: { TRUNK_CI: name } } },
    });
  });

  test("the routine's prompt only points at the Worker's instructions on the default branch", () => {
    const result = render(readTemplates(), PARAMS);

    if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

    const prompt = result.files.find((file) => file.path === "routine/prompt.md")?.content ?? "";

    const worker =
      result.files.find((file) => file.path === "repo/.github/factory/worker.md")?.content ?? "";

    const instructions = worker.split("\n").filter((line) => line.trim() !== "");

    expect(prompt).toContain("git show origin/trunk:.github/factory/worker.md");
    expect(prompt).toContain("octo-org/widgets");
    expect(instructions.length).toBeGreaterThan(10);
    expect(instructions.filter((line) => prompt.includes(line))).toEqual([]);
    expect(prompt).not.toContain("## ");
  });

  test("the Worker's gate takes the owner's issue and the CI's two repair issues, nothing wider", () => {
    const result = render(readTemplates(), PARAMS);

    if (result.kind !== "rendered") throw new Error(result.errors.join("\n"));

    const worker =
      result.files.find((file) => file.path === "repo/.github/factory/worker.md")?.content ?? "";

    const gate = worker.split("## 1. Gate")[1]?.split("## 2.")[0] ?? "";

    const authors = gate
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.split(":")[0]);

    expect(authors).toEqual([
      "- `octo-cat`;",
      "- `github-actions[bot]`, on an issue that also carries the label `trunk-red`",
      "- `github-actions[bot]`, on an issue that also carries the label `renovate-red`",
    ]);
    expect(gate).toContain(
      "bring that update onto `trunk` with the code adapted to its new version, through a pull request of your own from `trunk`, with no test removed or skipped",
    );
  });
});

describe("parameter shapes", () => {
  test.each(["bengous", "a", "octo-cat", "A1-b2", "x".repeat(39)])("login %p", (value) => {
    expect(isLogin(value)).toBe(true);
  });

  test.each(["", "-a", "a-", "a--b", "a_b", "a/b", "x".repeat(40)])("not a login %p", (value) => {
    expect(isLogin(value)).toBe(false);
  });

  test.each(["bengous-labs/factory-native-trial", "a/b.c", "a/.github"])("repo %p", (value) => {
    expect(isRepo(value)).toBe(true);
  });

  test.each(["a", "a/", "/b", "a/b/c", "a/..", "a/b c", "-a/b"])("not a repo %p", (value) => {
    expect(isRepo(value)).toBe(false);
  });

  test.each(["trig_01VEa81kzaZkzqYbPVQQYP2i"])("routine id %p", (value) => {
    expect(isRoutineId(value)).toBe(true);
  });

  test.each(["trig_", "01VEa", "trig_01-x", "trig_01/fire", "env_011CU"])(
    "not a routine id %p",
    (value) => {
      expect(isRoutineId(value)).toBe(false);
    },
  );

  test.each(["CI", "Build & test", "ci.yml", "Tests (unit, e2e): main"])(
    "workflow name %p",
    (value) => {
      expect(isWorkflowName(value)).toBe(true);
    },
  );

  test.each(["", " CI", "CI ", 'a"b', "a\\b", "a\nb", "${{ x }}", "x".repeat(101)])(
    "not a workflow name %p",
    (value) => {
      expect(isWorkflowName(value)).toBe(false);
    },
  );

  test.each(["main", "dev", "release/1.2", "feature/x-y_z", "v1.0"])("branch %p", (value) => {
    expect(isBranch(value)).toBe(true);
  });

  test.each([
    "",
    "@",
    "HEAD",
    "-x",
    "a..b",
    "a b",
    "a~1",
    "a^",
    "a:b",
    "a?",
    "a*",
    "a[b",
    "a\\b",
    "a@{1}",
    "/a",
    "a/",
    "a//b",
    ".a",
    "a/.b",
    "a.",
    "a.lock",
    "a/b.lock/c",
    "a,b",
    "a$b",
    'a"b',
    "a`b`",
    "a'b",
    "a#b",
  ])("not a branch %p", (value) => {
    expect(isBranch(value)).toBe(false);
  });
});
