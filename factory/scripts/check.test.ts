import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { digestOf } from "../templates/repo/.github/factory/tier.ts";
import {
  actionsOf,
  bypassOf,
  type Ci,
  ciNameOf,
  evaluate,
  type Facts,
  format,
  parseRepositoryLines,
  parseWorkflow,
  placeOf,
  repoArgument,
  requiredFiles,
  SECRETS,
  tally,
  tierStalenessOf,
  VERIFY_HOOK,
  VERIFY_SKILL,
} from "./check.ts";
import { DECLARED_SETUP, ENVIRONMENT, SETUP_SCRIPT } from "./environment.ts";
import { type GhAnswer, LABELS, parseRuleLines } from "./gh.ts";
import { APP_SECRETS, type AppEnvironment, appEnvironmentOf, RENEWAL_DAYS } from "./github.ts";
import { CLAUDE_MD_SECTIONS, readTemplates, REPO_PREFIX, TEMPLATES_DIR } from "./templates.ts";

const CI_WORKFLOW = `name: CI
on:
  pull_request:
  merge_group:
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
`;

const CI: Ci = {
  kind: "read",
  name: "CI",
  workflow: parseWorkflow(CI_WORKFLOW) ?? {
    events: new Set(),
    pushBranches: null,
    checks: new Set(),
    pathFiltered: [],
  },
};

const TEMPLATES = new Map(readTemplates().map(({ path, content }) => [path, content]));

const textOf = (path: string): string => {
  if (path === VERIFY_SKILL) return "---\nname: verify\ndescription: Verify a change.\n---\n";

  if (path === "CLAUDE.md") return TEMPLATES.get(CLAUDE_MD_SECTIONS) ?? "";

  return TEMPLATES.get(`${REPO_PREFIX}${path}`) ?? "{}";
};

const FILES = new Map(requiredFiles().map((path) => [path, textOf(path)]));

const COMPLETE: Facts = {
  repo: "o/r",
  defaultBranch: "main",
  isPrivate: false,
  allowAutoMerge: true,
  allowSquashMerge: true,
  interactionLimit: {
    kind: "set",
    limit: "collaborators_only",
    origin: "repository",
    ends: "2027-06-04",
    daysLeft: 165,
  },
  labels: new Set([...LABELS.map(({ name }) => name), "bug"]),
  files: FILES,
  hooksInstalled: true,
  pluginOn: true,
  ci: CI,
  tierStale: null,
  workflowToken: "read",
  rules: parseRuleLines(
    [
      "ruleset 7",
      "applies 7",
      "threads",
      "ruleset 7",
      "applies 7",
      "check test",
      "check review",
      "check owner-gate",
      "pinned 15368 test",
      "pinned 15368 review",
      "pinned 15368 owner-gate",
      "check owner-gate (signed)",
      "pinned 5595908 owner-gate (signed)",
      "ruleset 7",
      "applies 7",
    ].join("\n"),
  ),
  bypass: { kind: "read", rulesets: [] },
  actions: { kind: "read", enabled: true, allowed: "all" },
  secrets: { kind: "listed", names: new Set(["CLAUDE_CODE_OAUTH_TOKEN", "ROUTINE_FIRE_TOKEN"]) },
  environment: {
    kind: "read",
    policies: ["branch main"],
    secrets: { kind: "listed", names: new Set(["AGENTS_APP_ID", "AGENTS_APP_KEY"]) },
  },
};

const QUEUE = parseRuleLines(
  "ruleset 7\nthreads\ncheck test\ncheck review\ncheck owner-gate\npinned 15368 test\npinned 15368 review\npinned 15368 owner-gate\npinned 5595908 owner-gate (signed)\nqueue\n",
);

const withFile = (path: string, text: string): Facts => ({
  ...COMPLETE,
  files: new Map([...FILES, [path, text]]),
});

const NO_RULES = parseRuleLines("");

/** The items that keep the check from passing, those not visible with their reason. */
const missing = (facts: Facts): string[] =>
  evaluate(facts)
    .filter((item) => !item.ok)
    .map(({ name, hidden }) => (hidden === undefined ? name : `not visible: ${name}: ${hidden}`));

