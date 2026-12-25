#!/usr/bin/env bun

/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this module IS the boundary parser of the rulesets and environments `gh` prints: each reader narrows one field and treats another shape as absent. */

import { parseArgs } from "node:util";

import { messageOf } from "../lib/platform/pure.ts";
import {
  type BranchRules,
  gh,
  type GhAnswer,
  ghAnswer,
  GITHUB_ACTIONS_APP,
  LABELS,
  parseRuleLines,
  REQUIRED_CHECKS,
  RULES_JQ,
  SIGNED_CHECK,
} from "./gh.ts";
import { isRepo } from "./render.ts";

/** `check.ts` asks for the interaction limit again, and `apply` sets it again, once it ends within this many days. */
export const RENEWAL_DAYS = 30;

const USAGE = `Usage: github.ts plan --repo <owner/name> [--app-id <id>]
       github.ts apply --repo <owner/name> [--app-id <id>]
       github.ts guide --repo <owner/name>

  plan   reads, through gh, what the factory sets on GitHub by itself and prints each step it
         would take: the labels, auto-merge and squash merge, on a public repository the
         interaction limit that lets collaborators alone comment, open issues and open pull
         requests, set for six months and again in its last ${RENEWAL_DAYS} days, the default branch's
         ruleset, and the protected environment factory with its deployment branch, the default
         one alone. A step already in place prints identical. Writes nothing.
         --app-id, the App ID of the factory's App, adds to the ruleset the check
         owner-gate (signed) from that App alone, once the environment factory holds
         AGENTS_APP_ID and AGENTS_APP_KEY: required before, it would hold every pull request.
  apply  takes the steps plan prints, in the same order, and prints each one done. On a
         repository already set up it prints identical for each and writes nothing.
  guide  prints each gesture only the owner can make, in his browser or his terminal: a link
         that opens the page, the value to type, why it matters and what it unlocks.
         No secret's value passes through this script.

  Exit 0 when every step held, 1 when one failed, 2 on a bad argument.`;

/** The environment whose secrets only a run on the default branch reads: the factory's App key lives there. */
export const ENVIRONMENT_NAME = "factory";

/** The secrets of the environment factory: the App's, which only a run on the default branch reads. */
export const APP_SECRETS: readonly string[] = ["AGENTS_APP_ID", "AGENTS_APP_KEY"];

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
        required_status_checks: REQUIRED_CHECKS.map((context) => fromActions(context)),
      },
    },
  ],
};

/** What the ruleset changes for whoever pushes, as the plan says it to the owner before his yes. */
const BRANCH_HELD = "every change through a pull request, no force-push, no deletion";

/** What the factory's own pull_request rule adds, where the ruleset holds none for `mergedRuleset` to complete. */
const PULL_REQUEST_HELD = "squash alone, a code owner's review on the paths of CODEOWNERS";

export type Rule = { readonly type: string; readonly parameters?: Record<string, unknown> };

export type Ruleset = {
  readonly name: string;
  readonly target: string;
  readonly enforcement: string;
  readonly conditions: unknown;
  readonly bypass_actors: readonly unknown[];
  readonly rules: readonly Rule[];
};

/** The repository's secret names, or why the token could not list them. */
export type Secrets =
  | { readonly kind: "listed"; readonly names: ReadonlySet<string> }
  | { readonly kind: "hidden"; readonly reason: string };

/**
 * The environment `factory`: absent, or the deployment policies it has, each `<type> <name>` (`null` when it deploys
 * from every branch or from the protected ones), and the secrets it holds; `hidden` with the reason when the token
 * may not read it: a cloud session's proxy refuses its API.
 */
export type AppEnvironment =
  | { readonly kind: "absent" }
  | { readonly kind: "hidden"; readonly reason: string }
  | {
      readonly kind: "read";
      readonly policies: readonly string[] | null;
      readonly secrets: Secrets;
    };

/**
 * Who may comment, open an issue or open a pull request on a public repository, and until when: `origin` is
 * `repository`, or the account whose own limit overrides it.
 */
export type InteractionLimit =
  | { readonly kind: "none" }
  | { readonly kind: "hidden"; readonly reason: string }
  | {
      readonly kind: "set";
      readonly limit: string;
      readonly origin: string;
      /** The day it ends, `YYYY-MM-DD`. */
      readonly ends: string;
      readonly daysLeft: number;
    };

