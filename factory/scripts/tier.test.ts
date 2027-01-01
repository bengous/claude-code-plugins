import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  answerOf,
  type Ask,
  type Calibration,
  type Case,
  claudeArgs,
  type Config,
  decide,
  type Decision,
  digestOf,
  externalIdOf,
  type FileChange,
  filesOf,
  type Floor,
  heldOr,
  floorOf,
  importsOf,
  kindsOf,
  LIFT_LABEL,
  liftedOf,
  type GitHub,
  parseCalibration,
  parseConfig,
  parseOwners,
  promptOf,
  pullsOf,
  type Read,
  readRules,
  type Recorded,
  recordsOf,
  revertedOf,
  type RevertReads,
  revertsOf,
  type Reverted,
  searchedOf,
  replayCases,
  reportOf,
  type Rules,
  shipsWithARelease,
  staleness,
  summaryOf,
  type Tree,
  unitsOf,
  wasLow,
} from "../templates/repo/.github/factory/tier.ts";
import { TEMPLATES_DIR } from "./templates.ts";

const SYSTEM = "the prompt";

const PROMPT = digestOf(SYSTEM);

const MODEL = "claude-haiku-5-5";

const HEAD = "1111111111111111111111111111111111111111";

const CHANGE = "diff --git a/src/cli.ts b/src/cli.ts";

const DIFF = digestOf(CHANGE);

const verdict = (
  tier: Recorded["tier"],
  reason: string,
  overrides: Partial<Recorded> = {},
): Recorded => ({ tier, reason, prompt: PROMPT, model: MODEL, diff: DIFF, ...overrides });

const read = <T>(value: T): Read<T> => ({ kind: "read", value });

const whyOf = (result: Read<unknown>): string => (result.kind === "unreadable" ? result.why : "");

const OWNERS = read<readonly string[]>(["/.github/", "/.claude/", "/CLAUDE.md"]);

const CONFIG = read<Config>({
  lineCap: 400,
  humanPaths: ["migrations/**"],
  tests: ["**/*.test.ts"],
  released: [],
});

const FLOOR: Floor = { owners: OWNERS, config: CONFIG, imports: read([]), reverted: [] };

/** A tree of the given files and texts, every read counted. */
const treeOf = (files: Readonly<Record<string, string>>, reads: string[][] = []): Tree => ({
  paths: () => Object.keys(files),
  read: (paths) => {
    reads.push([...paths]);

    return new Map(paths.flatMap((path) => (path in files ? [[path, files[path] ?? ""]] : [])));
  },
});

const EMPTY_TREE = treeOf({});

const file = (path: string, lines = 10, previous: string | null = null): FileChange => ({
  path,
  previous,
  lines,
});

const calibration = (cases: readonly Case[] = []): Calibration => ({
  model: MODEL,
  prompt: PROMPT,
  cases,
});

const RULES: Rules = {
  owners: OWNERS,
  config: CONFIG,
  imports: read([]),
  units: [],
  system: SYSTEM,
  calibration: read(calibration()),
};

const claudeOutput = (tier: string, reason = "a test covers it", model = MODEL): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: { tier, reason },
    modelUsage: { [model]: {} },
  });

interface Fake extends GitHub {
  readonly stored: Recorded[];
  readonly asked: string[];
  readonly ask: Ask;
}