describe("evaluate", () => {
  test("a repository set up like the trial is all ok", () => {
    expect(missing(COMPLETE)).toEqual([]);
  });

  test("every label of the factory's states is asked for", () => {
    expect(missing({ ...COMPLETE, labels: new Set() })).toEqual([
      "label ready",
      "label in-progress",
      "label needs-human",
      "label trunk-red",
      "label tier:low",
      "label tier:human",
      "label human-approved",
    ]);
    expect(format(evaluate({ ...COMPLETE, labels: new Set() }))).toContain(
      "missing  label human-approved: github.ts apply --repo o/r",
    );
  });

  test("names each file the default branch lacks, the tier script and the verify skill included", () => {
    const files = new Map(
      [...FILES].filter(
        ([path]) => !path.includes("tier") && !path.includes("verify") && path !== "CLAUDE.md",
      ),
    );

    expect(missing({ ...COMPLETE, files })).toEqual([
      ".claude/hooks/require-verify.sh on main",
      ".github/factory/tier-cases.json on main",
      ".github/factory/tier-prompt.md on main",
      ".github/factory/tier.json on main",
      ".github/factory/tier.ts on main",
      ".claude/skills/verify/SKILL.md on main",
      "CLAUDE.md on main",
    ]);
    expect(format(evaluate({ ...COMPLETE, files }))).toContain(
      "missing  .claude/skills/verify/SKILL.md on main: record the verify recipe, step 4 of /factory:install, then land it on main",
    );
  });

  test("sends a missing declaration file to install.ts environment, the one subject that writes it", () => {
    const files = new Map([...FILES].filter(([path]) => !path.startsWith(".github/factory/")));
    const lines = format(evaluate({ ...COMPLETE, files }));

    expect(lines).toContain(
      `missing  ${ENVIRONMENT} on main: run install.ts environment, then land it on main`,
    );
    expect(lines).toContain(
      `missing  ${DECLARED_SETUP} on main: run install.ts environment, then land it on main`,
    );
    expect(lines).toContain(
      `missing  ${SETUP_SCRIPT} on main: run install.ts environment, then land it on main`,
    );
    expect(lines).toContain(
      "missing  .github/factory/tier.ts on main: run install.ts repo, then land it on main",
    );
  });

  test("requires the factory's workflows and the settings file among the files", () => {
    expect(requiredFiles()).toEqual(
      expect.arrayContaining([
        ".github/workflows/conflict.yml",
        ".github/workflows/trunk-red.yml",
        ".github/workflows/unclaim.yml",
        ".github/workflows/owner-gate.yml",
        ".claude/settings.json",
      ]),
    );
  });

  test("a settings file without the factory's hooks is missing them", () => {
    expect(missing({ ...COMPLETE, hooksInstalled: false })).toEqual([
      ".claude/settings.json runs the factory's hooks and holds its deny rules",
    ]);
  });

  test("a settings file that leaves the github-flow plugin off is missing it, with the entry to set", () => {
    expect(missing({ ...COMPLETE, pluginOn: false })).toEqual([
      ".claude/settings.json turns on the github-flow plugin, from its marketplace's main branch",
    ]);
    expect(format(evaluate({ ...COMPLETE, pluginOn: false }))).toContain(
      "true for the plugin: install.ts repo keeps a value the file already holds",
    );
  });

  test("a repository without a merge queue is all ok, and its line says what stands in for it", () => {
    expect(format(evaluate(COMPLETE))).toContain(
      "ok       main has no merge queue: a pull request merges once its checks pass; conflict.yml marks one that conflicts, and trunk-red.yml has a red main repaired",
    );
  });

  test("a merge queue is missing its removal: the App cannot sign the owner-gate of a merge group", () => {
    const items = evaluate({ ...COMPLETE, rules: QUEUE });

    expect(missing({ ...COMPLETE, rules: QUEUE })).toEqual([
      "main has no merge queue, on which owner-gate (signed) never reports",
    ]);
    expect(format(items)).toContain(
      "remove the merge_queue rule from the ruleset at https://github.com/o/r/settings/rules",
    );
    expect(format(items)).toContain("ok       main has a merge queue\n");
  });

  test("a bare ruleset, no auto-merge and no secret are each missing with their fix", () => {
    const bare: Facts = {
      ...COMPLETE,
      allowAutoMerge: false,
      rules: NO_RULES,
      secrets: { kind: "listed", names: new Set() },
    };

    const text = format(evaluate(bare));

    for (const line of [
      "missing  main requires the check test from GitHub Actions: github.ts apply --repo o/r",
      "missing  main requires the check review from GitHub Actions: github.ts apply --repo o/r",
      "missing  main requires the check owner-gate from GitHub Actions: github.ts apply --repo o/r",
      "missing  main requires resolved review threads: github.ts apply --repo o/r",
      "missing  auto-merge allowed: github.ts apply --repo o/r",
      'missing  secret CLAUDE_CODE_OAUTH_TOKEN: the owner\'s gesture "the secret CLAUDE_CODE_OAUTH_TOKEN", which github.ts guide --repo o/r gives with its link',
      "missing  secret ROUTINE_FIRE_TOKEN: the owner's gesture \"the routine's API trigger and ROUTINE_FIRE_TOKEN\", which github.ts guide --repo o/r gives with its link",
      "missing  main requires the check owner-gate (signed) from the factory's App: github.ts apply --repo o/r --app-id <the App ID of the factory's App>, once the App's id and key are in the environment factory",
    ]) {
      expect(text).toContain(line);
    }
  });

  test("each missing rule of an existing ruleset is the automatic step's", () => {
    const items = evaluate({ ...COMPLETE, rules: parseRuleLines("ruleset 9\n") }).filter(
      (item) => !item.ok,
    );

    expect(items.map(({ name }) => name)).toEqual([
      "main requires the check test from GitHub Actions",
      "main requires the check review from GitHub Actions",
      "main requires the check owner-gate from GitHub Actions",
      "main requires resolved review threads",
      "main requires the check owner-gate (signed) from the factory's App",
    ]);
    expect(new Set(items.map(({ fix, kind }) => `${kind}: ${fix}`))).toEqual(
      new Set([
        "automatic: github.ts apply --repo o/r",
        "automatic: github.ts apply --repo o/r --app-id <the App ID of the factory's App>, once the App's id and key are in the environment factory: a check any workflow writes, under the name owner-gate, a pull request's workflow can forge",
      ]),
    );
  });

  test("an auto-merge setting the token cannot see is not visible, and not ok", () => {
    expect(missing({ ...COMPLETE, allowAutoMerge: null })).toEqual([
      "not visible: auto-merge allowed: GitHub does not show this setting to this token",
    ]);
  });

  test("a private repository is told what its workflows' token may do by default", () => {
    const text = format(evaluate({ ...COMPLETE, isPrivate: true }));

    expect(text).toContain(
      "ok       private repository: a workflow's token defaults to read. The factory's workflows declare what they need; a job of your own that reads more than the code, pull requests included, declares its permissions too",
    );
    expect(format(evaluate(COMPLETE))).not.toContain("private repository");
    expect(format(evaluate({ ...COMPLETE, isPrivate: true, workflowToken: null }))).toContain(
      "defaults to a level this token cannot see",
    );
  });

  test("says whether the classifier is trusted, and never counts it missing", () => {
    expect(format(evaluate(COMPLETE))).toContain(
      "ok       tier cases validated: the classifier judges what passes the floor",
    );
    expect(
      format(evaluate({ ...COMPLETE, tierStale: "the floor runs alone: tier-prompt.md is a" })),
    ).toContain(
      "ok       tier cases not validated, every change waits for the owner: the floor runs alone: tier-prompt.md is a",
    );
  });
});

