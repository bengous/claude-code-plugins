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
  type InteractionLimit,
  interactionLimitOf,
  mergedRuleset,
  parseRuleset,
  plan,
  RENEWAL_DAYS,
  RULESET,
  type Ruleset,
  type State,
  type Step,
  targetsDefaultBranchAlone,
} from "./github.ts";

const TRIAL_RULESET = readFileSync(join(import.meta.dir, "fixtures", "trial-ruleset.json"), "utf8");

/** The checks the workflows report, each pinned to GitHub Actions, as `RULES_JQ` prints them. */
const PINS = "pinned 15368 test\npinned 15368 review\npinned 15368 owner-gate\n";

const RULES_HELD = parseRuleLines(
  `check test\ncheck review\ncheck owner-gate\n${PINS}threads\nruleset 7\napplies 7\n`,
);

/** `body` with its required checks replaced by `checks`. */
const withChecks = (body: Ruleset, checks: readonly unknown[]): Ruleset => ({
  ...body,
  rules: body.rules.map((rule) =>
    rule.type === "required_status_checks"
      ? { ...rule, parameters: { ...rule.parameters, required_status_checks: checks } }
      : rule,
  ),
});

const FROM_ACTIONS = [
  { context: "test", integration_id: 15368 },
  { context: "review", integration_id: 15368 },
  { context: "owner-gate", integration_id: 15368 },
];

/** The trial's ruleset with its three checks pinned to GitHub Actions, as `apply` leaves it. */
const PINNED_TRIAL = withChecks(parseRuleset(TRIAL_RULESET), FROM_ACTIONS);

const NO_RULES = parseRuleLines("");

/** An environment that deploys from main alone and holds the App's secrets. */
const SIGNABLE: State["environment"] = {
  kind: "read",
  policies: ["branch main"],
  secrets: { kind: "listed", names: new Set(["AGENTS_APP_ID", "AGENTS_APP_KEY"]) },
};

/** The ruleset a step sends, read back as GitHub would read it. */
const sent = (step: Step | undefined): Ruleset => parseRuleset(JSON.stringify(step?.body ?? null));

const limitedFor = (daysLeft: number): InteractionLimit => ({
  kind: "set",
  limit: "collaborators_only",
  origin: "repository",
  ends: "2027-06-04",
  daysLeft,
});

const SET_UP: State = {
  repo: "o/r",
  defaultBranch: "main",
  labels: new Set(LABELS.map(({ name }) => name)),
  allowAutoMerge: true,
  allowSquashMerge: true,
  interactionLimit: limitedFor(165),
  rules: RULES_HELD,
  ruleset: { id: "7", body: PINNED_TRIAL },
  environment: {
    kind: "read",
    policies: ["branch main"],
    secrets: { kind: "hidden", reason: "not read" },
  },
  appId: null,
};