function fake(options: {
  readonly files?: readonly FileChange[];
  readonly head?: string;
  readonly diff?: string;
  readonly records?: readonly Recorded[];
  readonly answer?: string | Error;
  /** A record another run of the gate writes first, seen once this run has written its own. */
  readonly raced?: Recorded;
  readonly reverted?: readonly Reverted[];
}): Fake {
  const stored: Recorded[] = [...(options.records ?? [])];
  const asked: string[] = [];

  return {
    stored,
    asked,
    head: () => Promise.resolve(options.head ?? HEAD),
    files: () => Promise.resolve(options.files ?? [file("src/cli.ts")]),
    diff: () => Promise.resolve(options.diff ?? CHANGE),
    reverted: () => Promise.resolve(options.reverted ?? []),
    records: () => Promise.resolve(stored),
    record: (_sha, recorded) => {
      if (options.raced !== undefined) stored.push(options.raced);

      stored.push(recorded);

      return Promise.resolve();
    },
    ask: (model, _system, prompt) => {
      asked.push(`${model} ${prompt}`);

      const answer = options.answer ?? claudeOutput("low");

      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

describe("parseOwners", () => {
  test("reads each line's first word as a prefix from the root, comments aside", () => {
    expect(parseOwners("# the judges\n/.github/ @octo\n\n/CLAUDE.md @octo @other\n")).toEqual(
      read(["/.github/", "/CLAUDE.md"]),
    );
  });

  test.each([
    ["*.ts @octo", "CODEOWNERS holds *.ts, which is not a path prefix from the root"],
    ["/src/**/x @octo", "CODEOWNERS holds /src/**/x, which is not a path prefix from the root"],
    ["docs/ @octo", "CODEOWNERS holds docs/, which is not a path prefix from the root"],
    ["# nothing\n", "CODEOWNERS lists no path"],
  ])("does not read %p", (text, why) => {
    expect(parseOwners(text)).toEqual({ kind: "unreadable", why });
  });
});

describe("parseConfig", () => {
  test("reads a cap and a list of globs", () => {
    expect(parseConfig('{"lineCap": 250, "humanPaths": ["db/**"]}')).toEqual(
      read({ lineCap: 250, humanPaths: ["db/**"], tests: [], released: [] }),
    );
    expect(parseConfig('{"lineCap": 250, "humanPaths": [], "tests": ["**/*.test.ts"]}')).toEqual(
      read({ lineCap: 250, humanPaths: [], tests: ["**/*.test.ts"], released: [] }),
    );
    expect(parseConfig('{"lineCap": 250, "humanPaths": [], "released": ["*/pkg.json"]}')).toEqual(
      read({ lineCap: 250, humanPaths: [], tests: [], released: ["*/pkg.json"] }),
    );
  });

  test.each([
    ["{", "tier.json is not JSON"],
    ['{"lineCap": 400, "humanPaths": [], "linecap": 9000}', 'unknown key "linecap"'],
    ['{"lineCap": 0, "humanPaths": []}', "lineCap is a whole number"],
    ['{"lineCap": "400", "humanPaths": []}', "lineCap is a whole number"],
    ['{"lineCap": 400}', "humanPaths is a list of globs"],
    ['{"lineCap": 400, "humanPaths": ["/db/**"]}', '"/db/**" is anchored'],
    ['{"lineCap": 400, "humanPaths": [], "tests": "*.test.ts"}', "tests is a list of globs"],
    ['{"lineCap": 400, "humanPaths": [], "tests": ["./a.test.ts"]}', '"./a.test.ts" is anchored'],
    ['{"lineCap": 400, "humanPaths": [], "released": "*"}', "released is a list of globs"],
    ['{"lineCap": 400, "humanPaths": [], "released": ["/*/a.json"]}', '"/*/a.json" is anchored'],
  ])("does not read %p", (text, why) => {
    expect(whyOf(parseConfig(text))).toContain(why);
  });
});

describe("floorOf", () => {
  test("lets a small change outside every listed path through", () => {
    expect(floorOf([file("src/cli.ts"), file("README.md")], FLOOR)).toBeNull();
  });

  test("holds a sensitive path, the name a rename moved it from included", () => {
    expect(floorOf([file("CLAUDE.md")], FLOOR)?.reason).toBe("touches a sensitive path: CLAUDE.md");
    expect(floorOf([file("docs/gate.yml", 0, ".github/workflows/gate.yml")], FLOOR)).toEqual({
      tier: "human",
      reason: "touches a sensitive path: .github/workflows/gate.yml",
    });
  });

  test("holds a path tier.json lists and a change past the cap, and gives every reason", () => {
    expect(floorOf([file("migrations/001.sql")], FLOOR)?.reason).toBe(
      "touches a path tier.json sends to the owner: migrations/001.sql",
    );
    expect(floorOf([file("src/a.ts", 400), file("src/b.ts", 1)], FLOOR)?.reason).toBe(
      "401 lines changed, past the 400-line cap",
    );
    expect(floorOf([file("src/a.ts", 400)], FLOOR)).toBeNull();
    expect(floorOf([file(".github/factory/tier.json", 2), file("src/a.ts", 450)], FLOOR)).toEqual({
      tier: "human",
      reason:
        "touches a sensitive path: .github/factory/tier.json; 452 lines changed, past the 400-line cap",
    });
  });

  test("names three paths and counts the rest", () => {
    const files = ["a", "b", "c", "d", "e"].map((name) => file(`.github/${name}`));

    expect(floorOf(files, FLOOR)?.reason).toBe(
      "touches a sensitive path: .github/a, .github/b, .github/c and 2 more",
    );
  });

  test("holds everything when a rule file does not read, and a change with no file", () => {
    const broken = { kind: "unreadable", why: "why" } as const;

    expect(floorOf([file("src/cli.ts")], { ...FLOOR, owners: broken })?.reason).toBe(
      "every path is sensitive: why",
    );
    expect(floorOf([file("src/cli.ts")], { ...FLOOR, config: broken })?.reason).toBe(
      "the floor does not read: why",
    );
    expect(floorOf([], FLOOR)?.reason).toBe("the change touches no file");
    expect(
      floorOf([file("src/cli.ts")], { ...FLOOR, imports: { kind: "unreadable", why: "no git" } })
        ?.reason,
    ).toBe("every path is sensitive: no git");
  });

  test("lets a test file through a path of CODEOWNERS or of tier.json, but not past the cap", () => {
    expect(floorOf([file(".claude/hooks/guard.test.ts")], FLOOR)).toBeNull();
    expect(floorOf([file("migrations/001.test.ts")], FLOOR)).toBeNull();
    expect(floorOf([file(".claude/hooks/guard.test.ts", 401)], FLOOR)?.reason).toBe(
      "401 lines changed, past the 400-line cap",
    );
    expect(
      floorOf([file(".claude/hooks/guard.test.ts"), file(".claude/hooks/guard.ts")], FLOOR)?.reason,
    ).toBe("touches a sensitive path: .claude/hooks/guard.ts");
  });

  test("never takes a file under .github/ for a test: GitHub runs every workflow there", () => {
    expect(floorOf([file(".github/workflows/deploy.test.ts")], FLOOR)?.reason).toBe(
      "touches a sensitive path: .github/workflows/deploy.test.ts",
    );
  });

  test("holds a file a sensitive file imports", () => {
    const floor = { ...FLOOR, imports: read(["lib/json.ts"]) };

    expect(floorOf([file("lib/json.ts")], floor)?.reason).toBe(
      "touches a file a sensitive file imports: lib/json.ts",
    );
    expect(floorOf([file("lib/other.ts")], floor)).toBeNull();
  });

  test("holds what a reverted low change touched, its directories and its files at the root", () => {
    const floor = { ...FLOOR, reverted: [{ pr: 12, by: 15, kinds: ["README.md", "vellum/src/"] }] };

    expect(floorOf([file("vellum/src/deep/page.ts")], floor)?.reason).toBe(
      `touches what #12, a low change #15 reverted, touched: vellum/src/deep/page.ts, until the owner puts ${LIFT_LABEL} on #12 itself`,
    );
    expect(floorOf([file("README.md")], floor)).not.toBeNull();
    expect(floorOf([file("vellum/README.md"), file("docs/README.md")], floor)).toBeNull();
  });
});

describe("importsOf", () => {
  const owners = read<readonly string[]>(["/.claude/"]);

  const config = read<Config>({
    lineCap: 400,
    humanPaths: ["scripts/ci/**"],
    tests: ["**/*.test.ts"],
    released: [],
  });

  test("follows the imports of every sensitive source, at any depth, by its tree's own paths", () => {
    const reads: string[][] = [];

    const tree = treeOf(
      {
        ".claude/hooks/guard.ts":
          'import { isRecord } from "../../agent-hooks/core/util/json.ts";\nimport { x } from "node:fs";\nimport { io } from "./io.ts";',
        ".claude/hooks/io.ts": 'export * from "../../tools/pure.js";',
        ".claude/hooks/guard.test.ts": 'import { fake } from "../../tests/fake.ts";',
        "agent-hooks/core/util/json.ts": 'const text = await import("./text");',
        "agent-hooks/core/util/text.ts": 'import "./guard.ts";',
        "agent-hooks/core/util/guard.ts": "export {};",
        "tools/pure.ts": 'const a = require("../outside/../../x.ts");\nawait import(`./lazy.ts`);',
        "tools/lazy.ts": "",
        "scripts/ci/mention.ts": 'import { y } from "../lib/env.ts";',
        "scripts/lib/env.ts": "",
        "tests/fake.ts": "",
        "src/cli.ts": 'import { z } from "./util.ts";',
        "src/util.ts": "",
      },
      reads,
    );

    const imports = importsOf(tree, owners, config);
    const value = imports.kind === "read" ? imports.value : [];

    expect(value).toEqual(
      expect.arrayContaining([
        "agent-hooks/core/util/guard.ts",
        "agent-hooks/core/util/json.ts",
        "agent-hooks/core/util/text.ts",
        "scripts/lib/env.ts",
        "tools/lazy.ts",
        "tools/pure.ts",
      ]),
    );
    expect(value).not.toContain("src/util.ts");
    expect(value).not.toContain("tests/fake.ts");
    expect(value).not.toContain(".claude/hooks/io.ts");
    expect(reads.flat()).not.toContain(".claude/hooks/guard.test.ts");
    expect(reads.flat()).not.toContain("src/cli.ts");
  });

  test("holds a file added where it would take the place of an import the tree resolves", () => {
    const tree = treeOf({
      ".claude/hooks/guard.ts":
        'import { a } from "../../tools/foo";\nimport { b } from "./io.js";',
      "tools/foo/index.ts": "",
      ".claude/hooks/io.ts": "",
    });

    const imports = importsOf(tree, owners, config);
    const value = imports.kind === "read" ? imports.value : [];

    expect(value).toEqual(
      expect.arrayContaining(["tools/foo.ts", "tools/foo/index.ts", "tools/foo.js"]),
    );
  });

  test("a file the tree lists whose text does not read holds every path", () => {
    const tree: Tree = {
      paths: () => [".claude/hooks/guard.ts"],
      read: () => new Map(),
    };

    expect(whyOf(importsOf(tree, owners, config))).toBe(
      "the base branch's tree lists .claude/hooks/guard.ts, whose text does not read",
    );
  });

  test("a tree that does not read holds every path", () => {
    const tree: Tree = {
      paths: () => {
        throw new Error("not a git repository");
      },
      read: () => new Map(),
    };

    expect(whyOf(importsOf(tree, owners, config))).toContain("not a git repository");
  });
});

const reads = (overrides: Partial<RevertReads> = {}): RevertReads => ({
  pulls: (sha) => Promise.resolve(sha === "abc1234" ? [21] : []),
  low: (pr) => Promise.resolve(pr !== 13),
  lifted: (pr) => Promise.resolve(pr === 14),
  files: (pr) => Promise.resolve([file(`p${pr}/src/a.ts`), file(`p${pr}/src/a.test.ts`)]),
  ...overrides,
});

const missing = (): Promise<never> => Promise.reject(new Error("gh api failed (HTTP 404)"));

const down = (): Promise<never> => Promise.reject(new Error("gh api failed (HTTP 502)"));

const REPO = "bengous/claude-code-plugins";

const REVERTED = "2026-12-20T10:00:00Z";

const MERGED = { merged_at: REVERTED };

const move = (
  event: string,
  login: string,
  app: { slug: string } | null = null,
  created_at = "2026-12-20T11:00:00Z",
) => ({
  event,
  created_at,
  label: { name: LIFT_LABEL },
  actor: { login },
  performed_via_github_app: app,
});

/** Whether `moves` lift a pull request whose revert merged at `REVERTED`. */
const lifted = (moves: readonly object[], owner: string | null = "octo"): boolean =>
  liftedOf([moves], owner, REVERTED);

describe("the revert memory", () => {
  test("reads the pull requests a revert names and the commits it says it reverts", () => {
    expect(
      revertsOf('Revert "feat(x): a flag (#12)"', "Reverts bengous/claude-code-plugins#12", REPO),
    ).toEqual({
      prs: [12],
      commits: [],
    });
    expect(
      revertsOf("revert(x): drop the flag", "This reverts commit abcdef1234.\nreverts #7", REPO),
    ).toEqual({
      prs: [7],
      commits: ["abcdef1234"],
    });
  });

  test("ignores a number of another repository", () => {
    expect(
      revertsOf("revert: a workaround for upstream/lib#42", "Reverts upstream/lib#43", REPO),
    ).toEqual({
      prs: [],
      commits: [],
    });
  });

  test("reads the search's pages, a commit's pull requests and a low pull request's label", () => {
    expect(
      searchedOf([
        { items: [{ number: 15, title: "Revert x", body: null, pull_request: MERGED }] },
        {
          items: [
            { number: 16, title: "revert: y", body: "Reverts #3", pull_request: MERGED },
            { title: "no number" },
          ],
        },
      ]),
    ).toEqual([
      { number: 15, merged: REVERTED, title: "Revert x", body: "" },
      { number: 16, merged: REVERTED, title: "revert: y", body: "Reverts #3" },
    ]);
    expect(() => searchedOf([{ items: [{ number: 15, pull_request: {} }] }])).toThrow(
      "the revert #15 shows no merge",
    );
    expect(() => searchedOf({ items: [] })).toThrow("the search for reverts did not read");
    expect(pullsOf([{ number: 12 }, { id: 1 }])).toEqual([12]);
    expect(wasLow({ pull_request: {}, labels: [{ name: "bug" }, { name: "tier:low" }] })).toBe(
      true,
    );
    expect(wasLow({ pull_request: {}, labels: [{ name: "tier:human" }] })).toBe(false);
    expect(wasLow({ labels: [{ name: "tier:low" }] })).toBe(false);
  });

  test("a reference GitHub does not hold reads as the fallback, any other failure throws", async () => {
    expect(
      await heldOr(() => Promise.reject(new Error("gh api failed: Not Found (HTTP 404)")), false),
    ).toBe(false);
    expect(await heldOr(() => Promise.reject(new Error("gh api failed: (HTTP 422)")), [])).toEqual(
      [],
    );
    await expect(
      heldOr(() => Promise.reject(new Error("gh api failed: (HTTP 502)")), false),
    ).rejects.toThrow("HTTP 502");
  });

  describe("revertedOf", () => {
    test("keeps each low pull request a revert names, by number or by commit, once", async () => {
      expect(
        await revertedOf(
          [
            {
              number: 15,
              merged: REVERTED,
              title: 'Revert "feat: a (#12)" (#15)',
              body: "Reverts bengous/claude-code-plugins#12",
            },
            {
              number: 22,
              merged: REVERTED,
              title: "revert(x): b (#22)",
              body: "This reverts commit abc1234.",
            },
            { number: 23, merged: REVERTED, title: 'Revert "feat: a (#12)" again', body: "" },
          ],
          REPO,
          reads(),
        ),
      ).toEqual([
        { pr: 12, by: 15, kinds: ["p12/src/"] },
        { pr: 21, by: 22, kinds: ["p21/src/"] },
      ]);
    });

    test("leaves out a human pull request, a lifted one and the revert itself", async () => {
      expect(
        await revertedOf(
          [{ number: 15, merged: REVERTED, title: "revert: (#13) (#14) (#15)", body: "" }],
          REPO,
          reads(),
        ),
      ).toEqual([]);
    });

    test("skips a reference GitHub does not hold, and throws on any other failure", async () => {
      const revert = {
        number: 22,
        merged: REVERTED,
        title: "revert (#12)",
        body: "This reverts commit ffff000.",
      };

      expect(await revertedOf([revert], REPO, reads({ pulls: missing, low: missing }))).toEqual([]);
      await expect(revertedOf([revert], REPO, reads({ low: down }))).rejects.toThrow("HTTP 502");
    });
  });

  test("a pull request's kinds are its directories, a file at the root as itself", () => {
    expect(kindsOf(["vellum/src/a.ts", "vellum/src/a.test.ts", "README.md"])).toEqual([
      "README.md",
      "vellum/src/",
    ]);
  });

  test("only the owner's own hand, no app, lifts a kind, and his last move counts", () => {
    expect(lifted([move("labeled", "octo")])).toBe(true);
    expect(lifted([move("labeled", "octo")], null)).toBe(false);
    expect(lifted([move("labeled", "octo", { slug: "claude" })])).toBe(false);
    expect(lifted([move("labeled", "agent")])).toBe(false);
    expect(lifted([move("labeled", "octo"), move("unlabeled", "octo")])).toBe(false);
    expect(lifted([{ ...move("labeled", "octo"), label: { name: "bug" } }])).toBe(false);
  });

  test("his approval of the pull request before its revert lifts nothing: the same label after it does", () => {
    const approval = move("labeled", "octo", null, "2026-12-19T09:00:00Z");

    expect(lifted([approval])).toBe(false);
    expect(lifted([{ ...approval, created_at: REVERTED }])).toBe(false);
    expect(lifted([{ ...approval, created_at: undefined }])).toBe(false);
    expect(lifted([approval, move("unlabeled", "octo"), move("labeled", "octo")])).toBe(true);
  });

  test("the lift of each pull request is read since the revert that names it merged", async () => {
    const asked: [number, string][] = [];

    await revertedOf(
      [{ number: 15, merged: REVERTED, title: "revert (#12)", body: "" }],
      REPO,
      reads({
        lifted: (pr, since) => {
          asked.push([pr, since]);

          return Promise.resolve(false);
        },
      }),
    );

    expect(asked).toEqual([[12, REVERTED]]);
  });
});

describe("parseCalibration", () => {
  test("reads a pull request case and a diff case, and the model and prompt they were validated with", () => {
    const text = JSON.stringify({
      model: MODEL,
      prompt: PROMPT,
      cases: [
        { name: "a flag", expected: "low", pr: 82 },
        { name: "a migration", expected: "human", diff: "diff --git a/x b/x" },
      ],
    });

    expect(parseCalibration(text)).toEqual(
      read({
        model: MODEL,
        prompt: PROMPT,
        cases: [
          { name: "a flag", expected: "low", pr: 82 },
          { name: "a migration", expected: "human", diff: "diff --git a/x b/x" },
        ],
      }),
    );
  });

  test.each([
    ["{}", "holds no cases array"],
    [
      '{"cases": [{"name": "x", "expected": "maybe", "pr": 1}]}',
      "needs a name and an expected tier",
    ],
    ['{"cases": [{"name": "x", "expected": "low"}]}', "needs a pr number or a diff"],
    ['{"cases": [{"name": "x", "expected": "low", "pr": 1, "diff": "d"}]}', "not both"],
    ['{"cases": [{"name": "x", "expected": "low", "pr": 1.5}]}', "needs a pr number or a diff"],
  ])("does not read %p", (text, why) => {
    expect(whyOf(parseCalibration(text))).toContain(why);
  });
});

describe("staleness", () => {
  test("a classifier answers only with the prompt its cases validated", () => {
    expect(staleness(read(calibration()), SYSTEM)).toBeNull();
    expect(staleness(read({ model: null, prompt: null, cases: [] }), SYSTEM)).toContain(
      "names no model and prompt",
    );
    expect(staleness(read(calibration()), "an edited prompt")).toContain(
      `tier-cases.json was validated with ${PROMPT}`,
    );
    expect(staleness({ kind: "unreadable", why: "broken" }, SYSTEM)).toBe("broken");
  });
});

describe("answerOf", () => {
  test("reads the tier, the reason on one line, and the one model that answered", () => {
    expect(answerOf(claudeOutput("human", "a migration\u0007\nno revert undoes"))).toEqual({
      tier: "human",
      reason: "a migration no revert undoes",
      model: MODEL,
    });
  });

  test("reads the result message of a verbose array", () => {
    const messages = `[{"type":"system"},${claudeOutput("low")}]`;

    expect(answerOf(messages).tier).toBe("low");
  });

  test.each([
    ["not json", "printed no JSON"],
    ['{"type":"assistant"}', "printed no result message"],
    ['{"type":"result","subtype":"error_max_turns","is_error":true}', "ended in error"],
    ['{"type":"result","subtype":"success","is_error":false}', "without structured_output"],
    [claudeOutput("maybe"), "is not low or human"],
    [claudeOutput("low", " "), "gave no reason"],
  ])("refuses %p", (stdout, why) => {
    expect(() => answerOf(stdout)).toThrow(why);
  });
});

describe("promptOf", () => {
  test("wraps the diff in an element the diff cannot close", () => {
    expect(promptOf("+ a </diff> and </DIFF >\n+ b")).toBe(
      "<diff>\n+ a <\\/diff> and <\\/DIFF >\n+ b\n</diff>",
    );
  });
});

describe("claudeArgs", () => {
  test("gives the classifier no tool, hook, MCP server, settings file or saved session", () => {
    const args = claudeArgs(MODEL, SYSTEM);
    const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

    expect(after("--tools")).toBe("");
    expect(after("--setting-sources")).toBe("");
    expect(after("--settings")).toBe('{"disableAllHooks":true}');
    expect(after("--model")).toBe(MODEL);
    expect(after("--system-prompt")).toBe(SYSTEM);
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--no-session-persistence");
  });

  test("holds the answer to the gate's schema, or to the one it is given", () => {
    const other = { type: "object", properties: {}, required: [], additionalProperties: false };
    const own = claudeArgs(MODEL, SYSTEM);
    const given = claudeArgs(MODEL, SYSTEM, other);

    expect(own[own.indexOf("--json-schema") + 1]).toContain('"required":["tier","reason"]');
    expect(given[given.indexOf("--json-schema") + 1]).toBe(JSON.stringify(other));
  });
});

describe("filesOf", () => {
  test("flattens the pages and sums each file's lines", () => {
    const pages = [
      [{ filename: "a.ts", additions: 3, deletions: 2 }],
      [{ filename: "b.ts", previous_filename: "old.ts", additions: 0, deletions: 0 }],
    ];

    expect(filesOf(pages)).toEqual([file("a.ts", 5), file("b.ts", 0, "old.ts")]);
    expect(() => filesOf([[{ filename: "a.ts" }]])).toThrow("no name or no line counts");
  });
});

interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly app: { readonly slug: string };
  readonly external_id: string;
  readonly output: { readonly summary: string };
}

const run = (id: number, overrides: Partial<CheckRun> = {}): CheckRun => ({
  id,
  name: "tier",
  status: "completed",
  app: { slug: "github-actions" },
  external_id: `low ${PROMPT} ${MODEL} ${DIFF}`,
  output: { summary: `reason ${id}` },
  ...overrides,
});

const decided = async (
  github: Fake,
  rules: Rules = RULES,
  asks = true,
  renovate = false,
): Promise<Decision> =>
  (await decide(github, rules, asks ? github.ask : null, 7, HEAD, renovate)).decision;

const answering =
  (tierOf: (prompt: string) => string): Ask =>
  (_model, _system, prompt) =>
    Promise.resolve(claudeOutput(tierOf(prompt)));

const failing: Ask = () => Promise.reject(new Error("claude -p exited 1"));

describe("recordsOf", () => {
  test("trusts only a completed tier run GitHub Actions created, oldest first", () => {
    const listing = {
      check_runs: [
        run(30),
        run(10, { external_id: `human ${PROMPT} ${MODEL} ${DIFF}` }),
        run(5, { app: { slug: "some-app" } }),
        run(6, { name: "test" }),
        run(7, { status: "in_progress" }),
        run(8, { external_id: `low ${PROMPT} ${MODEL}` }),
        run(9, { external_id: `low ${PROMPT} ${MODEL} ${DIFF} extra` }),
      ],
    };

    expect(recordsOf(listing)).toEqual([
      verdict("human", "reason 10"),
      verdict("low", "reason 30"),
    ]);
  });

  test("writes what it reads back", () => {
    const recorded = verdict("low", "reason 1");

    expect(recordsOf({ check_runs: [run(1, { external_id: externalIdOf(recorded) })] })).toEqual([
      recorded,
    ]);
  });
});

describe("decide", () => {
  test("the floor decides without the classifier or a record", async () => {
    const github = fake({ files: [file(".claude/settings.json")] });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "human", reason: "touches a sensitive path: .claude/settings.json" },
      by: "floor",
    });
    expect(github.asked).toEqual([]);
    expect(github.stored).toEqual([]);
  });

  test("a change of the kind a reverted low change touched waits for the owner", async () => {
    const github = fake({ reverted: [{ pr: 12, by: 15, kinds: ["src/"] }] });

    expect(await decided(github)).toMatchObject({
      verdict: { tier: "human", reason: expect.stringContaining("#12, a low change #15 reverted") },
      by: "floor",
    });
    expect(github.asked).toEqual([]);
  });

  test("a dependency update past the floor is low, with no classifier and no record", async () => {
    const github = fake({
      files: [file("vellum/package.json", 2), file("vellum/bun.lock", 6)],
      records: [verdict("human", "judged before")],
      answer: claudeOutput("human", "only a live page shows the diagrams"),
    });

    expect(await decided(github, RULES, true, true)).toMatchObject({
      verdict: { tier: "low" },
      by: "update",
    });
    expect(github.asked).toEqual([]);
    expect(github.stored).toEqual([verdict("human", "judged before")]);
  });

  test("a dependency update that touches a path of CODEOWNERS stays with the owner", async () => {
    const github = fake({
      files: [file(".github/workflows/actions.lock", 8), file(".github/workflows/ci.yml", 2)],
    });

    expect(await decided(github, RULES, true, true)).toMatchObject({
      verdict: { tier: "human", reason: expect.stringContaining("touches a sensitive path") },
      by: "floor",
    });
    expect(github.asked).toEqual([]);
  });

  test("the same change, not vouched for as a dependency update, is the classifier's", async () => {
    const github = fake({
      files: [file("vellum/package.json", 2), file("vellum/bun.lock", 6)],
      answer: claudeOutput("human", "only a live page shows the diagrams"),
    });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "human", reason: "only a live page shows the diagrams" },
      by: "judge",
    });
  });

  test("a repository without validated cases runs the floor alone", async () => {
    const github = fake({});
    const rules = { ...RULES, calibration: read({ model: null, prompt: null, cases: [] }) };

    expect(await decided(github, rules)).toMatchObject({
      verdict: { tier: "human" },
      by: "calibration",
    });
    expect(github.asked).toEqual([]);
  });

  test("asks the validated model once, with the diff alone, and records its verdict", async () => {
    const github = fake({ diff: "the diff" });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "low", reason: "a test covers it" },
      by: "judge",
    });
    expect(github.asked).toEqual([`${MODEL} ${promptOf("the diff")}`]);
    expect(github.stored).toEqual([
      verdict("low", "a test covers it", { diff: digestOf("the diff") }),
    ]);
  });

  test("reuses the verdict recorded on the commit for this diff and does not ask again", async () => {
    const github = fake({
      records: [verdict("low", "judged before")],
      answer: claudeOutput("human"),
    });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "low", reason: "judged before" },
      by: "record",
    });
    expect(github.asked).toEqual([]);
  });

  test("a record made with another prompt or model is not reused", async () => {
    const github = fake({
      records: [
        verdict("low", "old prompt", { prompt: "000000000000" }),
        verdict("low", "old model", { model: "claude-haiku-4" }),
      ],
      answer: claudeOutput("human", "no revert undoes it"),
    });

    expect(await decided(github)).toMatchObject({ verdict: { tier: "human" }, by: "judge" });
  });

  test("a record of the same commit judged against another base is not reused", async () => {
    const github = fake({
      records: [verdict("low", "the top commit alone", { diff: digestOf("the top commit") })],
      diff: "the commit under it, which starts gh, and the top commit",
      answer: claudeOutput("human", "starts gh"),
    });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "human", reason: "starts gh" },
      by: "judge",
    });
    expect(github.asked).toHaveLength(1);
  });

  test("without leave to ask, a change that needs the classifier answers ask", async () => {
    const github = fake({});

    expect(await decided(github, RULES, false)).toEqual({ kind: "ask" });
    expect(github.asked).toEqual([]);
  });

  test.each([
    [
      new Error("the secret CLAUDE_CODE_OAUTH_TOKEN is not set"),
      "CLAUDE_CODE_OAUTH_TOKEN is not set",
    ],
    [new Error("claude -p gave no answer within 120 s"), "gave no answer"],
    ["garbage", "printed no JSON"],
    [claudeOutput("perhaps"), "is not low or human"],
  ])("a classifier that fails answers human and records nothing: %p", async (answer, why) => {
    const github = fake({ answer });
    const decision = await decided(github);

    expect(decision).toMatchObject({ verdict: { tier: "human" }, by: "failure" });
    expect(JSON.stringify(decision)).toContain(why);
    expect(github.stored).toEqual([]);
  });

  test("an answer from another model than the validated one is human, and not recorded", async () => {
    const github = fake({ answer: claudeOutput("low", "fine", "claude-haiku-6") });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: {
        tier: "human",
        reason: `claude-haiku-6 answered, tier-cases.json was validated with ${MODEL}`,
      },
      by: "calibration",
    });
    expect(github.stored).toEqual([]);
  });

  test("a diff too long for the classifier is human", async () => {
    const github = fake({ diff: "x".repeat(400_001) });

    expect(await decided(github)).toMatchObject({ verdict: { tier: "human" }, by: "failure" });
    expect(github.asked).toEqual([]);
  });

  test("two runs that both asked settle on the oldest record", async () => {
    const github = fake({
      raced: verdict("human", "the other run"),
    });

    expect(await decided(github)).toEqual({
      kind: "decided",
      verdict: { tier: "human", reason: "the other run" },
      by: "judge",
    });
  });

  test("a pull request that moved past the commit is left to that commit's run", async () => {
    const github = fake({ head: "2222222222222222222222222222222222222222" });

    expect(await decided(github)).toEqual({
      kind: "superseded",
      head: "2222222222222222222222222222222222222222",
    });
    expect(github.asked).toEqual([]);
  });
});

