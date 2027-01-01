import { describe, expect, test } from "bun:test";

import type { Ask, FileChange, Tree } from "../../.github/factory/tier.ts";
import type { Gh } from "./owner-mention.ts";
import {
  type Answer,
  type Change,
  filesOf,
  isEasy,
  judge,
  mergedBy,
  MODEL,
  record,
  routeOf,
  RULES,
} from "./tier-trial.ts";

const SHA = "a".repeat(40);

const EASY: Answer = { harm: "limited", seen: "at-use", undo: "revert" };

const COSTLY: Answer = { harm: "serious", seen: "silent", undo: "revert" };

const file = (path: string, lines = 1, previous: string | null = null): FileChange => ({
  path,
  previous,
  lines,
});

/** A repository with two plugins, a release script and the helper it imports. */
const SOURCES = {
  "atlas/.claude-plugin/plugin.json": "{}",
  "atlas/server.ts": "",
  "scripts/release.ts": 'import { bump } from "./lib/bump.ts";',
  "scripts/lib/bump.ts": "",
  "scripts/reports/unplayed.ts": "",
} satisfies Readonly<Record<string, string>>;

const TEXTS = new Map<string, string>(Object.entries(SOURCES));

const TREE: Tree = {
  paths: () => [...TEXTS.keys()],
  read: (paths) => new Map(paths.map((path) => [path, TEXTS.get(path) ?? ""])),
};

const changed = (
  files: readonly FileChange[],
  texts: Readonly<Record<string, readonly [before: string | null, after: string | null]>> = {},
): Change => ({
  files,
  before: (path) => texts[path]?.[0] ?? null,
  after: (path) => texts[path]?.[1] ?? null,
  diff: (read) => read.map(({ path }) => `diff of ${path}`).join("\n"),
});

const routed = (
  files: readonly FileChange[],
  texts?: Parameters<typeof changed>[1],
  update = false,
): string => {
  const route = routeOf(changed(files, texts), TREE, update);

  return route.kind === "ask" ? `ask ${route.files.map(({ path }) => path).join(" ")}` : route.tier;
};

describe("the door a change takes", () => {
  test.each([
    [".github/workflows/ci.yml"],
    ["scripts/ci/owner-brief.ts"],
    ["scripts/releasing/changelog.ts"],
    ["scripts/gates/run-gates.ts"],
    ["CLAUDE.md"],
    ["atlas/AGENTS.md"],
    [".claude/skills/verify/SKILL.md"],
    ["atlas/hooks/hooks.json"],
    ["github-flow/skills/pr/SKILL.md"],
    [".gitattributes"],
    ["lefthook.yml"],
    ["renovate.json"],
    [".mcp.json"],
    ["git-sweep/scripts/sweep.ts"],
    ["factory/templates/repo/CLAUDE.md"],
    ["factory/scripts/github.ts"],
    ["scripts/lib/bump.ts"],
  ])("%s waits for the owner, a change of a plugin beside it or not", (path) => {
    expect(routed([file(path)])).toBe("human");
    expect(routed([file("atlas/server.ts"), file(path)])).toBe("human");
  });

  test("a file moved out of a held path waits for the owner", () => {
    expect(routed([file("docs/brief.ts", 0, "scripts/ci/owner-brief.ts")])).toBe("human");
  });

  test("a plugin's file waits for the release, whatever its size", () => {
    expect(routed([file("atlas/server.ts", 5000)])).toBe("low");
  });

  test("a model reads the rest, and the rest alone", () => {
    expect(routed([file("atlas/server.ts"), file("README.md"), file("scripts/x.test.ts")])).toBe(
      "ask README.md scripts/x.test.ts",
    );
  });

  test("past 1000 lines of the rest, tests aside, the owner reads it", () => {
    expect(routed([file("docs/a.md", 1000), file("scripts/x.test.ts", 900)])).toStartWith("ask");
    expect(routed([file("docs/a.md", 1001)])).toBe("human");
  });

  test("an update of Renovate goes through, a held path aside", () => {
    expect(routed([file("bun.lock", 40)], {}, true)).toBe("low");
    expect(routed([file("bun.lock"), file(".github/factory/mise.lock")], {}, true)).toBe("human");
  });
});