describe("the scripts a workflow runs", () => {
  const GATE = ".github/workflows/owner-gate.yml";
  const SIGNER = ".github/factory/signed-check.ts";
  const MOVED = "scripts/ci/signed-check.ts";

  const moved = new Map([
    ...[...FILES].filter(([path]) => path !== SIGNER),
    [GATE, textOf(GATE).replaceAll(`bun ${SIGNER}`, `bun ./${MOVED}`)],
  ]);

  test("one the repository keeps elsewhere is asked for where the workflow runs it", () => {
    expect(missing({ ...COMPLETE, files: new Map([...moved, [MOVED, "// signs"]]) })).toEqual([]);

    expect(format(evaluate({ ...COMPLETE, files: moved }))).toContain(
      `missing  ${MOVED} on main: write the script ${GATE} runs, then land it on main`,
    );
  });

  test("one no workflow runs yet is asked for where the template puts it", () => {
    const older = new Map([...moved, [GATE, `# ${MOVED} signs it\njobs: {}\n`]]);

    expect(placeOf(SIGNER, older)).toBe(SIGNER);
    expect(placeOf(SIGNER, new Map())).toBe(SIGNER);
  });

  test("this repository's own are found in scripts/ci/", () => {
    const here = new Map(
      [GATE, ".github/workflows/review-relaunch.yml"].map((path) => [
        path,
        readFileSync(join(TEMPLATES_DIR, "../..", path), "utf8"),
      ]),
    );

    expect(placeOf(SIGNER, here)).toBe(MOVED);
    expect(placeOf(".github/factory/review-relaunch.ts", here)).toBe(
      "scripts/ci/review-relaunch.ts",
    );
  });
});