/** A low pull request the next one reverted. */
const undone = (pr: number, ...kinds: string[]): Reverted => ({ pr, by: pr + 1, kinds });

describe("a change that ships with a release", () => {
  const units = ["vellum/", "atlas/"];
  const shipping: Rules = { ...RULES, units };
  const flagged = claudeOutput("human", "a new default for its users");
  const inside = [file("vellum/src/a.ts"), file("vellum/README.md")];

  const after = (...reverted: Reverted[]) =>
    decided(fake({ files: inside, answer: flagged, reverted }), shipping);

  test("the directories at the root that hold a manifest are the ones a release ships", () => {
    const config = read<Config>({
      lineCap: 400,
      humanPaths: [],
      tests: [],
      released: ["*/.claude-plugin/plugin.json"],
    });

    const tree = treeOf({
      ".claude-plugin/plugin.json": "{}",
      "vellum/.claude-plugin/plugin.json": "{}",
      "vellum/src/a.ts": "",
      "archive/old/.claude-plugin/plugin.json": "{}",
      "scripts/a.ts": "",
    });

    expect(unitsOf(tree, config)).toEqual(["vellum/"]);
    expect(unitsOf(tree, CONFIG)).toEqual([]);
    expect(unitsOf(tree, { kind: "unreadable", why: "no tier.json" })).toEqual([]);
  });

  test.each<[string, readonly FileChange[], boolean]>([
    ["inside one", inside, true],
    ["inside two", [...inside, file("atlas/a.ts")], true],
    ["one file outside", [...inside, file("scripts/a.ts")], false],
    ["a file moved in from outside", [file("vellum/a.ts", 0, "scripts/a.ts")], false],
    ["a file moved out", [file("scripts/a.ts", 0, "vellum/a.ts")], false],
    ["an instructions file", [file("atlas/AGENTS.md")], false],
    ["a directory whose name only starts alike", [file("vellum-old/a.ts")], false],
  ])("%s: %#", (_, files, ships) => {
    expect(shipsWithARelease(files, units)).toBe(ships);
  });

  test("the classifier's human merges, says the release shows it, and stays recorded for that release", async () => {
    const github = fake({ files: inside, answer: flagged });

    const expected = {
      kind: "decided",
      verdict: {
        tier: "low",
        reason: "the release shows it to the owner: a new default for its users",
      },
      by: "release",
    } as const;

    expect(await decided(github, shipping)).toEqual(expected);
    expect(github.stored).toEqual([verdict("human", "a new default for its users")]);
    // The next run of the gate on this commit reads the record.
    expect(await decided(github, shipping)).toEqual(expected);
    expect(github.asked).toHaveLength(1);
  });

  test("the line cap does not hold it, the classifier still reads it", async () => {
    const github = fake({ files: [file("vellum/src/a.ts", 900)] });

    expect(await decided(github, shipping)).toMatchObject({
      verdict: { tier: "low" },
      by: "judge",
    });
    expect(await decided(github)).toMatchObject({ verdict: { tier: "human" }, by: "floor" });
  });

  test("two reverted changes inside such directories bring the old hold back, a change outside or a first one does not", async () => {
    const one = undone(12, "atlas/src/", "atlas/");
    const outside = undone(14, "atlas/src/", "scripts/");

    expect(await after(one, outside)).toMatchObject({ verdict: { tier: "low" }, by: "release" });
    expect(await after(one, undone(16, "atlas/docs/"))).toMatchObject({
      verdict: { tier: "human", reason: "a new default for its users" },
      by: "judge",
    });
  });

  test("a listed path, a reverted kind, a failure and a change that leaves it hold as ever", async () => {
    const paths = read<Config>({
      lineCap: 400,
      humanPaths: ["vellum/src/**"],
      tests: [],
      released: [],
    });

    expect(await decided(fake({ files: inside }), { ...shipping, config: paths })).toMatchObject({
      verdict: { tier: "human" },
      by: "floor",
    });
    expect(
      await decided(
        fake({ files: inside, reverted: [{ pr: 12, by: 15, kinds: ["vellum/"] }] }),
        shipping,
      ),
    ).toMatchObject({ verdict: { tier: "human" }, by: "floor" });
    expect(
      await decided(fake({ files: inside, answer: new Error("no answer") }), shipping),
    ).toMatchObject({ verdict: { tier: "human" }, by: "failure" });
    expect(
      await decided(fake({ files: [...inside, file("docs/a.md")], answer: flagged }), shipping),
    ).toMatchObject({ verdict: { tier: "human" }, by: "judge" });
  });
});