const BARE: State = {
  repo: "o/r",
  defaultBranch: "main",
  labels: new Set(["bug"]),
  allowAutoMerge: false,
  allowSquashMerge: true,
  interactionLimit: { kind: "none" },
  rules: NO_RULES,
  ruleset: null,
  environment: { kind: "absent" },
  appId: null,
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
      "PUT repos/o/r/interaction-limits",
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
      environment: {
        kind: "read",
        policies: null,
        secrets: { kind: "hidden", reason: "not read" },
      },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/environments/factory",
      "POST repos/o/r/environments/factory/deployment-branch-policies",
    ]);
  });

  test("a tag policy named like the default branch is no branch policy: the branch one is added", () => {
    const steps = plan({
      ...SET_UP,
      environment: {
        kind: "read",
        policies: ["tag main"],
        secrets: { kind: "hidden", reason: "not read" },
      },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST repos/o/r/environments/factory/deployment-branch-policies",
    ]);
  });

  test("a ruleset that requires the checks but not resolved threads is completed in place", () => {
    const body = PINNED_TRIAL;

    const withoutThreads: Ruleset = {
      ...body,
      rules: body.rules.map((rule) =>
        rule.type === "pull_request"
          ? {
              ...rule,
              parameters: { ...rule.parameters, required_review_thread_resolution: false },
            }
          : rule,
      ),
    };

    const steps = plan({
      ...SET_UP,
      rules: parseRuleLines(
        `check test\ncheck review\ncheck owner-gate\n${PINS}ruleset 7\napplies 7\n`,
      ),
      ruleset: { id: "7", body: withoutThreads },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/7",
    ]);

    const pullRequest = sent(steps[0]).rules.find(({ type }) => type === "pull_request");

    expect(pullRequest?.parameters?.["required_review_thread_resolution"]).toBe(true);
  });

  test("a ruleset that requires the checks by name alone gets them pinned to GitHub Actions", () => {
    const steps = plan({
      ...SET_UP,
      rules: parseRuleLines(
        "check test\ncheck review\ncheck owner-gate\nthreads\nruleset 7\napplies 7\n",
      ),
      ruleset: { id: "7", body: parseRuleset(TRIAL_RULESET) },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/7",
    ]);
    expect(sent(steps[0])).toEqual(withChecks(parseRuleset(TRIAL_RULESET), FROM_ACTIONS));
  });

  test("a ruleset that holds every rule but has a bypass actor gets it emptied", () => {
    const body = PINNED_TRIAL;

    const steps = plan({
      ...SET_UP,
      ruleset: {
        id: "7",
        body: {
          ...body,
          bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
        },
      },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/7",
    ]);
    expect(sent(steps[0]).bypass_actors).toEqual([]);
  });

  test("--app-id pins owner-gate (signed) to the App, once the environment holds its secrets", () => {
    const state: State = {
      ...SET_UP,
      appId: "5595908",
      environment: {
        kind: "read",
        policies: ["branch main"],
        secrets: { kind: "listed", names: new Set(["AGENTS_APP_ID", "AGENTS_APP_KEY"]) },
      },
    };

    const steps = plan(state);

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/7",
    ]);

    const checks = sent(steps[0]).rules.find(({ type }) => type === "required_status_checks")
      ?.parameters?.["required_status_checks"];

    expect(checks).toEqual([
      ...FROM_ACTIONS,
      { context: "owner-gate (signed)", integration_id: 5595908 },
    ]);

    expect(
      plan({
        ...state,
        rules: parseRuleLines(
          `check test\ncheck review\ncheck owner-gate\n${PINS}pinned 5595908 owner-gate (signed)\nthreads\nruleset 7\napplies 7\n`,
        ),
      }),
    ).toEqual([]);
  });

  test("--app-id swaps an owner-gate (signed) any App may write for the one pinned to the App", () => {
    const body = parseRuleset(TRIAL_RULESET);

    const actionsSigned: Ruleset = {
      ...body,
      rules: body.rules.map((rule) =>
        rule.type === "required_status_checks"
          ? {
              ...rule,
              parameters: {
                ...rule.parameters,
                required_status_checks: [
                  ...FROM_ACTIONS,
                  { context: "owner-gate (signed)", integration_id: 15368 },
                ],
              },
            }
          : rule,
      ),
    };

    const steps = plan({
      ...SET_UP,
      appId: "5595908",
      environment: SIGNABLE,
      rules: parseRuleLines(
        `check test\ncheck review\ncheck owner-gate\n${PINS}pinned 15368 owner-gate (signed)\nthreads\nruleset 7\napplies 7\n`,
      ),
      ruleset: { id: "7", body: actionsSigned },
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT repos/o/r/rulesets/7",
    ]);
    expect(
      sent(steps[0]).rules.find(({ type }) => type === "required_status_checks")?.parameters?.[
        "required_status_checks"
      ],
    ).toEqual([...FROM_ACTIONS, { context: "owner-gate (signed)", integration_id: 5595908 }]);
  });

  test("--app-id on a repository with no ruleset creates one that pins owner-gate (signed) to the App", () => {
    const steps = plan({
      ...SET_UP,
      appId: "5595908",
      environment: SIGNABLE,
      rules: NO_RULES,
      ruleset: null,
    });

    expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST repos/o/r/rulesets",
    ]);
    expect(
      sent(steps[0]).rules.find(({ type }) => type === "required_status_checks")?.parameters?.[
        "required_status_checks"
      ],
    ).toEqual([...FROM_ACTIONS, { context: "owner-gate (signed)", integration_id: 5595908 }]);
  });

  test("--app-id adds no signed check while the environment lacks the App's secrets, and the plan says so", () => {
    const state: State = {
      ...SET_UP,
      appId: "5595908",
      environment: {
        kind: "read",
        policies: ["branch main"],
        secrets: { kind: "listed", names: new Set(["AGENTS_APP_ID"]) },
      },
    };

    expect(plan(state)).toEqual([]);
    expect(formatPlan([], state).split("\n").at(-1)).toBe(
      "not yet      the check owner-gate (signed) from the App 5595908: the environment factory does not hold AGENTS_APP_ID and AGENTS_APP_KEY; run apply with --app-id again once they are in",
    );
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
    expect(steps[0]?.name).toBe(
      "create the ruleset factory on main: every change through a pull request, no force-push, no deletion, squash alone, a code owner's review on the paths of CODEOWNERS, the checks test, review, owner-gate from GitHub Actions, resolved threads, no bypass actor: the owner is held too",
    );
  });

  test.each([
    [
      "no pull_request rule",
      { type: "deletion" },
      "squash alone, a code owner's review on the paths of CODEOWNERS",
    ],
    [
      "a pull_request rule",
      { type: "pull_request", parameters: { allowed_merge_methods: ["merge"] } },
      "squash allowed",
    ],
  ])(
    "an existing ruleset with %s is completed in place by its id, and the plan names what it adds",
    (_, rule, merges) => {
      const current: Ruleset = { ...RULESET, name: "mine", rules: [rule] };
      const steps = plan({ ...SET_UP, rules: NO_RULES, ruleset: { id: "9", body: current } });

      expect(steps.map(({ method, path }) => `${method} ${path}`)).toEqual([
        "PUT repos/o/r/rulesets/9",
      ]);
      expect(steps[0]?.name).toBe(
        `add to the ruleset 9 what it lacks of these: every change through a pull request, no force-push, no deletion, the checks test, review, owner-gate from GitHub Actions, resolved threads, ${merges}; and empty its bypass actors: the owner is held too; its other rules stay`,
      );
    },
  );
});

