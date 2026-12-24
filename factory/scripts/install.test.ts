import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeAtomicSync } from "../lib/platform/fs.ts";
import { parseRuleLines } from "./gh.ts";
import { formatGuide, gestures, plan } from "./github.ts";
import { decide, flagErrors, main, placements, report } from "./install.ts";
import { readTemplates } from "./templates.ts";

const FILES = [
  { path: "repo/.github/CODEOWNERS", content: "owners" },
  { path: "repo/.github/workflows/review.yml", content: "review" },
  { path: "routine/prompt.md", content: "prompt" },
  { path: "claude-md-sections.md", content: "sections" },
];

const ON_DISK: ReadonlyMap<string, string> = new Map([
  ["/t/.github/CODEOWNERS", "owners"],
  ["/t/.github/workflows/review.yml", "edited"],
]);

const current = (dest: string): string | null => ON_DISK.get(dest) ?? null;

describe("placements", () => {
  test("repo puts the repo/ files under the target, and nothing else", () => {
    expect(placements(FILES, { kind: "repo", target: "/t" })).toEqual([
      {
        dest: "/t/.github/CODEOWNERS",
        shown: ".github/CODEOWNERS",
        content: "owners",
      },
      {
        dest: "/t/.github/workflows/review.yml",
        shown: ".github/workflows/review.yml",
        content: "review",
      },
    ]);
  });

  test("prompt puts the routine prompt in its directory, and nothing else", () => {
    expect(placements(FILES, { kind: "prompt", dir: "/r" })).toEqual([
      { dest: "/r/prompt.md", shown: "/r/prompt.md", content: "prompt" },
    ]);
  });
});

describe("decide", () => {
  const items = placements(FILES, { kind: "repo", target: "/t" });

  test("never overwrites a differing file without force", () => {
    const decisions = decide(items, current, false);

    expect(decisions.map(({ outcome }) => outcome)).toEqual(["identical", "refused"]);
    expect(report(decisions)).toBe(
      [
        "identical  .github/CODEOWNERS",
        "refused    .github/workflows/review.yml: its content differs; to take the template's, remove it and run again: --force overwrites every file that differs",
      ].join("\n"),
    );
  });

  test("overwrites a differing file with force and writes a missing one", () => {
    const decisions = decide(
      items,
      (dest) => (dest.endsWith("review.yml") ? "edited" : null),
      true,
    );

    expect(decisions.map(({ outcome }) => outcome)).toEqual(["wrote", "overwrote"]);
  });
});

describe("flagErrors", () => {
  test("asks for every flag the templates name and refuses one they do not", () => {
    expect(
      flagErrors({ owner: "o", repo: "o/r" }, new Set(["OWNER", "ROUTINE_ID", "BRANCH"]), "repo"),
    ).toEqual([
      "--repo is not used by install.ts repo",
      "--routine is missing",
      "--branch is missing",
    ]);
  });
});