describe("what the required files say", () => {
  test("an older gate, review, CODEOWNERS, verify skill or CLAUDE.md is each missing with its fix", () => {
    const older: Facts = {
      ...COMPLETE,
      files: new Map([
        ...FILES,
        [".github/workflows/owner-gate.yml", "jobs:\n  gate:\n    run: echo approved\n"],
        [".github/workflows/review.yml", "jobs:\n  review: {}\n"],
        [".github/CODEOWNERS", "/.github/workflows/ @o\n# /.claude/ @o\n"],
        [VERIFY_SKILL, "---\nname: verify\ndisable-model-invocation: true\n---\n"],
        ["CLAUDE.md", "# Rules\n\nStop on needs-human.\n"],
      ]),
    };

    expect(missing(older)).toEqual([
      ".github/workflows/owner-gate.yml runs .github/factory/tier.ts and reads the label human-approved",
      ".github/workflows/review.yml names the label needs-human",
      ".github/workflows/owner-gate.yml judges a pull request against the default branch only",
      ".github/workflows/review.yml judges a pull request against the default branch only",
      ".github/CODEOWNERS lists /.github/, /.claude/, and path prefixes from the root alone",
      ".claude/skills/verify/SKILL.md carries no disable-model-invocation: true",
      "CLAUDE.md names the labels needs-human and human-approved",
    ]);

    const text = format(evaluate(older));

    for (const line of [
      "missing  .github/workflows/owner-gate.yml runs .github/factory/tier.ts and reads the label human-approved: remove it, run install.ts repo, which writes the template's (without --force, which overwrites every adapted file), then land it on main",
      "missing  .github/CODEOWNERS lists /.github/, /.claude/, and path prefixes from the root alone: add a line for each, owned by the owner, and remove every glob line and every path not written from the root: the owner gate reads path prefixes from the root alone, and holds every change for the owner when it meets another line, then land it on main",
      "missing  CLAUDE.md names the labels needs-human and human-approved: merge the factory's sections into CLAUDE.md, then land it on main",
    ]) {
      expect(text).toContain(line);
    }
  });

  test("an environment.json that holds a secret's value is missing, and its line says what to write", () => {
    const leaked = withFile(
      ENVIRONMENT,
      textOf(ENVIRONMENT).replace(
        '"environment_variables": {}',
        '"environment_variables": { "API_SECRET": "sk-live-1234" }',
      ),
    );

    expect(missing(leaked)).toEqual([
      ".github/factory/environment.json declares the network, the variables and the setup script, with no value on a variable named like a secret",
    ]);
    expect(format(evaluate(leaked))).toContain(
      "keeps the value <redacted>, its real value stays on claude.ai, then land it on main",
    );
    expect(format(evaluate(leaked))).not.toContain("sk-live-1234");
  });

  test("a verify hook from before the session's start record is missing, and its line says to replace it", () => {
    const older = withFile(
      VERIFY_HOOK,
      'case "${1:-}" in\n  record)\n    ;;\n  stop)\n    ;;\n  *)\n    echo "usage: require-verify.sh record|stop" >&2\n    ;;\nesac\n',
    );

    expect(missing(older)).toEqual([
      ".claude/hooks/require-verify.sh records the tree a session starts from",
    ]);
    expect(format(evaluate(older))).toContain(
      "remove it and run install.ts repo, which writes the template's",
    );
  });

  test("a declared setup script that does not run the clone's setup.sh is missing", () => {
    const copy = withFile(DECLARED_SETUP, "#!/usr/bin/env bash\napt-get install -y jq\n");

    expect(missing(copy)).toEqual([`${DECLARED_SETUP} runs the clone's ${SETUP_SCRIPT}`]);
    expect(format(evaluate(copy))).toContain("load it once in the environment's settings");
  });

  test("a setup script that installs no github-flow plugin is missing, with the step to add", () => {
    const bare = withFile(".github/factory/setup.sh", "#!/usr/bin/env bash\nexit 0\n");

    expect(missing(bare)).toEqual([
      ".github/factory/setup.sh installs the github-flow plugin, which a cloud session does not install from the settings, or names the claude.ai account's copy, github-flow@synced",
    ]);
    expect(format(evaluate(bare))).toContain("add the template's install_plugin step to it");
  });

  test("a setup script that leaves github-flow to the owner's claude.ai account, and says so, passes", () => {
    const account = "#!/usr/bin/env bash\n# The account's plugin: github-flow@synced.\nexit 0\n";

    expect(missing(withFile(SETUP_SCRIPT, account))).toEqual([]);
  });

  test("the templates and the CLAUDE.md sections pass, each with its own ok line", () => {
    const text = format(evaluate(COMPLETE));

    expect(text).toContain(
      "ok       .github/workflows/owner-gate.yml runs .github/factory/tier.ts and reads the label human-approved\n",
    );
    expect(text).toContain(
      "ok       .github/CODEOWNERS lists /.github/, /.claude/, and path prefixes from the root alone\n",
    );
    expect(text).toContain(
      "ok       .claude/skills/verify/SKILL.md carries no disable-model-invocation: true\n",
    );
  });

  test("a CODEOWNERS with the two lines and a glob line is missing: the owner gate does not read it", () => {
    expect(
      missing(withFile(".github/CODEOWNERS", "/.github/ @o\n/.claude/ @o\n*.js @o\n")),
    ).toEqual([
      ".github/CODEOWNERS lists /.github/, /.claude/, and path prefixes from the root alone",
    ]);
  });

  test("a verify skill with disable-model-invocation: false passes", () => {
    expect(
      missing(withFile(VERIFY_SKILL, "---\nname: verify\ndisable-model-invocation: false\n---\n")),
    ).toEqual([]);
  });
});

describe("the repository's settings", () => {
  test("squash merge disallowed is missing, and one the token cannot see not visible", () => {
    expect(format(evaluate({ ...COMPLETE, allowSquashMerge: false }))).toContain(
      "missing  squash merge allowed: github.ts apply --repo o/r",
    );
    expect(missing({ ...COMPLETE, allowSquashMerge: null })).toEqual([
      "not visible: squash merge allowed: GitHub does not show this setting to this token",
    ]);
  });

  test("a ruleset with a bypass actor is missing, and the automatic step empties it", () => {
    expect(
      format(evaluate({ ...COMPLETE, bypass: { kind: "read", rulesets: ["7", "9"] } })),
    ).toContain(
      "missing  main's rulesets have no bypass actor but an App on a signed-commits rule alone: github.ts apply --repo o/r, which empties those of the ruleset that targets main alone; another ruleset's, at https://github.com/o/r/settings/rules or in its organization's settings. The agents' App, whose commits are unsigned, may bypass a ruleset whose one rule requires signed commits",
    );
  });

  test("bypass actors the token cannot read are not visible, and not ok", () => {
    expect(
      missing({
        ...COMPLETE,
        bypass: { kind: "hidden", reason: "HTTP 403: Must have admin rights" },
      }),
    ).toEqual([
      "not visible: main's rulesets have no bypass actor but an App on a signed-commits rule alone: HTTP 403: Must have admin rights",
    ]);
  });

  test.each([
    [{ kind: "read", enabled: true, allowed: "all" }, "ok       GitHub Actions runs every action"],
    [
      { kind: "read", enabled: true, allowed: "selected" },
      "ok       GitHub Actions runs selected actions only: the owner checks that it allows actions/checkout, oven-sh/setup-bun and anthropics/claude-code-action",
    ],
    [
      { kind: "read", enabled: true, allowed: "local_only" },
      "missing  GitHub Actions runs actions/checkout, oven-sh/setup-bun and anthropics/claude-code-action: gh api -X PUT repos/o/r/actions/permissions -F enabled=true -f allowed_actions=all, or allow actions/checkout, oven-sh/setup-bun and anthropics/claude-code-action",
    ],
    [
      { kind: "read", enabled: false, allowed: "none" },
      "missing  GitHub Actions enabled: gh api -X PUT repos/o/r/actions/permissions",
    ],
    [
      { kind: "hidden", reason: "HTTP 403: Resource not accessible" },
      "not visible  GitHub Actions runs the workflows' actions: HTTP 403: Resource not accessible; run check.ts from a terminal whose gh may read it",
    ],
  ] as const)("actions %p", (actions, line) => {
    expect(format(evaluate({ ...COMPLETE, actions }))).toContain(line);
  });
});