const limitSteps = (interactionLimit: InteractionLimit | null) =>
  plan({ ...SET_UP, interactionLimit }).map(({ name, path, body }) => ({ name, path, body }));

const limitStep = (lack: string) => ({
  name: `let collaborators alone comment, open issues and open pull requests, for six months: ${lack}`,
  path: "repos/o/r/interaction-limits",
  body: { limit: "collaborators_only", expiry: "six_months" },
});

describe("the interaction limit", () => {
  test("is set where there is none, where it is wider than collaborators, and where it ends soon", () => {
    expect(limitSteps({ kind: "none" })).toEqual([limitStep("none is set")]);
    expect(
      limitSteps({
        kind: "set",
        limit: "contributors_only",
        origin: "repository",
        ends: "2027-06-04",
        daysLeft: 165,
      }),
    ).toEqual([limitStep("it is contributors_only, wider than collaborators")]);
    expect(limitSteps(limitedFor(RENEWAL_DAYS))).toEqual([limitStep("it ends on 2027-06-04")]);
    expect(limitSteps(limitedFor(RENEWAL_DAYS + 1))).toEqual([]);
  });

  test("a private repository takes no step", () => {
    expect(limitSteps(null)).toEqual([]);
  });

  test("one the token may not read takes no step, and the plan says so", () => {
    const state: State = {
      ...SET_UP,
      interactionLimit: { kind: "hidden", reason: "HTTP 403" },
    };

    expect(plan(state)).toEqual([]);
    expect(formatPlan([], state)).toContain(
      "not visible  the interaction limit: HTTP 403; run github.ts from a terminal whose gh may read it",
    );
  });

  test.each([
    ["organization", "orgs/o/interaction-limits"],
    ["user", "user/interaction-limits"],
  ])(
    "one the %s sets overrides the repository's: no step, and the plan names the call",
    (origin, path) => {
      const state: State = {
        ...SET_UP,
        interactionLimit: {
          kind: "set",
          limit: "existing_users",
          origin,
          ends: "2027-06-04",
          daysLeft: 165,
        },
      };

      expect(plan(state)).toEqual([]);
      expect(formatPlan([], state)).toContain(
        `not yet      the interaction limit, it is existing_users, wider than collaborators: gh api -X PUT ${path} `,
      );
    },
  );

  test("interactionLimitOf reads GitHub's answers", () => {
    const now = new Date("2026-12-21T20:00:00Z");

    expect(
      interactionLimitOf(
        {
          kind: "ok",
          stdout:
            '{"limit":"collaborators_only","origin":"repository","expires_at":"2027-06-04T16:17:29Z"}',
        },
        now,
      ),
    ).toEqual(limitedFor(164));
    expect(interactionLimitOf({ kind: "ok", stdout: "" }, now)).toEqual({ kind: "none" });
    expect(interactionLimitOf({ kind: "ok", stdout: "{}" }, now)).toEqual({ kind: "none" });
    expect(interactionLimitOf({ kind: "failed", reason: "HTTP 403" }, now)).toEqual({
      kind: "hidden",
      reason: "HTTP 403",
    });
    expect(() =>
      interactionLimitOf({ kind: "ok", stdout: '{"limit":"collaborators_only"}' }, now),
    ).toThrow("the interaction limit query printed");
  });
});