describe("main", () => {
  const REPO_FLAGS = [
    "--owner",
    "octo",
    "--routine",
    "trig_01Ab",
    "--branch",
    "main",
    "--ci",
    "CI",
    "--repo",
    "octo/w",
  ];

  let root = "";
  let out: string[] = [];
  let err: string[] = [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "factory-install-"));
    mkdirSync(join(root, ".git"));
    out = [];
    err = [];
    spyOn(console, "log").mockImplementation((line: string) => {
      out.push(line);
    });
    spyOn(console, "error").mockImplementation((line: string) => {
      err.push(line);
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): number => {
    out = [];
    err = [];

    return main(argv);
  };

  test("environment writes the declaration alone, and repo writes everything but it", () => {
    expect(run("repo", ...REPO_FLAGS, "--target", root)).toBe(0);
    expect(out.join("\n")).not.toContain(".github/factory/environment.json");
    expect(existsSync(join(root, ".github/factory/setup.sh"))).toBe(false);

    expect(run("environment", "--target", root)).toBe(0);
    expect(out.join("\n")).toBe(
      "wrote      .github/factory/bootstrap.sh\nwrote      .github/factory/environment.json\nwrote      .github/factory/setup.sh",
    );
  });

  test("repo --force leaves a declaration the repository adapted as it is", () => {
    const setup = join(root, ".github/factory/setup.sh");

    expect(run("environment", "--target", root)).toBe(0);

    writeAtomicSync(setup, "readonly PACKAGES=(jq)\n");

    expect(run("repo", ...REPO_FLAGS, "--target", root, "--force")).toBe(0);
    expect(out.join("\n")).not.toContain(".github/factory/setup.sh");
    expect(readFileSync(setup, "utf8")).toBe("readonly PACKAGES=(jq)\n");

    expect(run("environment", "--target", root)).toBe(1);
    expect(out.join("\n")).toContain("refused    .github/factory/setup.sh");
  });

  test("environment takes no parameter flag and no --dir", () => {
    expect(run("environment", "--owner", "octo", "--target", root)).toBe(2);
    expect(err.join("\n")).toContain("--owner is not used by install.ts environment");

    expect(run("environment", "--dir", root)).toBe(2);
    expect(err.join("\n")).toContain("--dir belongs to install.ts prompt");
  });

  test("writes, finds identical, refuses a changed file, and overwrites it with --force", () => {
    const repo = ["repo", ...REPO_FLAGS, "--target", root];
    const owners = join(root, ".github/CODEOWNERS");

    expect(run(...repo)).toBe(0);
    expect(out.join("\n")).toContain("wrote      .github/CODEOWNERS");
    expect(readFileSync(owners, "utf8")).toContain("/.github/ @octo");

    expect(run(...repo)).toBe(0);
    expect(out.join("\n")).toContain("identical  .github/CODEOWNERS");

    writeAtomicSync(owners, "edited\n");

    expect(run(...repo)).toBe(1);
    expect(out.join("\n")).toContain("refused    .github/CODEOWNERS: its content differs");
    expect(readFileSync(owners, "utf8")).toBe("edited\n");

    expect(run(...repo, "--force")).toBe(0);
    expect(out.join("\n")).toContain("overwrote  .github/CODEOWNERS");
    expect(readFileSync(owners, "utf8")).toContain("@octo");
  });

  test("a refused file removed comes back as the template's, the other adapted files kept", () => {
    const repo = ["repo", ...REPO_FLAGS, "--target", root];
    const gate = join(root, ".github/workflows/owner-gate.yml");
    const tier = join(root, ".github/factory/tier.json");

    expect(run(...repo)).toBe(0);

    writeAtomicSync(gate, "older\n");
    writeAtomicSync(tier, "adapted\n");

    expect(run(...repo)).toBe(1);

    rmSync(gate);

    expect(run(...repo)).toBe(1);
    expect(out.join("\n")).toContain("wrote      .github/workflows/owner-gate.yml");
    expect(readFileSync(gate, "utf8")).toContain("human-approved");
    expect(readFileSync(tier, "utf8")).toBe("adapted\n");
  });

  test.each([
    [["repo", "--target", ""], "install: --target is empty"],
    [["prompt", "--repo", "octo/w", "--branch", "main", "--dir", ""], "install: --dir is empty"],
    [["repo", "--target", "  "], "install: --target is empty"],
    [["prompt", "--repo", "octo/w", "--branch", "main", "--dir", " "], "install: --dir is empty"],
  ])("refuses an empty or blank path %p", (argv, reason) => {
    expect(run(...argv)).toBe(2);
    expect(err.join("\n")).toContain(reason);
  });

  test("each subject takes exactly the flags its templates name", () => {
    expect(run("repo", ...REPO_FLAGS, "--dir", root)).toBe(2);
    expect(err.join("\n")).toContain("install: --dir belongs to install.ts prompt");

    expect(run("environment", "--repo", "octo/w", "--target", root)).toBe(2);
    expect(err.join("\n")).toContain("install: --repo is not used by install.ts environment");

    const dir = join(root, "routine");

    expect(
      run("prompt", "--owner", "octo", "--repo", "octo/w", "--routine", "trig_1", "--dir", dir),
    ).toBe(2);
    expect(err.join("\n")).toContain("install: --routine is not used by install.ts prompt");
    expect(err.join("\n")).toContain("install: --owner is not used by install.ts prompt");
    expect(err.join("\n")).toContain("install: --branch is missing");

    expect(run("prompt", "--repo", "octo/w", "--branch", "dev", "--dir", dir)).toBe(0);
    expect(readFileSync(join(dir, "prompt.md"), "utf8")).toContain(
      "git show origin/dev:.github/factory/worker.md",
    );
  });

  test("refuses a destination that is a directory, in one line naming it, and writes nothing", () => {
    const owners = join(root, ".github/CODEOWNERS");
    mkdirSync(owners, { recursive: true });

    expect(run("repo", ...REPO_FLAGS, "--target", root)).toBe(1);
    expect(err).toEqual([`install: ${owners} is a directory, where a file goes`]);
    expect(out).toEqual([]);
  });

  test("refuses a branch git would refuse, and a repo install that names no CI workflow", () => {
    expect(
      run("repo", "--owner", "octo", "--routine", "trig_1", "--branch", "a..b", "--target", root),
    ).toBe(2);
    expect(err.join("\n")).toContain('install: --branch is not a git branch name: "a..b"');
    expect(err.join("\n")).toContain("install: --ci is missing");
    expect(err.join("\n")).toContain("install: --repo is missing");
  });

  test("writes every piece of the factory, the tier script and the two new workflows included", () => {
    expect(run("repo", ...REPO_FLAGS, "--target", root)).toBe(0);

    for (const path of [
      ".github/factory/tier.ts",
      ".github/factory/signed-check.ts",
      ".github/factory/tier.json",
      ".github/factory/tier-prompt.md",
      ".github/factory/tier-cases.json",
      ".github/factory/worker.md",
      ".github/workflows/owner-gate.yml",
      ".github/workflows/review.yml",
      ".github/workflows/dispatch.yml",
      ".github/workflows/conflict.yml",
      ".github/workflows/trunk-red.yml",
      ".github/CODEOWNERS",
      ".github/deep-review-paths",
      ".claude/commands/pr-review.md",
      ".claude/hooks/require-verify.sh",
      ".claude/hooks/cloud-tools.sh",
    ]) {
      expect(out.join("\n")).toContain(`wrote      ${path}`);
    }

    expect(readFileSync(join(root, ".github/workflows/trunk-red.yml"), "utf8")).toContain(
      'workflows: ["CI"]',
    );
    expect(readFileSync(join(root, ".github/factory/worker.md"), "utf8")).toContain(
      "Open a pull request against `main`",
    );
  });

  test("merges its hooks and the github-flow plugin into an existing settings file and keeps what is there", () => {
    const settings = join(root, ".claude/settings.json");

    writeAtomicSync(settings, JSON.stringify({ permissions: { allow: ["Bash(bun test:*)"] } }), {
      mkdir: true,
    });

    expect(run("repo", ...REPO_FLAGS, "--target", root)).toBe(0);
    expect(out.join("\n")).toContain("merged     .claude/settings.json");

    const merged = readFileSync(settings, "utf8");

    expect(merged).toContain('"Bash(bun test:*)"');
    expect(merged).toContain('require-verify.sh\\" stop');
    expect(merged).toContain('"github-flow@bengous-plugins": true');

    expect(run("repo", ...REPO_FLAGS, "--target", root)).toBe(0);
    expect(out.join("\n")).toContain("identical  .claude/settings.json");
    expect(readFileSync(settings, "utf8")).toBe(merged);
  });

  test("refuses a settings file it cannot read, with or without --force, and leaves it", () => {
    const settings = join(root, ".claude/settings.json");

    writeAtomicSync(settings, "{ not json", { mkdir: true });

    expect(run("repo", ...REPO_FLAGS, "--target", root, "--force")).toBe(1);
    expect(out.join("\n")).toContain(
      "refused    .claude/settings.json: .claude/settings.json is not JSON",
    );
    expect(readFileSync(settings, "utf8")).toBe("{ not json");
  });
});