const LIMIT_NAME =
  "interaction limit: collaborators alone comment, open issues and open pull requests";

const limitLineOf = (interactionLimit: Facts["interactionLimit"]): string | undefined =>
  format(evaluate({ ...COMPLETE, interactionLimit }))
    .split("\n")
    .find((line) => line.includes("interaction limit"));

const limitSet = (limit: string, daysLeft: number, origin = "repository") =>
  ({ kind: "set", limit, origin, ends: "2027-06-04", daysLeft }) as const;

describe("the interaction limit", () => {
  test("far from its end it is ok, with the day it ends", () => {
    expect(limitLineOf(limitSet("collaborators_only", RENEWAL_DAYS + 1))).toBe(
      `ok       ${LIMIT_NAME}, until 2027-06-04`,
    );
  });

  test("absent, wider than collaborators, or close to its end, it is missing with its fix", () => {
    expect(limitLineOf(limitSet("collaborators_only", RENEWAL_DAYS))).toBe(
      `missing  ${LIMIT_NAME} (it ends on 2027-06-04): github.ts apply --repo o/r`,
    );
    expect(limitLineOf({ kind: "none" })).toBe(
      `missing  ${LIMIT_NAME} (none is set): github.ts apply --repo o/r`,
    );
    expect(limitLineOf(limitSet("existing_users", 165))).toBe(
      `missing  ${LIMIT_NAME} (it is existing_users, wider than collaborators): github.ts apply --repo o/r`,
    );
  });

  test("set by the organization, its fix is the organization's own limit", () => {
    expect(limitLineOf(limitSet("collaborators_only", 3, "organization"))).toStartWith(
      `missing  ${LIMIT_NAME} (it ends on 2027-06-04): gh api -X PUT orgs/o/interaction-limits `,
    );
  });

  test("one the token cannot read is not visible, with no fix to follow", () => {
    expect(limitLineOf({ kind: "hidden", reason: "HTTP 403" })).toBe(
      `not visible  ${LIMIT_NAME}: HTTP 403; run check.ts from a terminal whose gh may read it`,
    );
  });

  test("a private repository has no line", () => {
    expect(limitLineOf(null)).toBeUndefined();
  });
});

describe("bypassOf", () => {
  test("names the rulesets that have a bypass actor, one App on signed commits alone aside", () => {
    expect(
      bypassOf([
        { id: "7", answer: { kind: "ok", stdout: "0\n" } },
        { id: "9", answer: { kind: "ok", stdout: "2\n" } },
        { id: "11", answer: { kind: "ok", stdout: "signatures\n" } },
      ]),
    ).toEqual({ kind: "read", rulesets: ["9"] });
    expect(bypassOf([])).toEqual({ kind: "read", rulesets: [] });
  });

  test("a ruleset the token cannot read, or whose actors it may not see, hides them", () => {
    expect(
      bypassOf([{ id: "7", answer: { kind: "failed", reason: "HTTP 404: Not Found" } }]),
    ).toEqual({
      kind: "hidden",
      reason: "HTTP 404: Not Found",
    });
    expect(bypassOf([{ id: "7", answer: { kind: "ok", stdout: "unknown\n" } }])).toEqual({
      kind: "hidden",
      reason: "this token may not read the bypass actors of ruleset 7",
    });
  });

  test("refuses an answer that is not a count", () => {
    expect(() => bypassOf([{ id: "7", answer: { kind: "ok", stdout: "[]\n" } }])).toThrow(
      "the ruleset 7 query printed",
    );
  });
});

describe("actionsOf", () => {
  test.each([
    ["true all\n", { kind: "read", enabled: true, allowed: "all" }],
    ["false none\n", { kind: "read", enabled: false, allowed: "none" }],
  ] as const)("%p", (stdout, actions) => {
    expect(actionsOf({ kind: "ok", stdout })).toEqual(actions);
  });

  test("a failed read hides the setting; an unknown answer is refused", () => {
    expect(actionsOf({ kind: "failed", reason: "HTTP 403" })).toEqual({
      kind: "hidden",
      reason: "HTTP 403",
    });
    expect(() => actionsOf({ kind: "ok", stdout: "yes\n" })).toThrow(
      "the actions permissions query printed",
    );
  });
});

function withWorkflow(text: string): Facts {
  const workflow = parseWorkflow(text);

  if (workflow === null) throw new Error("not a workflow");

  return { ...COMPLETE, ci: { kind: "read", name: "CI", workflow } };
}