/** What `plan` reads of a repository. */
export type State = {
  readonly repo: string;
  readonly defaultBranch: string;
  readonly labels: ReadonlySet<string>;
  readonly allowAutoMerge: boolean;
  readonly allowSquashMerge: boolean;
  /** `null` on a private repository, which only its collaborators reach. */
  readonly interactionLimit: InteractionLimit | null;
  /** What every ruleset on the default branch requires, an organization's included. */
  readonly rules: BranchRules;
  /** The repository's ruleset that targets the default branch alone, which `apply` completes; `null` for none. */
  readonly ruleset: { readonly id: string; readonly body: Ruleset } | null;
  readonly environment: AppEnvironment;
  /** The factory App's ID, which `--app-id` gives; `null` when not given. */
  readonly appId: string | null;
};

/** One `gh api` call and the JSON it sends, if any. */
export type Step = {
  readonly name: string;
  readonly method: "POST" | "PUT" | "PATCH";
  readonly path: string;
  readonly body: unknown;
  /** Reads GitHub's answer to the call: why the step does not hold though the call passed, or `null`. */
  readonly refusal?: (answer: string) => string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A required check pinned to GitHub Actions, which runs the factory's workflows: no other writer's status counts. */
function fromActions(context: string) {
  return { context, integration_id: Number(GITHUB_ACTIONS_APP) };
}

/** Whether `check`, an entry of a ruleset's required checks, is `context` pinned to `app`. */
function pinnedEntry(check: unknown, context: string, app: string): boolean {
  return isRecord(check) && check["context"] === context && String(check["integration_id"]) === app;
}

/**
 * The repository's ruleset with what the factory needs added, every rule it holds kept: the
 * required checks pinned to GitHub Actions, `owner-gate (signed)` pinned to `signer` when one is given, resolved review
 * threads, squash among the merge methods, no bypass actor. `null` when it already holds all of it.
 */
export function mergedRuleset(current: Ruleset, signer: string | null = null): Ruleset | null {
  const byType = new Map(current.rules.map((rule) => [rule.type, rule]));

  const complete = (rule: Rule): Rule => {
    if (rule.type === "required_status_checks") {
      const checks = rule.parameters?.["required_status_checks"];
      const listed: unknown[] = Array.isArray(checks) ? checks : [];

      const unpinned = REQUIRED_CHECKS.filter(
        (context) => !listed.some((check) => pinnedEntry(check, context, GITHUB_ACTIONS_APP)),
      );

      const signed =
        signer !== null && !listed.some((check) => pinnedEntry(check, SIGNED_CHECK, signer));

      if (unpinned.length === 0 && !signed) return rule;

      const replaced = new Set([...unpinned, ...(signed ? [SIGNED_CHECK] : [])]);

      return {
        ...rule,
        parameters: {
          ...rule.parameters,
          required_status_checks: [
            ...listed.filter(
              (check) => !isRecord(check) || !replaced.has(String(check["context"])),
            ),
            ...unpinned.map((context) => fromActions(context)),
            ...(signed ? [{ context: SIGNED_CHECK, integration_id: Number(signer) }] : []),
          ],
        },
      };
    }

    if (rule.type === "pull_request") {
      const allowed = rule.parameters?.["allowed_merge_methods"];
      const methods: unknown[] | null = Array.isArray(allowed) ? allowed : null;
      const squash = methods === null || methods.includes("squash");

      if (rule.parameters?.["required_review_thread_resolution"] === true && squash) return rule;

      const parameters = { ...rule.parameters, required_review_thread_resolution: true };

      return {
        ...rule,
        parameters:
          methods !== null && !squash
            ? { ...parameters, allowed_merge_methods: [...methods, "squash"] }
            : parameters,
      };
    }

    return rule;
  };

  const rules: Rule[] = [
    ...current.rules.map((rule) => complete(rule)),
    ...RULESET.rules.filter((wanted) => !byType.has(wanted.type)).map((rule) => complete(rule)),
  ];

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

/**
 * The App ID the ruleset may pin the signed check to: the one `--app-id` gave, once the
 * environment factory holds the App's secrets, so the check it requires can report.
 */
export function signerOf({ appId, environment }: State): string | null {
  if (appId === null || environment.kind !== "read") return null;

  const { secrets } = environment;

  return secrets.kind === "listed" && APP_SECRETS.every((secret) => secrets.names.has(secret))
    ? appId
    : null;
}

/** The interaction limit from GitHub's answer, whose body is empty when there is none. */
export function interactionLimitOf(answer: GhAnswer, now: Date): InteractionLimit {
  if (answer.kind === "failed") return { kind: "hidden", reason: answer.reason };

  const parsed: unknown = answer.stdout.trim() === "" ? {} : JSON.parse(answer.stdout);

  if (isRecord(parsed) && Object.keys(parsed).length === 0) return { kind: "none" };

  const end = isRecord(parsed) ? Date.parse(String(parsed["expires_at"])) : Number.NaN;

  if (
    !isRecord(parsed) ||
    typeof parsed["limit"] !== "string" ||
    typeof parsed["origin"] !== "string" ||
    Number.isNaN(end)
  ) {
    throw new Error(`the interaction limit query printed ${JSON.stringify(answer.stdout)}`);
  }

  return {
    kind: "set",
    limit: parsed["limit"],
    origin: parsed["origin"],
    ends: new Date(end).toISOString().slice(0, 10),
    daysLeft: Math.floor((end - now.getTime()) / 86_400_000),
  };
}

/** What a limit the token could read lacks, or `null` when it keeps all but collaborators out for long enough. */
export function interactionLimitLack(
  limit: Exclude<InteractionLimit, { kind: "hidden" }>,
): string | null {
  if (limit.kind === "none") return "none is set";

  if (limit.limit !== "collaborators_only") return `it is ${limit.limit}, wider than collaborators`;

  return limit.daysLeft <= RENEWAL_DAYS ? `it ends on ${limit.ends}` : null;
}

/** The command that sets the limit of the account that owns `repo`, when that account's own limit overrides the repository's. */
export function accountLimitFix(repo: string, limit: InteractionLimit): string | null {
  if (limit.kind !== "set" || limit.origin === "repository") return null;

  const account = limit.origin === "organization" ? `orgs/${repo.split("/")[0] ?? ""}` : "user";

  return `gh api -X PUT ${account}/interaction-limits -f limit=collaborators_only -f expiry=six_months: the ${limit.origin}'s limit overrides the repository's, for every public repository it owns`;
}

function interactionLimitSteps({ repo, interactionLimit }: State): Step[] {
  if (interactionLimit === null || interactionLimit.kind === "hidden") return [];

  const lack = interactionLimitLack(interactionLimit);

  if (lack === null || accountLimitFix(repo, interactionLimit) !== null) return [];

  const path = `repos/${repo}/interaction-limits`;

  return [
    {
      name: `let collaborators alone comment, open issues and open pull requests, for six months: ${lack}`,
      method: "PUT",
      path,
      body: { limit: "collaborators_only", expiry: "six_months" },
      // GitHub does not document whether setting a limit again moves its end date.
      refusal: (stdout) => {
        const after = interactionLimitOf({ kind: "ok", stdout }, new Date());
        const still = after.kind === "hidden" ? after.reason : interactionLimitLack(after);

        return still === null
          ? null
          : `GitHub took the call and the limit still falls short, ${still}; remove it with gh api -X DELETE ${path}, then run apply again`;
      },
    },
  ];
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

  const signer = signerOf(state);

  const lacking =
    REQUIRED_CHECKS.some((check) => state.rules.pinned.get(check) !== GITHUB_ACTIONS_APP) ||
    !state.rules.threadsResolved ||
    (state.ruleset?.body.bypass_actors.length ?? 0) > 0 ||
    (signer !== null && state.rules.pinned.get(SIGNED_CHECK) !== signer);

  const merged = lacking
    ? state.ruleset === null
      ? (mergedRuleset(RULESET, signer) ?? RULESET)
      : mergedRuleset(state.ruleset.body, signer)
    : null;

  const signedName = signer === null ? "" : `, ${SIGNED_CHECK} from the App ${signer}`;
  const holdsPullRequest = state.ruleset?.body.rules.some(({ type }) => type === "pull_request");
  const merges = holdsPullRequest === true ? "squash allowed" : PULL_REQUEST_HELD;

  const ruleset: Step[] =
    merged === null
      ? []
      : state.ruleset === null
        ? [
            {
              name: `create the ruleset ${RULESET.name} on ${defaultBranch}: ${BRANCH_HELD}, ${PULL_REQUEST_HELD}, the checks ${REQUIRED_CHECKS.join(", ")} from GitHub Actions${signedName}, resolved threads, no bypass actor: the owner is held too`,
              method: "POST",
              path: `repos/${repo}/rulesets`,
              body: merged,
            },
          ]
        : [
            {
              name: `add to the ruleset ${state.ruleset.id} what it lacks of these: ${BRANCH_HELD}, the checks ${REQUIRED_CHECKS.join(", ")} from GitHub Actions${signedName}, resolved threads, ${merges}; and empty its bypass actors: the owner is held too; its other rules stay`,
              method: "PUT",
              path: `repos/${repo}/rulesets/${state.ruleset.id}`,
              body: merged,
            },
          ];

  const environment = state.environment;
  const limited = environment.kind === "read" && environment.policies !== null;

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
          ...(environment.kind === "read" &&
          environment.policies?.includes(`branch ${defaultBranch}`) === true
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

  return [...labels, ...settings, ...interactionLimitSteps(state), ...ruleset, ...environmentSteps];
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

/** What the plan cannot take: each step this token may not read, or that waits for a gesture of the owner. */
export function pending(state: State): string[] {
  const hidden =
    state.environment.kind === "hidden"
      ? [
          `not visible  the environment ${ENVIRONMENT_NAME}: ${state.environment.reason}; run github.ts from a terminal whose gh may read it`,
        ]
      : [];

  const limit = state.interactionLimit;
  const accountFix = limit === null ? null : accountLimitFix(state.repo, limit);
  const lack = limit === null || limit.kind === "hidden" ? null : interactionLimitLack(limit);

  const limited =
    limit?.kind === "hidden"
      ? [
          `not visible  the interaction limit: ${limit.reason}; run github.ts from a terminal whose gh may read it`,
        ]
      : lack !== null && accountFix !== null
        ? [`not yet      the interaction limit, ${lack}: ${accountFix}`]
        : [];

  const unsigned =
    state.appId !== null && state.environment.kind !== "hidden" && signerOf(state) === null
      ? [
          `not yet      the check ${SIGNED_CHECK} from the App ${state.appId}: the environment ${ENVIRONMENT_NAME} does not hold ${APP_SECRETS.join(" and ")}; run apply with --app-id again once they are in`,
        ]
      : [];

  return [...limited, ...hidden, ...unsigned];
}

export function formatPlan(steps: readonly Step[], state: State): string {
  const lines = steps.map((step) => `would      ${step.name}`);

  return [
    ...(lines.length === 0
      ? ["identical  every automatic step this token can read is in place"]
      : lines),
    ...pending(state),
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
      value: `the repository ${repo} alone; from Claude Code, /install-github-app does the same: decline the GitHub Actions workflows it then offers, since the factory brings its own`,
      why: "the Worker pushes its branch and opens its pull request under your login through this App; a routine created before it cannot read the repository",
      unlocks: "the routine, and the Worker's pushes",
    },
    {
      name: GESTURE.factoryApp,
      link: appRegistrationUrl(repo, ownerIsOrganization),
      value: `the form comes filled: Contents, Pull requests, Issues and Checks on Read and write, no webhook, only on this account; keep or change the name ${name}-factory, then Create. On its page: Install App, on ${repo} alone. An App you already have, or whose permissions you change later, needs each of these on Read and write, and its installation must accept the change: GitHub asks on the installation's page, and until you accept, the App's token keeps the old permissions and the signed owner gate fails`,
      why: "a merge armed with a workflow's own GITHUB_TOKEN starts no push run of CI on the default branch, which trunk-red.yml reads; the App's token does, and only its own check run cannot be faked by a workflow a pull request adds",
      unlocks: "auto-merge that starts CI, and the signed owner gate",
    },
    {
      name: GESTURE.appSecrets,
      link: `https://github.com/${repo}/settings/environments`,
      value: `on the App's page, Generate a private key, which downloads a .pem file. In your terminal: gh secret set AGENTS_APP_ID --env ${ENVIRONMENT_NAME} --repo ${repo}, then type the App ID its page shows; gh secret set AGENTS_APP_KEY --env ${ENVIRONMENT_NAME} --repo ${repo} < <file>.pem; then delete the file, and gh secret delete AGENTS_APP_KEY --repo ${repo} if an older install set it there`,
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
      value: `the environment selector, New environment: the name ${name}, no repository, Limited network with the hosts of .github/factory/environment.json, Setup script .github/factory/bootstrap.sh, the variables of environment.json, a secret with its real value. Then edit it, Network secrets, Add secret: each key a request carries, with the hosts it goes to, so no session holds it`,
      why: "a cloud session gets nothing of your machine: what the Worker reaches and installs is that environment, which only you can edit",
      unlocks: "the routine, which runs in it",
    },
    {
      name: GESTURE.routineTrigger,
      link: "https://claude.ai/code/routines",
      value: `on the routine's page, the menu next to its name: Edit, the Trigger row, +, API, Generate token, shown once. In your terminal: gh secret set ROUTINE_FIRE_TOKEN --repo ${repo} and paste it`,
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

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

/** What the environment endpoint says of its deployment branches: `any`, `protected` or `custom`. */
export const ENVIRONMENT_JQ =
  'if .deployment_branch_policy == null then "any" elif .deployment_branch_policy.custom_branch_policies then "custom" else "protected" end';

/** One `<type> <name>` line per deployment policy of an environment. */
export const POLICIES_JQ = '.branch_policies[] | "\\(.type // "branch") \\(.name)"';

/** The environment from GitHub's answers: `policy` to ENVIRONMENT_JQ, `branches` to POLICIES_JQ, `secrets` its names. */
export function appEnvironmentOf(
  policy: GhAnswer,
  branches: GhAnswer | null,
  secrets: GhAnswer | null,
): AppEnvironment {
  if (policy.kind === "failed") {
    return policy.reason.includes("HTTP 404")
      ? { kind: "absent" }
      : { kind: "hidden", reason: policy.reason };
  }

  const kind = policy.stdout.trim();

  if (kind !== "any" && kind !== "protected" && kind !== "custom") {
    throw new Error(`the environment query printed ${JSON.stringify(policy.stdout)}`);
  }

  let policies: string[] | null = null;

  if (kind === "custom") {
    if (branches === null) throw new Error("the environment has custom policies, unread");

    if (branches.kind === "failed") return { kind: "hidden", reason: branches.reason };

    policies = lines(branches.stdout);
  }

  return {
    kind: "read",
    policies,
    secrets:
      secrets === null
        ? { kind: "hidden", reason: "not read" }
        : secrets.kind === "ok"
          ? { kind: "listed", names: new Set(lines(secrets.stdout)) }
          : { kind: "hidden", reason: secrets.reason },
  };
}

/** The environment as GitHub holds it, its secrets' names read only when `withSecrets`. */
export async function environmentOf(repo: string, withSecrets: boolean): Promise<AppEnvironment> {
  const path = `repos/${repo}/environments/${ENVIRONMENT_NAME}`;
  const policy = await ghAnswer(["api", path, "--jq", ENVIRONMENT_JQ]);
  const found = policy.kind === "ok";

  const [branches, secrets] = await Promise.all([
    found && policy.stdout.trim() === "custom"
      ? ghAnswer(["api", `${path}/deployment-branch-policies`, "--paginate", "--jq", POLICIES_JQ])
      : null,
    found && withSecrets
      ? ghAnswer([
          "secret",
          "list",
          "--env",
          ENVIRONMENT_NAME,
          "--repo",
          repo,
          "--json",
          "name",
          "--jq",
          ".[].name",
        ])
      : null,
  ]);

  return appEnvironmentOf(policy, branches, secrets);
}

/** The repository's interaction limit; `null`, unread, on a private one. */
export async function readInteractionLimit(
  repo: string,
  isPrivate: boolean,
): Promise<InteractionLimit | null> {
  return isPrivate
    ? null
    : interactionLimitOf(await ghAnswer(["api", `repos/${repo}/interaction-limits`]), new Date());
}

async function readState(repo: string, appId: string | null): Promise<State> {
  const [branch = "", auto = "", squash = "", visibility = ""] = (
    await gh([
      "api",
      `repos/${repo}`,
      "--jq",
      ".default_branch, .allow_auto_merge, .allow_squash_merge, .private",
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
    interactionLimit: await readInteractionLimit(repo, visibility === "true"),
    rules,
    ruleset: rulesets.find(({ body }) => targetsDefaultBranchAlone(body, branch)) ?? null,
    environment: await environmentOf(repo, appId !== null),
    appId,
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
    [
      "api",
      "-X",
      step.method,
      step.path,
      "--input",
      "-",
      ...(step.refusal === undefined ? ["--silent"] : []),
    ],
    JSON.stringify(step.body),
  );

  return answer.kind === "failed" ? answer.reason : (step.refusal?.(answer.stdout) ?? null);
}

const OPTIONS = {
  repo: { type: "string" },
  "app-id": { type: "string" },
  help: { type: "boolean", short: "h", default: false },
} as const;

export function argumentsOf(
  argv: readonly string[],
):
  | { action: "plan" | "apply" | "guide"; repo: string; appId: string | null }
  | { error: string }
  | null {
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

  if (!isRepo(repo)) return { error: `--repo is not owner/name: ${JSON.stringify(repo)}` };

  const appId = parsed.values["app-id"] ?? null;

  if (appId !== null && !/^[1-9][0-9]*$/u.test(appId)) {
    return { error: `--app-id is not an App ID: ${JSON.stringify(appId)}` };
  }

  return { action, repo, appId };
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

  const state = await readState(parsed.repo, parsed.appId);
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

  for (const line of pending(state)) console.log(line);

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