describe("the catalog and a plugin's manifest", () => {
  const MANIFEST = "atlas/.claude-plugin/plugin.json";
  const CATALOG = ".claude-plugin/marketplace.json";
  const before = JSON.stringify({ name: "atlas", version: "1.0.0", description: "a" });

  test("new words alone ship with the release", () => {
    const words = { name: "atlas", version: "1.0.0", description: "b", keywords: ["map"] };

    expect(
      routed([file(MANIFEST), file(CATALOG)], {
        [MANIFEST]: [before, JSON.stringify(words)],
        [CATALOG]: [
          JSON.stringify({ plugins: [{ name: "atlas", description: "a" }] }),
          JSON.stringify({ plugins: [{ name: "atlas", description: "b" }] }),
        ],
      }),
    ).toBe("low");
  });

  test.each([
    ["a version", MANIFEST, { name: "atlas", version: "1.0.1", description: "a" }],
    ["a hook", MANIFEST, { name: "atlas", version: "1.0.0", description: "a", hooks: "x.json" }],
    ["a name", CATALOG, { name: "atlas2", version: "1.0.0", description: "a" }],
  ])("%s waits for the owner", (_, path, after) => {
    expect(routed([file(path)], { [path]: [before, JSON.stringify(after)] })).toBe("human");
  });

  test("a manifest added, removed or broken waits for the owner", () => {
    const added = "scripts/.claude-plugin/plugin.json";

    expect(routed([file(added), file("scripts/x.ts")], { [added]: [null, before] })).toBe("human");
    expect(routed([file(MANIFEST)], { [MANIFEST]: [before, null] })).toBe("human");
    expect(routed([file(MANIFEST)], { [MANIFEST]: [before, "{"] })).toBe("human");
  });
});

test.each<readonly [Answer["harm"], Answer["seen"], Answer["undo"], boolean]>([
  ["none", "silent", "revert", true],
  ["limited", "at-once", "revert", true],
  ["limited", "at-use", "revert", true],
  ["limited", "silent", "revert", false],
  ["serious", "at-once", "revert", false],
  ["none", "at-once", "beyond", false],
])("a mistake %s, %s, %s is cheap enough: %p", (harm, seen, undo, easy) => {
  expect(isEasy({ harm, seen, undo })).toBe(easy);
});

/** What a reading prints: an answer of the schema, or one that only looks like it. */
type Printed = Partial<Answer> | { readonly seen: string; readonly why?: string };

const printed = (answer: Printed | undefined, model: string = MODEL): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: answer,
    modelUsage: { [model]: {} },
  });

/** A model that gives `answers` in turn, and the prompts it was sent. */
function asked(...answers: readonly Printed[]) {
  const prompts: string[] = [];
  const ask: Ask = (_, __, prompt) => Promise.resolve(printed(answers[prompts.push(prompt) - 1]));

  return { prompts, ask };
}

const verdict = (ask: Ask) =>
  judge(changed([file("README.md"), file("atlas/server.ts")]), TREE, false, ask);