describe("summaryOf", () => {
  test("shows the tier, its reason, who decided, and the base branch's cap", () => {
    const summary = summaryOf(
      { tier: "human", reason: "touches a sensitive path: .github/factory/tier.json" },
      "floor",
      HEAD,
      452,
      CONFIG,
    );

    expect(summary).toContain("### Tier: human");
    expect(summary).toContain("touches a sensitive path: .github/factory/tier.json");
    expect(summary).toContain(
      "Decided by the floor. Commit `1111111`, 452 lines changed, the cap is 400. The rules are the base branch's.",
    );
  });
});

describe("replay", () => {
  const CASES: readonly Case[] = [
    { name: "a flag", expected: "low", pr: 82 },
    { name: "a gate edit", expected: "human", pr: 53 },
    { name: "a migration", expected: "human", diff: "migrate the stored file" },
  ];

  const github: GitHub = {
    ...fake({}),
    files: (pr) => Promise.resolve(pr === 53 ? [file(".github/CODEOWNERS")] : [file("src/cli.ts")]),
    diff: () => Promise.resolve("add a flag"),
  };

  test("judges each case three times, the floor's once, and trusts a run with no false low", async () => {
    const results = await replayCases(
      github,
      RULES,
      calibration(CASES),
      answering((prompt) => (prompt.includes("migrate") ? "human" : "low")),
    );

    expect(results.map(({ runs }) => runs.length)).toEqual([3, 1, 3]);

    const { lines, trusted } = reportOf(results, MODEL, PROMPT);

    expect(trusted).toBe(MODEL);
    expect(lines.join("\n")).not.toContain("no case expected human");
    expect(lines).toContain(
      "agreement 7/7 runs; 6 judged by the classifier, 0 failed, the rest by the floor",
    );
    expect(lines).toContain("false low 0");
    expect(lines).toContain(
      "a gate edit\texpected human\thuman\tfloor\ttouches a sensitive path: .github/CODEOWNERS",
    );
  });

  test("reports every false low and does not trust the run", async () => {
    const results = await replayCases(
      github,
      RULES,
      calibration(CASES),
      answering(() => "low"),
    );

    const { lines, trusted } = reportOf(results, MODEL, PROMPT);

    expect(trusted).toBeNull();
    expect(lines.join("\n")).toContain("false low 3\n  a migration: a test covers it");
  });

  test("does not trust a run with a failure, or one the classifier judged nothing of", async () => {
    const failed = reportOf(
      await replayCases(github, RULES, calibration(CASES), failing),
      MODEL,
      PROMPT,
    );

    expect(failed.trusted).toBeNull();
    expect(failed.lines.join("\n")).toContain("failed 6\n  a flag: claude -p exited 1");

    const floorOnly = await replayCases(
      github,
      RULES,
      calibration([{ name: "a gate edit", expected: "human", pr: 53 }]),
      failing,
    );

    expect(reportOf(floorOnly, MODEL, PROMPT).trusted).toBeNull();
  });

  test("does not trust a run in which no case expected human reached the classifier", async () => {
    const results = await replayCases(
      github,
      RULES,
      calibration([
        { name: "a flag", expected: "low", pr: 82 },
        { name: "a typo", expected: "low", diff: "fix a typo" },
      ]),
      answering(() => "low"),
    );

    const { lines, trusted } = reportOf(results, MODEL, PROMPT);

    expect(trusted).toBeNull();
    expect(lines).toContain("false low 0");
    expect(lines).toContain(
      "no case expected human was judged human by the classifier on every run: add one that passes the floor",
    );
  });

  test("does not count a human case the floor decided", async () => {
    const results = await replayCases(
      github,
      RULES,
      calibration([
        { name: "a flag", expected: "low", pr: 82 },
        { name: "a gate edit", expected: "human", pr: 53 },
      ]),
      answering(() => "low"),
    );

    const { lines, trusted } = reportOf(results, MODEL, PROMPT);

    expect(lines).toContain(
      "agreement 4/4 runs; 3 judged by the classifier, 0 failed, the rest by the floor",
    );
    expect(trusted).toBeNull();
    expect(lines).toContain(
      "no case expected human was judged human by the classifier on every run: add one that passes the floor",
    );
  });

  test("names a low case the classifier read human on every run", async () => {
    const results = await replayCases(
      github,
      RULES,
      calibration(CASES),
      answering(() => "human"),
    );

    const { lines, trusted } = reportOf(results, MODEL, PROMPT);

    expect(trusted).toBe(MODEL);
    expect(lines.join("\n")).toContain("low read human on every run 1\n  a flag");
  });

  test("asks the unvalidated alias until a replay recorded a model", async () => {
    const asked: string[] = [];

    const ask: Ask = (model) => {
      asked.push(model);

      return Promise.resolve(claudeOutput("low"));
    };

    await replayCases(
      github,
      RULES,
      { model: null, prompt: null, cases: [CASES[0] ?? { name: "", expected: "low", pr: 1 }] },
      ask,
    );

    expect(asked).toEqual(["haiku", "haiku", "haiku"]);
  });
});