describe("the CI workflow", () => {
  test("a workflow without a test job, off pull requests or off the trunk is reported", () => {
    expect(
      missing(withWorkflow("on:\n  push:\n    branches: [release]\njobs:\n  build: {}\n")),
    ).toEqual([
      'the CI workflow "CI" has a job that reports the check test',
      'the CI workflow "CI" runs on pull_request',
      'the CI workflow "CI" runs on push to main',
    ]);
  });

  test("a job named test by its name, and a push with no branch filter, count", () => {
    expect(
      missing(
        withWorkflow("on: [push, pull_request, merge_group]\njobs:\n  unit:\n    name: test\n"),
      ),
    ).toEqual([]);
  });

  test.each([
    ["a job test whose name reports another check", "  test:\n    name: Unit tests\n"],
    ["a matrix job test", "  test:\n    strategy:\n      matrix:\n        node: [20, 22]\n"],
    [
      "a matrix job named test",
      "  unit:\n    name: test\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n",
    ],
  ])("%s does not report the check test", (_, jobs) => {
    expect(missing(withWorkflow(`on: [push, pull_request, merge_group]\njobs:\n${jobs}`))).toEqual([
      'the CI workflow "CI" has a job that reports the check test',
    ]);
  });

  test("a paths filter on pull_request or push is missing: the required check never reports for a filtered change", () => {
    const facts = withWorkflow(
      "on:\n  pull_request:\n    paths: [src/**]\n  push:\n    paths-ignore: [docs/**]\n  merge_group:\n    paths: [src/**]\njobs:\n  test: {}\n",
    );

    expect(format(evaluate(facts))).toContain(
      'missing  the CI workflow "CI" has no paths filter on pull_request or push: remove paths and paths-ignore from on.pull_request and on.push: the required check test never reports on a change they filter out',
    );
    expect(
      missing(
        withWorkflow(
          "on:\n  pull_request:\n    branches: [main]\n  push:\n  merge_group:\njobs:\n  test: {}\n",
        ),
      ),
    ).toEqual([]);
  });

  test("a merge queue is to be removed, never fed by the CI workflow", () => {
    const facts = withWorkflow("on: [push, pull_request]\njobs:\n  test: {}\n");

    expect(missing({ ...facts, rules: QUEUE })).toEqual([
      "main has no merge queue, on which owner-gate (signed) never reports",
    ]);
    expect(missing(facts)).toEqual([]);
  });

  test("a trunk-red.yml that names no workflow, or one that does not exist, is reported", () => {
    expect(missing({ ...COMPLETE, ci: { kind: "unnamed" } })).toEqual([
      "trunk-red.yml names the CI workflow",
    ]);
    expect(missing({ ...COMPLETE, ci: { kind: "absent", name: "Build" } })).toEqual([
      'the CI workflow "Build", which trunk-red.yml listens to, exists',
    ]);
  });

  test("no fix has --force overwrite the files adapted to the repository", () => {
    const facts: Facts[] = [
      { ...COMPLETE, files: new Map([...COMPLETE.files].map(([path]) => [path, ""])) },
      { ...COMPLETE, ci: { kind: "unnamed" } },
      { ...COMPLETE, ci: { kind: "absent", name: "Build" } },
    ];

    const fixes = facts
      .flatMap((each) => evaluate(each))
      .flatMap(({ ok, fix }) => (!ok && fix.includes("install.ts repo") ? [fix] : []));

    expect(fixes.length).toBeGreaterThan(4);
    expect(fixes.filter((fix) => /with --force|repo --force/u.test(fix))).toEqual([]);
    expect(
      fixes.filter(
        (fix) => fix.includes("--ci") && !fix.includes("remove .github/workflows/trunk-red.yml"),
      ),
    ).toEqual([]);
  });

  test("ciNameOf reads the name the install wrote", () => {
    expect(ciNameOf('on:\n  workflow_run:\n    workflows: ["Build & test"]\n')).toBe(
      "Build & test",
    );
    expect(ciNameOf("on:\n  workflow_run:\n    workflows: [CI]\n")).toBeNull();
  });

  test("parseWorkflow refuses what is not a workflow", () => {
    expect(parseWorkflow("just: text")).toBeNull();
    expect(parseWorkflow(": : :")).toBeNull();
  });
});

describe("tierStalenessOf", () => {
  const PROMPT = "the prompt";
  const validated = `{"model": "claude-haiku-5-5", "prompt": "${digestOf(PROMPT)}", "cases": []}`;

  test("answers null for cases validated with this prompt", () => {
    expect(tierStalenessOf(validated, PROMPT)).toBeNull();
  });

  test.each([
    [validated, "an edited prompt", "tier-prompt.md is "],
    ['{"model": null, "prompt": null, "cases": []}', PROMPT, "names no model and prompt"],
    ["not json", PROMPT, "tier-cases.json is not JSON"],
    [null, PROMPT, ".github/factory/tier-cases.json is not on the default branch"],
    [validated, null, ".github/factory/tier-prompt.md is not on the default branch"],
  ])("names why the floor runs alone: %p, %p", (cases, prompt, why) => {
    expect(tierStalenessOf(cases, prompt)).toContain(why);
  });
});