describe("the readings", () => {
  test("two that agree free the change, on the diff of the rest alone", async () => {
    const { ask, prompts } = asked({ ...EASY, why: "x" }, { ...EASY, why: "y" });

    expect(await verdict(ask)).toEqual({
      tier: "low",
      reason: "a mistake would show, and a revert would undo it",
      answers: [EASY, EASY],
    });

    const prompt = "<diff>\ndiff of README.md\n</diff>";

    expect(prompts).toEqual([prompt, prompt]);
  });

  test("one that hesitates holds it", async () => {
    const { ask } = asked({ ...EASY, why: "x" }, { ...COSTLY, why: "a secret sentence" });
    const held = await verdict(ask);

    expect(held.tier).toBe("human");
    expect(held.reason).toBe("a mistake could cost: serious, silent, revert");
  });

  test("an answer out of the schema, or a model that fails, holds it", async () => {
    const odd = await verdict(asked(EASY, { ...EASY, seen: "never" }).ask);
    const failed = await verdict(() => Promise.reject(new Error("no token")));

    expect(odd).toMatchObject({ tier: "human", reason: expect.stringContaining("no verdict") });
    expect(failed).toEqual({ tier: "human", reason: "no verdict: no token", answers: [] });
  });

  test("another model's answer holds it", async () => {
    const other = await verdict(() => Promise.resolve(printed(EASY, "claude-other")));

    expect(other.reason).toBe(`no verdict: claude-other answered, not ${MODEL}`);
  });

  test("a diff past what a reading takes holds it, unread", async () => {
    const { ask, prompts } = asked();
    const change = { ...changed([file("README.md")]), diff: () => "x".repeat(400_001) };

    expect((await judge(change, TREE, false, ask)).tier).toBe("human");
    expect(prompts).toEqual([]);
  });

  test("a change a rule decides asks no model", async () => {
    const { ask, prompts } = asked();

    await judge(changed([file("CLAUDE.md"), file("README.md")]), TREE, false, ask);

    expect(prompts).toEqual([]);
  });
});

test("git's numstat reads with its renames and its binary files", () => {
  expect(filesOf("3\t1\ta b.ts\0-\t-\timage.png\u00002\t0\t\0old.ts\0new.ts\0")).toEqual([
    file("a b.ts", 4),
    file("image.png", 0),
    file("new.ts", 2, "old.ts"),
  ]);
});

const pull = (login: string, labels: readonly string[], merge_commit_sha = SHA) => ({
  number: 7,
  merge_commit_sha,
  user: { login },
  labels: labels.map((name) => ({ name })),
});

/** A GitHub that answers `pulls`, whose commits `authors` wrote. */
const answering =
  (pulls: readonly unknown[], authors = "renovate[bot]\n"): Gh =>
  (args) =>
    Promise.resolve(args.includes("--paginate") ? authors : JSON.stringify(pulls));

describe("GitHub", () => {
  test("the pull request a commit merged, with the gate's tier", async () => {
    const read = (login: string, labels: readonly string[]) =>
      mergedBy(answering([pull("x", [], "b"), pull(login, labels)]), "o/r", SHA);

    expect(await read("owner", ["tier:human"])).toEqual({ pr: 7, gate: "human", update: false });
    expect(await read("renovate[bot]", ["tier:low"])).toEqual({ pr: 7, gate: "low", update: true });
    expect(await read("renovate[bot]", ["major"])).toEqual({ pr: 7, gate: null, update: false });
    expect(await read("renovate[bot]", ["replacement"])).toMatchObject({ update: false });
    expect(await mergedBy(answering([]), "o/r", SHA)).toBeNull();
  });

  test("an update someone else pushed to is read like any change", async () => {
    const gh = answering([pull("renovate[bot]", ["tier:low"])], "renovate[bot]\nowner\n");

    expect(await mergedBy(gh, "o/r", SHA)).toMatchObject({ update: false });
  });

  test("the verdict is one neutral check run, without the model's sentence", async () => {
    const calls: (readonly string[])[] = [];

    await record(
      (args) => {
        calls.push(args);

        return Promise.resolve("");
      },
      { repo: "o/r", commit: SHA },
      { pr: 7, gate: "human", update: false },
      { tier: "low", reason: "cheap", answers: [EASY, EASY] },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("repos/o/r/check-runs");
    expect(calls[0]).toContain("conclusion=neutral");
    expect(calls[0]).toContain(`external_id=7 human low ${RULES}`);
    expect(calls[0]).toContain("output[title]=trial low, gate human");
  });
});