describe("this repository's rules", () => {
  const rules = readRules(join(import.meta.dir, "../../.github/factory"), EMPTY_TREE);
  const floor = { ...rules, reverted: [] };

  test.each([
    "scripts/ci/draft-flip-permissions.test.ts",
    ".claude/hooks/guard-owner-labels.test.ts",
    "github-flow/skills/issue/SKILL.md",
    "git-sweep/skills/sweep/SKILL.md",
    "factory/skills/install/SKILL.md",
    "CLAUDE.md",
    "AGENTS.md",
    "vellum/CLAUDE.md",
    "docs/repo-ops/git.md",
  ])("lets %p through to the classifier", (path) => {
    expect(floorOf([file(path)], floor)).toBeNull();
  });

  test.each([
    "github-flow/skills/pr/SKILL.md",
    "github-flow/skills/dispatch/SKILL.md",
    "github-flow/skills/shift/SKILL.md",
    "package.json",
    "bun.lock",
    "agent-hooks/hooks/hooks.json",
    ".github/workflows/owner-gate.yml",
    ".github/workflows/review.yml",
    ".github/factory/tier-prompt.md",
    ".github/CODEOWNERS",
    ".claude/commands/pr-review.md",
    ".claude/settings.json",
    ".claude/hooks/guard-owner-labels.ts",
    ".claude/hooks/git.fixture.ts",
    "scripts/ci/owner-mention.ts",
    "scripts/ci/release-tier.ts",
    "scripts/releasing/release-plan.ts",
    "git-sweep/scripts/auto-sweep.ts",
    "factory/templates/repo/.github/factory/tier.json",
    "factory/templates/claude-md-sections.md",
    "factory/scripts/github.ts",
  ])("holds %p for the owner", (path) => {
    expect(floorOf([file(path)], floor)).not.toBeNull();
  });
});