describe("parseRuleLines", () => {
  test("keeps every repository ruleset and every check", () => {
    expect(
      parseRuleLines("ruleset 3\napplies 3\ncheck a b\napplies 3\nruleset 4\nqueue\napplies 5\n"),
    ).toEqual({
      checks: new Set(["a b"]),
      pinned: new Map(),
      threadsResolved: false,
      mergeQueue: true,
      repositoryRulesetIds: new Set(["3", "4"]),
      rulesetIds: new Set(["3", "5"]),
    });
  });

  test("reads the App a check is pinned to, under a name with spaces", () => {
    expect(parseRuleLines("pinned 5595908 owner-gate (signed)\n").pinned).toEqual(
      new Map([["owner-gate (signed)", "5595908"]]),
    );
  });

  test("refuses a line it does not know", () => {
    expect(() => parseRuleLines("deletion\n")).toThrow("a line it should not: deletion");
  });
});

describe("parseRepositoryLines", () => {
  test.each([
    ["main\ntrue\nfalse\ntrue\n", true, false, true],
    ["main\nfalse\ntrue\nfalse\n", false, true, false],
    ["main\nunknown\nfalse\nunknown\n", null, false, null],
    ["main\nnull\ntrue\nnull\n", null, true, null],
  ])("%p", (text, allowAutoMerge, isPrivate, allowSquashMerge) => {
    expect(parseRepositoryLines(text)).toEqual({
      defaultBranch: "main",
      allowAutoMerge,
      isPrivate,
      allowSquashMerge,
    });
  });

  test("refuses an answer missing a line", () => {
    expect(() => parseRepositoryLines("main\ntrue\nfalse\n")).toThrow(
      "the repository query printed",
    );
  });
});

describe("secrets the token cannot list", () => {
  test("each is reported not visible, with the reason, and not ok", () => {
    expect(
      missing({
        ...COMPLETE,
        secrets: { kind: "hidden", reason: "HTTP 403: Resource not accessible" },
      }),
    ).toEqual([
      "not visible: secret CLAUDE_CODE_OAUTH_TOKEN: HTTP 403: Resource not accessible",
      "not visible: secret ROUTINE_FIRE_TOKEN: HTTP 403: Resource not accessible",
      "not visible: AGENTS_APP_KEY is no repository secret: HTTP 403: Resource not accessible",
    ]);
  });

  test("the report calls none of them missing, and never says to delete a key it could not look for", () => {
    const report = format(
      evaluate({ ...COMPLETE, secrets: { kind: "hidden", reason: "HTTP 403: proxy" } }),
    );

    expect(report).toContain(
      "not visible  AGENTS_APP_KEY is no repository secret: HTTP 403: proxy; run check.ts from a terminal whose gh may read it\n",
    );
    expect(report).not.toContain("missing  ");
    expect(report).not.toContain("gh secret delete");
  });

  test("the App's secrets are read in the environment factory, not the repository", () => {
    expect(
      missing({
        ...COMPLETE,
        secrets: {
          kind: "listed",
          names: new Set(["CLAUDE_CODE_OAUTH_TOKEN", "ROUTINE_FIRE_TOKEN", "AGENTS_APP_ID"]),
        },
        environment: {
          kind: "read",
          policies: ["branch main"],
          secrets: { kind: "hidden", reason: "HTTP 403: Resource not accessible" },
        },
      }),
    ).toEqual([
      "not visible: secret AGENTS_APP_ID in the environment factory: HTTP 403: Resource not accessible",
      "not visible: secret AGENTS_APP_KEY in the environment factory: HTTP 403: Resource not accessible",
    ]);
  });
});

describe("the environment factory", () => {
  test("absent, it is the automatic step's, and its secrets the owner's guided gesture", () => {
    const items = evaluate({ ...COMPLETE, environment: { kind: "absent" } }).filter(
      (item) => !item.ok,
    );

    expect(items.map(({ name, kind, fix }) => `${kind}: ${name}: ${fix}`)).toEqual([
      "automatic: environment factory, which holds the App's key and deploys from main alone: github.ts apply --repo o/r",
      "guided: secret AGENTS_APP_ID in the environment factory: the owner's gesture \"the App's id and key in the environment factory\", which github.ts guide --repo o/r gives with its link",
      "guided: secret AGENTS_APP_KEY in the environment factory: the owner's gesture \"the App's id and key in the environment factory\", which github.ts guide --repo o/r gives with its link",
    ]);
  });

  test("another deployment policy is missing, and its fix names it", () => {
    expect(
      format(
        evaluate({
          ...COMPLETE,
          environment: {
            kind: "read",
            policies: ["branch main", "branch dev"],
            secrets: { kind: "listed", names: new Set(APP_SECRETS) },
          },
        }),
      ),
    ).toContain(
      "missing  environment factory deploys from main alone: delete the deployment policies branch dev with gh api -X DELETE repos/o/r/environments/factory/deployment-branch-policies/<id>, or at https://github.com/o/r/settings/environments",
    );
  });

  test("not visible, it is not ok and says why", () => {
    expect(
      missing({ ...COMPLETE, environment: { kind: "hidden", reason: "HTTP 403: proxy" } }),
    ).toEqual([
      "not visible: environment factory deploys from main alone: HTTP 403: proxy",
      "not visible: secret AGENTS_APP_ID in the environment factory: HTTP 403: proxy",
      "not visible: secret AGENTS_APP_KEY in the environment factory: HTTP 403: proxy",
    ]);
  });
});

