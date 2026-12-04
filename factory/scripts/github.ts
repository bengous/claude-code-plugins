#!/usr/bin/env bun

/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this module IS the boundary parser of the rulesets and environments `gh` prints: each reader narrows one field and treats another shape as absent. */

import { parseArgs } from "node:util";

import { messageOf } from "../lib/platform/pure.ts";
import {
  type BranchRules,
  gh,
  ghAnswer,
  LABELS,
  parseRuleLines,
  REQUIRED_CHECKS,
  RULES_JQ,
} from "./gh.ts";
import { isRepo } from "./render.ts";

const USAGE = `Usage: github.ts plan --repo <owner/name>
       github.ts apply --repo <owner/name>
       github.ts guide --repo <owner/name>

  plan   reads, through gh, what the factory sets on GitHub by itself and prints each step it
         would take: the labels, auto-merge and squash merge, the default branch's ruleset,
         and the protected environment factory with its deployment branch, the default one
         alone. A step already in place prints identical. Writes nothing.
  apply  takes the steps plan prints, in the same order, and prints each one done. On a
         repository already set up it prints identical for each and writes nothing.
  guide  prints each gesture only the owner can make, in his browser or his terminal: a link
         that opens the page, the value to type, why it matters and what it unlocks.
         No secret's value passes through this script.

  Exit 0 when every step held, 1 when one failed, 2 on a bad argument.`;

/** The environment whose secrets only a run on the default branch reads: the factory's App key lives there. */
export const ENVIRONMENT_NAME = "factory";

/** The ruleset `apply` creates on a repository with none on its default branch. */
export const RULESET: Ruleset = {
  name: "factory",
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  bypass_actors: [],
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      type: "pull_request",
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: true,
        required_reviewers: [],
        require_code_owner_review: true,
        dismissal_restriction: { enabled: false, allowed_actors: [] },
        require_last_push_approval: false,
        required_review_thread_resolution: true,
        require_extra_approval_for_unattributed_changes: true,
        allowed_merge_methods: ["squash"],
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: false,
        do_not_enforce_on_create: false,
        required_status_checks: REQUIRED_CHECKS.map((context) => ({ context })),
      },
    },
  ],
};

export type Rule = { readonly type: string; readonly parameters?: Record<string, unknown> };

export type Ruleset = {
  readonly name: string;
  readonly target: string;
  readonly enforcement: string;
  readonly conditions: unknown;
  readonly bypass_actors: readonly unknown[];
  readonly rules: readonly Rule[];
};

export type Environment =
  | { readonly kind: "absent" }
  | {
      readonly kind: "present";
      /** `true` when deployments are limited to the branches of its custom policies. */
      readonly customBranches: boolean;
      readonly branches: readonly string[];
    };

/** The environment, or why the token could not read it: a cloud session's proxy refuses its API. */
export type EnvironmentRead = Environment | { readonly kind: "hidden"; readonly reason: string };

/** What `plan` reads of a repository. */
export type State = {
  readonly repo: string;
  readonly defaultBranch: string;
  readonly labels: ReadonlySet<string>;
  readonly allowAutoMerge: boolean;
  readonly allowSquashMerge: boolean;
  /** What every ruleset on the default branch requires, an organization's included. */
  readonly rules: BranchRules;
  /** The repository's ruleset that targets the default branch alone, which `apply` completes; `null` for none. */
  readonly ruleset: { readonly id: string; readonly body: Ruleset } | null;
  readonly environment: EnvironmentRead;
};