describe("mergedRuleset", () => {
  test("the trial's ruleset, read as GitHub answers it, gets its checks pinned to GitHub Actions alone", () => {
    const trial = parseRuleset(TRIAL_RULESET);

    expect(mergedRuleset(trial)).toEqual(withChecks(trial, FROM_ACTIONS));
    expect(mergedRuleset(PINNED_TRIAL)).toBeNull();
  });

  test("a check pinned to another App is pinned to GitHub Actions, the owner's other checks kept", () => {
    const current = withChecks(PINNED_TRIAL, [
      { context: "lint", integration_id: 99 },
      { context: "test", integration_id: 15368 },
      { context: "review", integration_id: 99 },
      { context: "owner-gate", integration_id: 15368 },
    ]);

    expect(mergedRuleset(current)).toEqual(
      withChecks(PINNED_TRIAL, [
        { context: "lint", integration_id: 99 },
        { context: "test", integration_id: 15368 },
        { context: "owner-gate", integration_id: 15368 },
        { context: "review", integration_id: 15368 },
      ]),
    );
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
      ...FROM_ACTIONS,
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

  test("the factory App's gesture says its installation must accept a change of permissions", () => {
    const app = gestures("o/r", false, false).find(({ name }) => name === GESTURE.factoryApp);

    expect(app?.value).toContain("its installation must accept the change");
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
    expect(argumentsOf([action, "--repo", "o/r"])).toEqual({ action, repo: "o/r", appId: null });
  });

  test("--app-id names the factory's App", () => {
    expect(argumentsOf(["apply", "--repo", "o/r", "--app-id", "5595908"])).toEqual({
      action: "apply",
      repo: "o/r",
      appId: "5595908",
    });
  });

  test.each([
    [[], "name plan, apply or guide"],
    [["drop", "--repo", "o/r"], "unknown: drop"],
    [["plan"], "--repo is missing"],
    [["plan", "--repo", "o"], '--repo is not owner/name: "o"'],
    [["plan", "x", "--repo", "o/r"], "unexpected argument: x"],
    [["plan", "--repo", "o/r", "--app-id", "my-app"], '--app-id is not an App ID: "my-app"'],
  ])("%p is refused", (argv, error) => {
    expect(argumentsOf(argv)).toEqual({ error });
  });

  test("help", () => {
    expect(argumentsOf(["-h"])).toBeNull();
  });
});
