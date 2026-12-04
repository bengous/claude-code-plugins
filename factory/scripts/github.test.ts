import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LABELS, parseRuleLines } from "./gh.ts";
import {
  appRegistrationUrl,
  argumentsOf,
  formatGuide,
  formatPlan,
  GESTURE,
  gestures,
  mergedRuleset,
  parseEnvironment,
  parseRuleset,
  plan,
  RULESET,
  type Ruleset,
  type State,
  targetsDefaultBranchAlone,
} from "./github.ts";

const TRIAL_RULESET = readFileSync(join(import.meta.dir, "fixtures", "trial-ruleset.json"), "utf8");

const RULES_HELD = parseRuleLines(
  "check test\ncheck review\ncheck owner-gate\nthreads\nruleset 7\napplies 7\n",
);

const NO_RULES = parseRuleLines("");

const SET_UP: State = {
  repo: "o/r",
  defaultBranch: "main",
  labels: new Set(LABELS.map(({ name }) => name)),
  allowAutoMerge: true,
  allowSquashMerge: true,
  rules: RULES_HELD,
  ruleset: { id: "7", body: parseRuleset(TRIAL_RULESET) },
  environment: { kind: "present", customBranches: true, branches: ["main"] },
};

const BARE: State = {
  repo: "o/r",
  defaultBranch: "main",
  labels: new Set(["bug"]),
  allowAutoMerge: false,
  allowSquashMerge: true,
  rules: NO_RULES,
  ruleset: null,
  environment: { kind: "absent" },
};

describe("plan", () => {
  test("a repository already set up gets no step: a second run writes nothing", () => {
    expect(plan(SET_UP)).toEqual([]);
    expect(formatPlan(plan(SET_UP), SET_UP)).toBe(
      "identical  every automatic step this token can read is in place",
    );
  });

  test("a bare repository gets every step, labels first, the environment last", () => {
    const steps = plan(BARE);

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      ...LABELS.map(() => "POST repos/o/r/labels"),
      "PATCH repos/o/r",
      "POST repos/o/r/rulesets",
      "PUT repos/o/r/environments/factory",
      "POST repos/o/r/environments/factory/deployment-branch-policies",
    ]);
    expect(steps[0]?.body).toEqual(LABELS[0]);
    expect(steps.find(({ path }) => path === "repos/o/r/rulesets")?.body).toEqual(RULESET);
    expect(steps.at(-2)?.body).toEqual({
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    });
    expect(steps.at(-1)?.body).toEqual({ name: "main", type: "branch" });
  });

  test("an environment open to every branch is limited, then given the default branch", () => {
    const steps = plan({
      ...SET_UP,
      environment: { kind: "present", customBranches: false, branches: [] },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/environments/factory",
      "POST repos/o/r/environments/factory/deployment-branch-policies",
    ]);
  });

  test("an environment the token may not read takes no step, and the plan says so", () => {
    const state: State = { ...BARE, environment: { kind: "hidden", reason: "HTTP 403" } };
    const steps = plan(state);

    expect(steps.some(({ path }) => path.includes("environments"))).toBe(false);
    expect(formatPlan(steps, state).split("\n").at(-1)).toBe(
      "not visible  the environment factory: HTTP 403; run github.ts from a terminal whose gh may read it",
    );
  });

  test("rules another ruleset already holds take no step, even where the default branch's lacks them", () => {
    const current: Ruleset = { ...RULESET, name: "mine", rules: [{ type: "deletion" }] };

    expect(plan({ ...SET_UP, ruleset: { id: "9", body: current } })).toEqual([]);
  });

  test("a rule no ruleset holds creates the factory's ruleset where none targets the default branch alone", () => {
    const steps = plan({ ...SET_UP, rules: NO_RULES, ruleset: null });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST repos/o/r/rulesets",
    ]);
  });

  test("an existing ruleset of the default branch is completed in place by its id", () => {
    const current: Ruleset = { ...RULESET, name: "mine", rules: [{ type: "deletion" }] };
    const steps = plan({ ...SET_UP, rules: NO_RULES, ruleset: { id: "9", body: current } });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/9",
    ]);
  });
});

describe("mergedRuleset", () => {
  test("the trial's ruleset, read as GitHub answers it, already holds everything", () => {
    expect(mergedRuleset(parseRuleset(TRIAL_RULESET))).toBeNull();
  });

  test("keeps every rule the owner has and adds the missing checks to his own", () => {
    const current: Ruleset = {
      ...RULESET,
      name: "mine",
      bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
      rules: [
        { type: "required_linear_history" },
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "lint" }, { context: "test" }] },
        },
        { type: "pull_request", parameters: { allowed_merge_methods: ["merge"] } },
      ],
    };

    const merged = mergedRuleset(current);

    expect(merged?.name).toBe("mine");
    expect(merged?.bypass_actors).toEqual([]);
    expect(merged?.rules.map(({ type }) => type)).toEqual([
      "required_linear_history",
      "required_status_checks",
      "pull_request",
      "deletion",
      "non_fast_forward",
    ]);
    expect(merged?.rules[1]?.parameters?.["required_status_checks"]).toEqual([
      { context: "lint" },
      { context: "test" },
      { context: "review" },
      { context: "owner-gate" },
    ]);
    expect(merged?.rules[2]?.parameters).toEqual({
      allowed_merge_methods: ["merge", "squash"],
      required_review_thread_resolution: true,
    });
  });
});