/** One `gh api` call and the JSON it sends, if any. */
export type Step = {
  readonly name: string;
  readonly method: "POST" | "PUT" | "PATCH";
  readonly path: string;
  readonly body: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contextsOf(rule: Rule | undefined): string[] {
  const checks = rule?.parameters?.["required_status_checks"];

  return Array.isArray(checks)
    ? checks.flatMap((check) =>
        isRecord(check) && typeof check["context"] === "string" ? [check["context"]] : [],
      )
    : [];
}

/**
 * The repository's ruleset with what the factory needs added, every rule it holds kept: the
 * required checks, resolved review threads, squash among the merge methods, no bypass actor.
 * `null` when it already holds all of it.
 */
export function mergedRuleset(current: Ruleset): Ruleset | null {
  const byType = new Map(current.rules.map((rule) => [rule.type, rule]));

  const rules: Rule[] = current.rules.map((rule) => {
    if (rule.type === "required_status_checks") {
      const have = contextsOf(rule);
      const missing = REQUIRED_CHECKS.filter((check) => !have.includes(check));

      if (missing.length === 0) return rule;

      const checks = rule.parameters?.["required_status_checks"];

      return {
        ...rule,
        parameters: {
          ...rule.parameters,
          required_status_checks: [
            ...(Array.isArray(checks) ? checks : []),
            ...missing.map((context) => ({ context })),
          ],
        },
      };
    }

    if (rule.type === "pull_request") {
      const methods = rule.parameters?.["allowed_merge_methods"];
      const squash = !Array.isArray(methods) || methods.includes("squash");

      if (rule.parameters?.["required_review_thread_resolution"] === true && squash) return rule;

      const parameters = { ...rule.parameters, required_review_thread_resolution: true };

      return {
        ...rule,
        parameters:
          Array.isArray(methods) && !squash
            ? { ...parameters, allowed_merge_methods: [...methods, "squash"] }
            : parameters,
      };
    }

    return rule;
  });

  for (const wanted of RULESET.rules) {
    if (!byType.has(wanted.type)) rules.push(wanted);
  }

  const merged: Ruleset = {
    name: current.name,
    target: current.target,
    enforcement: current.enforcement,
    conditions: current.conditions,
    bypass_actors: [],
    rules,
  };

  return JSON.stringify(merged) === JSON.stringify(current) ? null : merged;
}

/** Every write the factory's GitHub side lacks, in the order `apply` takes them. */
export function plan(state: State): Step[] {
  const { repo, defaultBranch } = state;
  const env = `repos/${repo}/environments/${ENVIRONMENT_NAME}`;

  const labels = LABELS.filter(({ name }) => !state.labels.has(name)).map(
    ({ name, description }): Step => ({
      name: `create the label ${name}`,
      method: "POST",
      path: `repos/${repo}/labels`,
      body: { name, description },
    }),
  );

  const settings: Step[] =
    state.allowAutoMerge && state.allowSquashMerge
      ? []
      : [
          {
            name: "allow auto-merge and squash merge on the repository",
            method: "PATCH",
            path: `repos/${repo}`,
            body: { allow_auto_merge: true, allow_squash_merge: true },
          },
        ];

  const lacking =
    REQUIRED_CHECKS.some((check) => !state.rules.checks.has(check)) ||
    !state.rules.threadsResolved ||
    (state.ruleset?.body.bypass_actors.length ?? 0) > 0;

  const merged = lacking
    ? state.ruleset === null
      ? RULESET
      : mergedRuleset(state.ruleset.body)
    : null;

  const ruleset: Step[] =
    merged === null
      ? []
      : state.ruleset === null
        ? [
            {
              name: `create the ruleset ${RULESET.name} on ${defaultBranch}: the checks ${REQUIRED_CHECKS.join(", ")}, resolved threads, squash alone, no bypass actor`,
              method: "POST",
              path: `repos/${repo}/rulesets`,
              body: merged,
            },
          ]
        : [
            {
              name: `add to the ruleset ${state.ruleset.id} what it lacks of the checks ${REQUIRED_CHECKS.join(", ")}, resolved threads and squash, and empty its bypass actors; its other rules stay`,
              method: "PUT",
              path: `repos/${repo}/rulesets/${state.ruleset.id}`,
              body: merged,
            },
          ];

  const environment = state.environment;
  const limited = environment.kind === "present" && environment.customBranches;

  const environmentSteps: Step[] =
    environment.kind === "hidden"
      ? []
      : [
          ...(limited
            ? []
            : [
                {
                  name: `create the environment ${ENVIRONMENT_NAME}, deployments limited to chosen branches`,
                  method: "PUT" as const,
                  path: env,
                  body: {
                    deployment_branch_policy: {
                      protected_branches: false,
                      custom_branch_policies: true,
                    },
                  },
                },
              ]),
          ...(environment.kind === "present" && environment.branches.includes(defaultBranch)
            ? []
            : [
                {
                  name: `let ${defaultBranch} alone deploy to the environment ${ENVIRONMENT_NAME}`,
                  method: "POST" as const,
                  path: `${env}/deployment-branch-policies`,
                  body: { name: defaultBranch, type: "branch" },
                },
              ]),
        ];

  return [...labels, ...settings, ...ruleset, ...environmentSteps];
}

/** Whether a ruleset targets the default branch and no other, so the factory's rules added to it reach no other branch. */
export function targetsDefaultBranchAlone(ruleset: Ruleset, branch: string): boolean {
  const ref = isRecord(ruleset.conditions) ? ruleset.conditions["ref_name"] : null;

  if (ruleset.target !== "branch" || !isRecord(ref)) return false;

  const include = ref["include"];

  return (
    Array.isArray(include) &&
    include.length === 1 &&
    (include[0] === "~DEFAULT_BRANCH" || include[0] === `refs/heads/${branch}`)
  );
}

export function formatPlan(steps: readonly Step[], state: State): string {
  const hidden =
    state.environment.kind === "hidden"
      ? [
          `not visible  the environment ${ENVIRONMENT_NAME}: ${state.environment.reason}; run github.ts from a terminal whose gh may read it`,
        ]
      : [];

  const lines = steps.map((step) => `would      ${step.name}`);

  return [
    ...(lines.length === 0
      ? ["identical  every automatic step this token can read is in place"]
      : lines),
    ...hidden,
  ].join("\n");
}

/** A gesture only the owner can make: the page, what to type there, why. */
export type Gesture = {
  readonly name: string;
  readonly link: string;
  readonly value: string;
  readonly why: string;
  readonly unlocks: string;
};

/** The name of each gesture, which `check.ts` names in the fix of the item it sets. */
export const GESTURE = {
  claudeApp: "the Claude GitHub App on the repository",
  factoryApp: "the factory's GitHub App",
  appSecrets: `the App's id and key in the environment ${ENVIRONMENT_NAME}`,
  oauthToken: "the secret CLAUDE_CODE_OAUTH_TOKEN",
  cloudEnvironment: "the cloud environment on claude.ai",
  routineTrigger: "the routine's API trigger and ROUTINE_FIRE_TOKEN",
  actionsPolicy: "the GitHub Actions policy that allows pull_request_target",
} as const;

/** The factory App's registration page, its form filled through GitHub's URL parameters. */
export function appRegistrationUrl(repo: string, ownerIsOrganization: boolean): string {
  const [owner = "", name = ""] = repo.split("/");

  const base = ownerIsOrganization
    ? `https://github.com/organizations/${owner}/settings/apps/new`
    : "https://github.com/settings/apps/new";

  const params = new URLSearchParams({
    name: `${name}-factory`,
    description: `Arms auto-merge and signs the owner gate of ${repo}`,
    url: `https://github.com/${repo}`,
    public: "false",
    webhook_active: "false",
    contents: "write",
    pull_requests: "write",
    checks: "write",
    issues: "write",
  });

  return `${base}?${params.toString()}`;
}

/** Every gesture of the install only the owner can make, in the order he makes them. */
export function gestures(
  repo: string,
  ownerIsOrganization: boolean,
  isPrivate: boolean,
): Gesture[] {
  const name = repo.split("/")[1] ?? repo;

  return [
    {
      name: GESTURE.claudeApp,
      link: "https://github.com/apps/claude/installations/new",
      value: `the repository ${repo} alone; from Claude Code, /install-github-app does the same and may stop at "Skip for now" once the App is installed`,
      why: "the Worker pushes its branch and opens its pull request under your login through this App; a routine created before it cannot read the repository",
      unlocks: "the routine, and the Worker's pushes",
    },
    {
      name: GESTURE.factoryApp,
      link: appRegistrationUrl(repo, ownerIsOrganization),
      value: `the form comes filled: Contents, Pull requests, Issues and Checks on Read and write, no webhook, only on this account; keep or change the name ${name}-factory, then Create. On its page: Install App, on ${repo} alone`,
      why: "a merge armed with a workflow's own GITHUB_TOKEN starts no push run of CI on the default branch, which trunk-red.yml reads; the App's token does, and only its own check run cannot be faked by a workflow a pull request adds",
      unlocks: "auto-merge that starts CI, and the signed owner gate",
    },
    {
      name: GESTURE.appSecrets,
      link: `https://github.com/${repo}/settings/environments`,
      value: `on the App's page, Generate a private key, which downloads a .pem file. In your terminal: gh secret set AGENTS_APP_ID --env ${ENVIRONMENT_NAME} --repo ${repo}, then type the App ID its page shows; gh secret set AGENTS_APP_KEY --env ${ENVIRONMENT_NAME} --repo ${repo} < <file>.pem; then delete the file`,
      why: `a repository secret is read by any workflow a pushed branch adds, before any gate; the environment ${ENVIRONMENT_NAME} lets only runs on the default branch read it`,
      unlocks: "the App's token in the factory's workflows, out of reach of a pull request",
    },
    {
      name: GESTURE.oauthToken,
      link: `https://github.com/${repo}/settings/secrets/actions`,
      value: `in your terminal: claude setup-token, then gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo ${repo} and paste the token`,
      why: "the review and the tier classifier run Claude on your subscription with it",
      unlocks: "the checks review and owner-gate",
    },
    {
      name: GESTURE.cloudEnvironment,
      link: "https://claude.ai/code",
      value: `the environment selector, New environment: the name ${name}, no repository, Limited network with the hosts of .github/factory/environment.json, Setup script .github/factory/setup.sh, the variables of environment.json, a secret with its real value`,
      why: "a cloud session gets nothing of your machine: what the Worker reaches and installs is that environment, which only you can edit",
      unlocks: "the routine, which runs in it",
    },
    {
      name: GESTURE.routineTrigger,
      link: "https://claude.ai/code/routines",
      value: `on the routine's page: Edit, the Trigger row, +, API, Generate token, shown once. In your terminal: gh secret set ROUTINE_FIRE_TOKEN --repo ${repo} and paste it`,
      why: "dispatch.yml fires the routine with it when you label an issue ready; nothing else starts a Worker",
      unlocks: "the label ready",
    },
    ...(isPrivate
      ? []
      : [
          {
            name: GESTURE.actionsPolicy,
            link: `https://github.com/${repo}/settings/actions`,
            value:
              'Policies, New policy: any name, All workflows, tick Restrict events and keep the list GitHub prefills, Enforcement "Active", Create',
            why: "since 2026-12-02 GitHub blocks pull_request_target in a public repository unless a policy allows it; review.yml, owner-gate.yml and conflict.yml run on it, and read the pull request as text only",
            unlocks: "the required checks review and owner-gate, which otherwise never report",
          },
        ]),
  ];
}

export function formatGuide(list: readonly Gesture[]): string {
  return list
    .map(
      (gesture, index) =>
        `${index + 1}. ${gesture.name}\n   open   ${gesture.link}\n   do     ${gesture.value}\n   why    ${gesture.why}\n   unlocks ${gesture.unlocks}`,
    )
    .join("\n\n");
}

/** A ruleset as `gh api repos/<repo>/rulesets/<id>` prints it, narrowed to what a PUT sends back. */
export function parseRuleset(text: string): Ruleset {
  const parsed: unknown = JSON.parse(text);

  if (
    !isRecord(parsed) ||
    typeof parsed["name"] !== "string" ||
    typeof parsed["target"] !== "string" ||
    typeof parsed["enforcement"] !== "string" ||
    !Array.isArray(parsed["rules"])
  ) {
    throw new Error("the ruleset query printed no ruleset");
  }

  return {
    name: parsed["name"],
    target: parsed["target"],
    enforcement: parsed["enforcement"],
    conditions: parsed["conditions"] ?? null,
    bypass_actors: Array.isArray(parsed["bypass_actors"]) ? parsed["bypass_actors"] : [],
    rules: parsed["rules"].filter(
      (rule): rule is Rule => isRecord(rule) && typeof rule["type"] === "string",
    ),
  };
}

/** The environment as its two queries print it; a 404 on the first is `absent`. */
export function parseEnvironment(environment: string | null, policies: string): Environment {
  if (environment === null) return { kind: "absent" };

  const parsed: unknown = JSON.parse(environment);
  const policy = isRecord(parsed) ? parsed["deployment_branch_policy"] : null;
  const list: unknown = JSON.parse(policies);
  const entries = isRecord(list) ? list["branch_policies"] : null;

  return {
    kind: "present",
    customBranches: isRecord(policy) && policy["custom_branch_policies"] === true,
    branches: Array.isArray(entries)
      ? entries.flatMap((entry) =>
          isRecord(entry) && typeof entry["name"] === "string" && entry["type"] !== "tag"
            ? [entry["name"]]
            : [],
        )
      : [],
  };
}

/** The environment as GitHub holds it; `hidden` with the reason when the token may not read it. */
export async function environmentOf(repo: string): Promise<EnvironmentRead> {
  const path = `repos/${repo}/environments/${ENVIRONMENT_NAME}`;
  const answer = await ghAnswer(["api", path]);

  if (answer.kind === "failed") {
    return answer.reason.includes("HTTP 404")
      ? parseEnvironment(null, "{}")
      : { kind: "hidden", reason: answer.reason };
  }

  const policies = await ghAnswer(["api", `${path}/deployment-branch-policies`]);

  return policies.kind === "ok"
    ? parseEnvironment(answer.stdout, policies.stdout)
    : { kind: "hidden", reason: policies.reason };
}

async function readState(repo: string): Promise<State> {
  const [branch = "", auto = "", squash = ""] = (
    await gh([
      "api",
      `repos/${repo}`,
      "--jq",
      ".default_branch, .allow_auto_merge, .allow_squash_merge",
    ])
  )
    .trim()
    .split("\n");

  const [labels, ruleLines] = await Promise.all([
    gh(["api", `repos/${repo}/labels`, "--paginate", "--jq", ".[].name"]),
    gh(["api", `repos/${repo}/rules/branches/${branch}`, "--paginate", "--jq", RULES_JQ]),
  ]);

  const rules = parseRuleLines(ruleLines);

  const rulesets = await Promise.all(
    [...rules.repositoryRulesetIds].map(async (id) => ({
      id,
      body: parseRuleset(await gh(["api", `repos/${repo}/rulesets/${id}`])),
    })),
  );

  return {
    repo,
    defaultBranch: branch,
    labels: new Set(labels.split("\n").filter((line) => line !== "")),
    allowAutoMerge: auto === "true",
    allowSquashMerge: squash === "true",
    rules,
    ruleset: rulesets.find(({ body }) => targetsDefaultBranchAlone(body, branch)) ?? null,
    environment: await environmentOf(repo),
  };
}

async function readOwner(repo: string): Promise<{ organization: boolean; isPrivate: boolean }> {
  const [type, visibility] = (await gh(["api", `repos/${repo}`, "--jq", ".owner.type, .private"]))
    .trim()
    .split("\n");

  return { organization: type === "Organization", isPrivate: visibility === "true" };
}

async function applyStep(step: Step): Promise<string | null> {
  const answer = await ghAnswer(
    ["api", "-X", step.method, step.path, "--input", "-", "--silent"],
    JSON.stringify(step.body),
  );

  return answer.kind === "ok" ? null : answer.reason;
}

const OPTIONS = {
  repo: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
} as const;

export function argumentsOf(
  argv: readonly string[],
): { action: "plan" | "apply" | "guide"; repo: string } | { error: string } | null {
  let parsed;

  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: true });
  } catch (error) {
    return { error: messageOf(error) };
  }

  if (parsed.values.help) return null;

  const [action, ...extra] = parsed.positionals;

  if (action !== "plan" && action !== "apply" && action !== "guide") {
    return { error: action === undefined ? "name plan, apply or guide" : `unknown: ${action}` };
  }

  if (extra.length > 0) return { error: `unexpected argument: ${extra.join(" ")}` };

  const repo = parsed.values.repo;

  if (repo === undefined) return { error: "--repo is missing" };

  return isRepo(repo)
    ? { action, repo }
    : { error: `--repo is not owner/name: ${JSON.stringify(repo)}` };
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = argumentsOf(argv);

  if (parsed === null) {
    console.log(USAGE);

    return 0;
  }

  if ("error" in parsed) {
    console.error(`github: ${parsed.error}\n\n${USAGE}`);

    return 2;
  }

  if (parsed.action === "guide") {
    const owner = await readOwner(parsed.repo);
    console.log(formatGuide(gestures(parsed.repo, owner.organization, owner.isPrivate)));

    return 0;
  }

  const state = await readState(parsed.repo);
  const steps = plan(state);

  if (parsed.action === "plan" || steps.length === 0) {
    console.log(formatPlan(steps, state));

    return 0;
  }

  let failed = false;

  for (const step of steps) {
    const reason = await applyStep(step);

    if (reason === null) {
      console.log(`done       ${step.name}`);
    } else {
      console.log(`failed     ${step.name}: ${reason}`);
      failed = true;
    }
  }

  return failed ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exit(await main(Bun.argv.slice(2)));
  } catch (error) {
    console.error(`github: ${messageOf(error)}`);
    process.exit(2);
  }
}