describe("the report's count", () => {
  test("a repository set up counts every kind ok", () => {
    expect(tally(evaluate(COMPLETE))).toBe(
      "gestures: automatic 17/17 ok, guided 5/5 ok, owner's 45/45 ok",
    );
  });

  test("the last line of the report counts the kinds, each missing item in its own", () => {
    const report = format(
      evaluate({ ...COMPLETE, labels: new Set(), secrets: { kind: "listed", names: new Set() } }),
    );

    expect(report.split("\n").at(-1)).toBe(
      "gestures: automatic 10/17 ok, guided 3/5 ok, owner's 45/45 ok",
    );
  });

  test("it counts the items not visible apart, among those not ok", () => {
    const actions = { kind: "hidden", reason: "HTTP 403" } as const;

    expect(tally(evaluate({ ...COMPLETE, actions }))).toBe(
      "gestures: automatic 17/17 ok, guided 5/5 ok, owner's 44/45 ok; 1 not visible",
    );
  });
});

const ok = (stdout: string): GhAnswer => ({ kind: "ok", stdout });

describe("the owner gate a pull request cannot forge", () => {
  test("the App's key as a repository secret is named, with where it belongs", () => {
    const facts: Facts = {
      ...COMPLETE,
      secrets: { kind: "listed", names: new Set([...SECRETS.keys(), ...APP_SECRETS]) },
    };

    expect(missing(facts)).toEqual(["AGENTS_APP_KEY is no repository secret"]);
    expect(format(evaluate(facts))).toContain(
      "missing  AGENTS_APP_KEY is no repository secret: gh secret delete AGENTS_APP_KEY --repo o/r, once it is set in the environment factory",
    );
  });

  test("a ruleset whose signed check any App may write, or that lacks it, names the missing rule", () => {
    for (const pin of ["check owner-gate (signed)\n", "pinned 15368 owner-gate (signed)\n", ""]) {
      const rules = parseRuleLines(
        `ruleset 7\nthreads\ncheck test\ncheck review\ncheck owner-gate\npinned 15368 test\npinned 15368 review\npinned 15368 owner-gate\n${pin}`,
      );

      expect(missing({ ...COMPLETE, rules })).toEqual([
        "main requires the check owner-gate (signed) from the factory's App",
      ]);
    }
  });

  test("a required check any source may write, or one another App writes, is missing its pin to GitHub Actions", () => {
    for (const pin of ["", "pinned 5595908 review\n"]) {
      const rules = parseRuleLines(
        `ruleset 7\nthreads\ncheck test\ncheck review\ncheck owner-gate\npinned 15368 test\npinned 15368 owner-gate\n${pin}check owner-gate (signed)\npinned 5595908 owner-gate (signed)\n`,
      );

      expect(missing({ ...COMPLETE, rules })).toEqual([
        "main requires the check review from GitHub Actions",
      ]);
    }
  });

  test("no environment, or one another ref deploys from, is missing with its fix", () => {
    const absent = evaluate({ ...COMPLETE, environment: { kind: "absent" } });

    expect(absent.filter((item) => !item.ok).map(({ name }) => name)).toEqual([
      "environment factory, which holds the App's key and deploys from main alone",
      "secret AGENTS_APP_ID in the environment factory",
      "secret AGENTS_APP_KEY in the environment factory",
    ]);
    expect(format(absent)).toContain(
      "missing  environment factory, which holds the App's key and deploys from main alone: github.ts apply --repo o/r",
    );

    for (const policies of [null, ["branch main", "branch feature/*"], ["tag main"]]) {
      const environment: AppEnvironment = {
        kind: "read",
        policies,
        secrets: { kind: "listed", names: new Set(APP_SECRETS) },
      };

      expect(missing({ ...COMPLETE, environment })).toEqual([
        "environment factory deploys from main alone",
      ]);
    }
  });

  test("appEnvironmentOf reads GitHub's answers", () => {
    expect(appEnvironmentOf({ kind: "failed", reason: "HTTP 404: Not Found" }, null, null)).toEqual(
      {
        kind: "absent",
      },
    );
    expect(appEnvironmentOf({ kind: "failed", reason: "HTTP 403: no" }, null, null)).toEqual({
      kind: "hidden",
      reason: "HTTP 403: no",
    });
    expect(appEnvironmentOf(ok("custom\n"), ok("branch main\n"), ok("AGENTS_APP_KEY\n"))).toEqual({
      kind: "read",
      policies: ["branch main"],
      secrets: { kind: "listed", names: new Set(["AGENTS_APP_KEY"]) },
    });
    expect(appEnvironmentOf(ok("any\n"), null, ok(""))).toMatchObject({ policies: null });
    expect(() => appEnvironmentOf(ok("other\n"), null, null)).toThrow("environment query");
  });
});

describe("repoArgument", () => {
  test.each([[["--repo", "o/r"]], [["--repo=o/r"]]])("%p", (argv) => {
    expect(repoArgument(argv)).toEqual({ repo: "o/r" });
  });

  test("help", () => {
    expect(repoArgument(["-h"])).toBeNull();
  });

  test.each([
    [[], "--repo is missing"],
    [["--repo=o"], '--repo is not owner/name: "o"'],
    [["--repo", "o/r", "extra"], "Unexpected argument 'extra'"],
    [["--rep", "o/r"], "Unknown option '--rep'"],
  ])("refuses %p with a reason", (argv, reason) => {
    const parsed = repoArgument(argv);

    expect(parsed !== null && "error" in parsed && parsed.error).toContain(reason);
  });
});