const on = (include: string[]): Ruleset => ({
  ...RULESET,
  conditions: { ref_name: { include, exclude: [] } },
});

describe("targetsDefaultBranchAlone", () => {
  test.each([
    [["~DEFAULT_BRANCH"], true],
    [["refs/heads/main"], true],
    [["~ALL"], false],
    [["~DEFAULT_BRANCH", "refs/heads/release"], false],
    [["refs/heads/dev"], false],
  ])("%p: %p", (include, alone) => {
    expect(targetsDefaultBranchAlone(on(include), "main")).toBe(alone);
  });

  test("the signed-commits ruleset of every branch is never the one completed", () => {
    expect(
      targetsDefaultBranchAlone(
        {
          ...RULESET,
          rules: [{ type: "required_signatures" }],
          conditions: { ref_name: { include: ["~ALL"], exclude: [] } },
        },
        "main",
      ),
    ).toBe(false);
  });
});

describe("parseEnvironment", () => {
  test("a 404 is absent", () => {
    expect(parseEnvironment(null, "{}")).toEqual({ kind: "absent" });
  });

  test("reads the custom branch policies, not the tag ones", () => {
    expect(
      parseEnvironment(
        JSON.stringify({
          name: "factory",
          deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
        }),
        JSON.stringify({
          total_count: 2,
          branch_policies: [
            { id: 1, name: "main", type: "branch" },
            { id: 2, name: "v*", type: "tag" },
          ],
        }),
      ),
    ).toEqual({ kind: "present", customBranches: true, branches: ["main"] });
  });

  test("an environment with no branch policy is open to every branch", () => {
    expect(parseEnvironment(JSON.stringify({ deployment_branch_policy: null }), "{}")).toEqual({
      kind: "present",
      customBranches: false,
      branches: [],
    });
  });
});

const gestureNames = (isPrivate: boolean): string[] =>
  gestures("o/r", false, isPrivate).map(({ name }) => name);

describe("the guided gestures", () => {
  test("the factory App's form comes filled with its permissions, Checks included, and no webhook", () => {
    const url = new URL(appRegistrationUrl("o/r", false));

    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/settings/apps/new");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      name: "r-factory",
      url: "https://github.com/o/r",
      public: "false",
      webhook_active: "false",
      contents: "write",
      pull_requests: "write",
      checks: "write",
    });
  });

  test("an organization's App is registered under the organization", () => {
    expect(appRegistrationUrl("acme/r", true)).toStartWith(
      "https://github.com/organizations/acme/settings/apps/new?",
    );
  });

  test("each gesture has a link, the value to type, why it matters and what it unlocks", () => {
    for (const gesture of gestures("o/r", false, false)) {
      expect(gesture.link).toStartWith("https://");
      expect(gesture.value.length).toBeGreaterThan(0);
      expect(gesture.why.length).toBeGreaterThan(0);
      expect(gesture.unlocks.length).toBeGreaterThan(0);
    }
  });

  test("a public repository gets the Actions policy; a private one does not", () => {
    expect(gestureNames(false)).toContain(GESTURE.actionsPolicy);
    expect(gestureNames(true)).not.toContain(GESTURE.actionsPolicy);
    expect(gestureNames(false)).toEqual(Object.values(GESTURE));
  });

  test("a secret's value is typed by the owner into gh in his terminal, never into this script", () => {
    const guide = formatGuide(gestures("o/r", false, false));

    expect(guide).toContain("gh secret set AGENTS_APP_KEY --env factory --repo o/r < <file>.pem");
    expect(guide).toContain("gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo o/r");
    expect(guide).toContain("gh secret set ROUTINE_FIRE_TOKEN --repo o/r");
  });

  test("the guide numbers each gesture and lays out its four lines", () => {
    const lines = formatGuide(gestures("o/r", false, true))
      .split("\n")
      .slice(0, 5);

    expect(lines.slice(0, 2)).toEqual([
      `1. ${GESTURE.claudeApp}`,
      "   open   https://github.com/apps/claude/installations/new",
    ]);
    expect(lines.slice(2).map((line) => line.slice(0, 10))).toEqual([
      "   do     ",
      "   why    ",
      "   unlocks",
    ]);
  });
});

describe("argumentsOf", () => {
  test.each(["plan", "apply", "guide"] as const)("%s", (action) => {
    expect(argumentsOf([action, "--repo", "o/r"])).toEqual({ action, repo: "o/r" });
  });

  test.each([
    [[], "name plan, apply or guide"],
    [["drop", "--repo", "o/r"], "unknown: drop"],
    [["plan"], "--repo is missing"],
    [["plan", "--repo", "o"], '--repo is not owner/name: "o"'],
    [["plan", "x", "--repo", "o/r"], "unexpected argument: x"],
  ])("%p is refused", (argv, error) => {
    expect(argumentsOf(argv)).toEqual({ error });
  });

  test("help", () => {
    expect(argumentsOf(["-h"])).toBeNull();
  });
});