describe("what the install writes", () => {
  /** The marketplace the github-flow plugin installs from is named on purpose, in these lines alone. */
  const MARKETPLACE =
    /"repo": "bengous\/claude-code-plugins"|MARKETPLACE="bengous\/claude-code-plugins#main"|bengous-plugins/u;

  test("carries no identifier of the repository the factory was learned on", () => {
    const named = readTemplates().flatMap(({ path, content }) =>
      content
        .split("\n")
        .filter(
          (line) =>
            /bengous|claude-code-plugins|factory-native-trial|trig_\w+/iu.test(line) &&
            !MARKETPLACE.test(line),
        )
        .map((line) => `${path}: ${line.trim()}`),
    );

    expect(named).toEqual([]);
  });

  test("names the owner's GitHub side by what the script reads, never by this repository", () => {
    const guide = formatGuide(gestures("o/r", false, false));

    const steps = JSON.stringify(
      plan({
        repo: "o/r",
        defaultBranch: "trunk",
        labels: new Set(),
        allowAutoMerge: false,
        allowSquashMerge: false,
        interactionLimit: { kind: "none" },
        rules: parseRuleLines(""),
        ruleset: null,
        environment: { kind: "absent" },
        appId: null,
      }),
    );

    for (const text of [guide, steps]) {
      expect(text).not.toMatch(/bengous|claude-code-plugins|\bdev\b/iu);
    }
  });
});