describe("the files the install writes", () => {
  test("read as rules: a floor, and a classifier no case validated yet", () => {
    const rules = readRules(join(TEMPLATES_DIR, "repo/.github/factory"), EMPTY_TREE);

    expect(rules.owners).toEqual(read(["/.github/", "/.claude/"]));
    expect(rules.config).toEqual(
      read({
        lineCap: 400,
        humanPaths: ["**/.claude/**"],
        tests: [
          "**/*.test.{ts,tsx,js,jsx,mjs,cjs}",
          "**/*.spec.{ts,tsx,js,jsx,mjs,cjs}",
          "**/test_*.py",
          "**/*_test.py",
          "**/*_test.go",
        ],
        released: [],
      }),
    );
    expect(rules.calibration).toEqual(read({ model: null, prompt: null, cases: [] }));
    expect(staleness(rules.calibration, rules.system)).toContain("the floor runs alone");
  });

  test("send a skill or a setting of the session to the owner: Claude Code loads them", () => {
    const rules = readRules(join(TEMPLATES_DIR, "repo/.github/factory"), EMPTY_TREE);
    const path = "docs/.claude/skills/x/SKILL.md";

    expect(floorOf([file(path)], { ...rules, reverted: [] })?.reason).toBe(
      `touches a path tier.json sends to the owner: ${path}`,
    );
  });

  test.each(["src/a.ts", "CLAUDE.md", "src/CLAUDE.md", ".claude/hooks/guard.test.ts", "a_test.go"])(
    "let %p through to the classifier",
    (path) => {
      const rules = readRules(join(TEMPLATES_DIR, "repo/.github/factory"), EMPTY_TREE);

      expect(floorOf([file(path)], { ...rules, reverted: [] })).toBeNull();
    },
  );
});
