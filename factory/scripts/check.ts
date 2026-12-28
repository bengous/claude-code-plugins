#!/usr/bin/env bun

/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this module IS the boundary parser of what `gh` prints and of the repository's own YAML and JSON files: each reader narrows one field and treats a file of another shape as missing. */

import { parseArgs } from "node:util";

import { messageOf } from "../lib/platform/pure.ts";
import {
  parseCalibration,
  parseOwners,
  staleness,
} from "../templates/repo/.github/factory/tier.ts";
import {
  DECLARED_SETUP,
  declarationProblems,
  ENVIRONMENT,
  REDACTED,
  SETUP_SCRIPT,
} from "./environment.ts";
import {
  type BranchRules,
  gh,
  type GhAnswer,
  ghAnswer,
  LABELS,
  parseRuleLines,
  GITHUB_ACTIONS_APP,
  REQUIRED_CHECKS,
  RULES_JQ,
  SIGNED_CHECK,
} from "./gh.ts";
import {
  accountLimitFix,
  APP_SECRETS,
  type AppEnvironment,
  ENVIRONMENT_NAME,
  environmentOf,
  GESTURE,
  type InteractionLimit,
  interactionLimitLack,
  readInteractionLimit,
  RENEWAL_DAYS,
  type Secrets,
} from "./github.ts";
import { isRepo } from "./render.ts";
import { hookScripts, installedIn } from "./settings.ts";
import { ENVIRONMENT_FILES, readTemplates, REPO_PREFIX, SETTINGS_FRAGMENT } from "./templates.ts";

const USAGE = `Usage: check.ts --repo <owner/name>

  Reads, through gh, what the factory needs of a repository and prints one line per item:
  ok, missing with what fixes it, or not visible with why the token could not read it. The labels, the files on the default branch, a workflow's
  script where that workflow runs it from, what the gate, the review, CODEOWNERS, setup.sh, the
  verify skill and CLAUDE.md say, the hooks, run by the settings or by a script the settings run
  on the same event, and the github-flow plugin of its .claude/settings.json, the CI workflow trunk-red.yml
  names, the default branch's rulesets and their bypass actors, the owner-gate (signed) check
  they require from the factory's App, the environment factory that holds the App's key and
  its deployment branches, the auto-merge and squash merge settings, on a public repository
  the interaction limit to collaborators, missing from ${RENEWAL_DAYS} days before it ends, whether GitHub
  Actions runs the workflows' actions, and the secret names, the repository's and the environment's.
  Writes nothing; reads secret names only. The last line counts the items by kind: automatic
  (github.ts apply), guided (github.ts guide) and owner's.
  Exit 0 when every item is ok, 1 when one is missing or not visible, 2 on an error.`;

/** The repository's secrets, which the owner sets in his terminal, each with the gesture that sets it. */
export const SECRETS: ReadonlyMap<string, string> = new Map([
  ["CLAUDE_CODE_OAUTH_TOKEN", GESTURE.oauthToken],
  ["ROUTINE_FIRE_TOKEN", GESTURE.routineTrigger],
]);

/** The App's private key: as a repository secret, any workflow a pull request adds reads it. */
export const APP_KEY = "AGENTS_APP_KEY";

export const VERIFY_SKILL = ".claude/skills/verify/SKILL.md";

export const SETTINGS = ".claude/settings.json";

export const VERIFY_HOOK = ".claude/hooks/require-verify.sh";

export const TRUNK_RED = ".github/workflows/trunk-red.yml";

export const TIER_CASES = ".github/factory/tier-cases.json";

export const TIER_PROMPT = ".github/factory/tier-prompt.md";

/** Every file the factory needs on the default branch: its templates, and the three the install writes per repository. */
export function requiredFiles(): readonly string[] {
  return [
    ...readTemplates()
      .filter(({ path }) => path.startsWith(REPO_PREFIX))
      .map(({ path }) => path.slice(REPO_PREFIX.length)),
    VERIFY_SKILL,
    SETTINGS,
    "CLAUDE.md",
  ];
}

/** The scripts only a workflow runs, each with that workflow, which says where the repository keeps it. */
const RUN_BY: ReadonlyMap<string, string> = new Map([
  [".github/factory/review-relaunch.ts", ".github/workflows/review-relaunch.yml"],
  [".github/factory/signed-check.ts", ".github/workflows/owner-gate.yml"],
]);

/** Where the repository keeps the required file `path`: a workflow's script is where that workflow runs it from. */
export function placeOf(path: string, files: ReadonlyMap<string, string>): string {
  const workflow = files.get(RUN_BY.get(path) ?? "") ?? "";
  const name = path.slice(path.lastIndexOf("/") + 1).replaceAll(".", String.raw`\.`);

  return (
    new RegExp(String.raw`\bbun (?:\./)?([\w./-]+/${name})\b`, "u").exec(workflow)?.[1] ?? path
  );
}

type ContentRule = {
  readonly path: string;
  readonly says: string;
  readonly holds: (text: string) => boolean;
  readonly fix: string;
};

const OWNED_PATHS: readonly string[] = ["/.github/", "/.claude/"];

const TEMPLATE_FIX =
  "remove it, run install.ts repo, which writes the template's (without --force, which overwrites every adapted file)";

/** What a required file must say, beyond being on the default branch: a kept older version passes its existence. */
export const CONTENT_RULES: readonly ContentRule[] = [
  {
    path: ".github/workflows/owner-gate.yml",
    says: "runs .github/factory/tier.ts and reads the label human-approved",
    holds: (text) => text.includes(".github/factory/tier.ts") && text.includes("human-approved"),
    fix: TEMPLATE_FIX,
  },
  {
    path: ".github/workflows/review.yml",
    says: "names the label needs-human",
    holds: (text) => text.includes("needs-human"),
    fix: TEMPLATE_FIX,
  },
  ...[".github/workflows/owner-gate.yml", ".github/workflows/review.yml"].map((path) => ({
    path,
    says: "judges a pull request against the default branch only",
    holds: (text: string) => text.includes("github.event.pull_request.base.ref"),
    fix: TEMPLATE_FIX,
  })),
  {
    path: ".github/CODEOWNERS",
    says: `lists ${OWNED_PATHS.join(", ")}, and path prefixes from the root alone`,
    holds: (text) =>
      parseOwners(text).kind === "read" &&
      OWNED_PATHS.every((owned) =>
        lines(text).some((line) => line.trim().split(/\s+/u)[0] === owned),
      ),
    fix: "add a line for each, owned by the owner, and remove every glob line and every path not written from the root: the owner gate reads path prefixes from the root alone, and holds every change for the owner when it meets another line",
  },
  {
    path: ENVIRONMENT,
    says: "declares the network, the variables and the setup script, with no value on a variable named like a secret",
    holds: (text) => declarationProblems(text).length === 0,
    fix: `write it as the template holds it: a network, environment_variables and ${DECLARED_SETUP} as setup_script; a variable whose name has a word ending in secret, token, password, credential or key keeps the value ${REDACTED}, its real value stays on claude.ai`,
  },
  {
    path: DECLARED_SETUP,
    says: `runs the clone's ${SETUP_SCRIPT}`,
    holds: (text) =>
      text.includes(`exec bash "\${scripts[0]}"`) &&
      text.includes(`"\${HOMES}"/*/*/${SETUP_SCRIPT}`),
    fix: "remove it and run install.ts environment, which writes the template's, then load it once in the environment's settings, under Setup script",
  },
  {
    path: SETUP_SCRIPT,
    says: "installs the github-flow plugin, which a cloud session does not install from the settings, or names the claude.ai account's copy, github-flow@synced",
    holds: (text) =>
      (text.includes("claude plugin install") && text.includes("github-flow@bengous-plugins")) ||
      text.includes("github-flow@synced"),
    fix: "add the template's install_plugin step to it: the next session runs it; or, when the owner added the plugin to his claude.ai account at https://claude.ai/customize/plugins, a comment that says so and names github-flow@synced",
  },
  {
    path: VERIFY_HOOK,
    says: "records the tree a session starts from",
    holds: (text) => /^\s*start\)/mu.test(text),
    fix: "remove it and run install.ts repo, which writes the template's: the settings run it with `start` when a session starts, which an older script refuses",
  },
  {
    path: VERIFY_SKILL,
    says: "carries no disable-model-invocation: true",
    holds: (text) => !/^disable-model-invocation:\s*true\s*$/mu.test(text),
    fix: "remove disable-model-invocation from its front matter: the session runs the skill by itself",
  },
  {
    path: "CLAUDE.md",
    says: "names the labels needs-human and human-approved",
    holds: (text) => text.includes("needs-human") && text.includes("human-approved"),
    fix: "merge the factory's sections into CLAUDE.md",
  },
];

export interface Workflow {
  readonly events: ReadonlySet<string>;
  /** The branches its `push` trigger names; `null` when it names none, which is every branch. */
  readonly pushBranches: readonly string[] | null;
  readonly checks: ReadonlySet<string>;
  /** The events among `pull_request` and `push` whose trigger has a `paths` or `paths-ignore` filter. */
  readonly pathFiltered: readonly string[];
}

export type Ci =
  | { readonly kind: "unnamed" }
  | { readonly kind: "absent"; readonly name: string }
  | { readonly kind: "read"; readonly name: string; readonly workflow: Workflow };

export type Facts = {
  readonly repo: string;
  readonly defaultBranch: string;
  readonly isPrivate: boolean;
  /** `null` when the token may not see the setting. */
  readonly allowAutoMerge: boolean | null;
  /** `null` when the token may not see the setting. */
  readonly allowSquashMerge: boolean | null;
  /** `null` on a private repository, which only its collaborators reach. */
  readonly interactionLimit: InteractionLimit | null;
  readonly labels: ReadonlySet<string>;
  /** Each file read on the default branch, with its text: the required ones, and the scripts they run. */
  readonly files: ReadonlyMap<string, string>;
  readonly hooksInstalled: boolean;
  readonly pluginOn: boolean;
  readonly ci: Ci;
  /** Why the owner gate runs the floor alone, as `tier.ts` decides it; `null` when the classifier judges. */
  readonly tierStale: string | null;
  /** What a workflow's token may do by default: `read`, `write`, or `null` when this token cannot see it. */
  readonly workflowToken: string | null;
  readonly rules: BranchRules;
  readonly bypass: Bypass;
  readonly actions: Actions;
  readonly secrets: Secrets;
  readonly environment: AppEnvironment;
};

/** The rulesets of the default branch that have a bypass actor, or why the token could not read them. */
export type Bypass =
  | { readonly kind: "read"; readonly rulesets: readonly string[] }
  | { readonly kind: "hidden"; readonly reason: string };

/** Whether GitHub Actions runs, and which actions it allows: `all`, `selected` or `local_only`. */
export type Actions =
  | { readonly kind: "read"; readonly enabled: boolean; readonly allowed: string }
  | { readonly kind: "hidden"; readonly reason: string };

/**
 * Who closes an item: `automatic`, `github.ts apply`; `guided`, a gesture of the owner that
 * `github.ts guide` gives with its link; `owner`, what he writes or decides with the install.
 */
export type Kind = "automatic" | "guided" | "owner";

export type Item = {
  readonly name: string;
  readonly ok: boolean;
  /** Why the token could not read what decides the item, which is then not ok and has no fix to follow. */
  readonly hidden?: string | undefined;
  readonly fix: string;
  readonly kind: Kind;
};

export const REPOSITORY_JQ = [
  '.default_branch, (if has("allow_auto_merge") then .allow_auto_merge else "unknown" end), .private,',
  '(if has("allow_squash_merge") then .allow_squash_merge else "unknown" end)',
].join(" ");

/**
 * GitHub returns a ruleset's `bypass_actors` only to a token that may edit the ruleset. Prints their count, or
 * `signatures` for one App that bypasses a ruleset requiring signed commits and nothing else: the agents' App, which
 * signs none of its commits, and which every other rule still holds.
 */
export const BYPASS_JQ = [
  'if has("bypass_actors") | not then "unknown"',
  'elif (.bypass_actors | length) == 1 and .bypass_actors[0].actor_type == "Integration"',
  'and ([.rules[].type] == ["required_signatures"]) then "signatures"',
  "else (.bypass_actors | length) end",
].join(" ");

export const ACTIONS_JQ = '"\\(.enabled) \\(.allowed_actions // "none")"';

export const ALLOWED_ACTIONS =
  "actions/checkout, oven-sh/setup-bun and anthropics/claude-code-action";

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

const flag = (value: string): boolean | null =>
  value === "true" ? true : value === "false" ? false : null;

export function parseRepositoryLines(
  text: string,
): Pick<Facts, "defaultBranch" | "allowAutoMerge" | "isPrivate" | "allowSquashMerge"> {
  const [defaultBranch, auto, visibility, squash, ...extra] = lines(text);

  if (
    defaultBranch === undefined ||
    auto === undefined ||
    (visibility !== "true" && visibility !== "false") ||
    squash === undefined ||
    extra.length > 0
  ) {
    throw new Error(`the repository query printed ${JSON.stringify(text)}`);
  }

  return {
    defaultBranch,
    allowAutoMerge: flag(auto),
    isPrivate: visibility === "true",
    allowSquashMerge: flag(squash),
  };
}

export function bypassOf(
  answers: readonly { readonly id: string; readonly answer: GhAnswer }[],
): Bypass {
  const withActors: string[] = [];

  for (const { id, answer } of answers) {
    if (answer.kind === "failed") return { kind: "hidden", reason: answer.reason };

    const count = answer.stdout.trim();

    if (count === "unknown") {
      return {
        kind: "hidden",
        reason: `this token may not read the bypass actors of ruleset ${id}`,
      };
    }

    if (count === "signatures") continue;

    if (!/^\d+$/u.test(count)) {
      throw new Error(`the ruleset ${id} query printed ${JSON.stringify(answer.stdout)}`);
    }

    if (count !== "0") withActors.push(id);
  }

  return { kind: "read", rulesets: withActors };
}

export function actionsOf(answer: GhAnswer): Actions {
  if (answer.kind === "failed") return { kind: "hidden", reason: answer.reason };

  const [enabled, allowed, ...extra] = answer.stdout.trim().split(" ");

  if ((enabled !== "true" && enabled !== "false") || allowed === undefined || extra.length > 0) {
    throw new Error(`the actions permissions query printed ${JSON.stringify(answer.stdout)}`);
  }

  return { kind: "read", enabled: enabled === "true", allowed };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The workflow `trunk-red.yml` listens to, as the install wrote it: `workflows: ["<name>"]`. */
export function ciNameOf(trunkRed: string): string | null {
  return /^\s*workflows:\s*\["([^"]+)"\]\s*$/mu.exec(trunkRed)?.[1] ?? null;
}

/** A workflow file's triggers and jobs; `null` when the file is not a workflow. */
export function parseWorkflow(text: string): Workflow | null {
  let parsed: unknown;

  try {
    parsed = Bun.YAML.parse(text);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !isRecord(parsed["jobs"])) return null;

  const on = parsed["on"];

  const events =
    typeof on === "string"
      ? [on]
      : Array.isArray(on)
        ? on.filter((event): event is string => typeof event === "string")
        : isRecord(on)
          ? Object.keys(on)
          : [];

  const push = isRecord(on) ? on["push"] : null;
  const branches = isRecord(push) ? push["branches"] : null;

  return {
    events: new Set(events),
    pushBranches: Array.isArray(branches)
      ? branches.filter((branch): branch is string => typeof branch === "string")
      : null,
    checks: new Set(Object.entries(parsed["jobs"]).flatMap(([id, job]) => checksOf(id, job))),
    pathFiltered: ["pull_request", "push"].filter((event) => {
      const trigger = isRecord(on) ? on[event] : null;

      return isRecord(trigger) && ("paths" in trigger || "paths-ignore" in trigger);
    }),
  };
}

function checksOf(id: string, job: unknown): string[] {
  if (!isRecord(job)) return [id];

  const strategy = job["strategy"];

  // A matrix job reports one check per combination, `<name> (<values>)`, never its bare name.
  if (isRecord(strategy) && "matrix" in strategy) return [];

  const name = job["name"];

  if (name === undefined) return [id];

  return typeof name === "string" ? [name] : [];
}

/** What the owner gate's `staleness` answers for these files; `null` when the classifier judges. */
export function tierStalenessOf(cases: string | null, prompt: string | null): string | null {
  if (cases === null || prompt === null) {
    return `the floor runs alone: ${cases === null ? TIER_CASES : TIER_PROMPT} is not on the default branch`;
  }

  return staleness(parseCalibration(cases), prompt);
}

type Judged = Omit<Item, "kind">;

/** GitHub leaves a repository's merge settings out of its answer to a token that may not see them. */
const UNSEEN_SETTING = "GitHub does not show this setting to this token";

const kinded =
  (kind: Kind) =>
  (item: Judged): Item => ({ ...item, kind });

/** The fix of every item `github.ts apply` sets. */
const apply = (repo: string): string => `github.ts apply --repo ${repo}`;

/** The fix of an item only the owner's gesture sets. */
const guide = (repo: string, gesture: string): string =>
  `the owner's gesture "${gesture}", which github.ts guide --repo ${repo} gives with its link`;

/** The environment that holds the App's key: only a run on the default branch may read it. */
function environmentItem({ repo, defaultBranch, environment }: Facts): Judged {
  const env = `repos/${repo}/environments/${ENVIRONMENT_NAME}`;
  const alone = `branch ${defaultBranch}`;

  if (environment.kind === "hidden") {
    return {
      name: `environment ${ENVIRONMENT_NAME} deploys from ${defaultBranch} alone`,
      ok: false,
      hidden: environment.reason,
      fix: apply(repo),
    };
  }

  const others =
    environment.kind === "read" ? (environment.policies ?? []).filter((p) => p !== alone) : [];

  return {
    name:
      environment.kind === "absent"
        ? `environment ${ENVIRONMENT_NAME}, which holds the App's key and deploys from ${defaultBranch} alone`
        : `environment ${ENVIRONMENT_NAME} deploys from ${defaultBranch} alone`,
    ok:
      environment.kind === "read" &&
      environment.policies?.length === 1 &&
      environment.policies[0] === alone,
    fix:
      others.length === 0
        ? apply(repo)
        : `delete the deployment policies ${others.join(", ")} with gh api -X DELETE ${env}/deployment-branch-policies/<id>, or at https://github.com/${repo}/settings/environments: a run on any other ref, a pull request's own workflow among them, must not read the App's key`,
  };
}

/** The limit that keeps all but collaborators from commenting; none is asked of a private repository. */
function interactionLimitItems({ repo, interactionLimit }: Facts): Judged[] {
  if (interactionLimit === null) return [];

  const name = "interaction limit: collaborators alone comment, open issues and open pull requests";
  const fix = accountLimitFix(repo, interactionLimit) ?? apply(repo);

  if (interactionLimit.kind === "hidden") {
    return [{ name, ok: false, hidden: interactionLimit.reason, fix }];
  }

  const lack = interactionLimitLack(interactionLimit);

  if (lack !== null) return [{ name: `${name} (${lack})`, ok: false, fix }];

  return [
    {
      name: interactionLimit.kind === "set" ? `${name}, until ${interactionLimit.ends}` : name,
      ok: true,
      fix,
    },
  ];
}

function ciItems(facts: Facts): Judged[] {
  const { ci } = facts;
  const branch = facts.defaultBranch;

  if (ci.kind === "unnamed") {
    return [
      {
        name: "trunk-red.yml names the CI workflow",
        ok: false,
        fix: `remove ${TRUNK_RED} if it is there, run install.ts repo with --ci <the CI workflow's name>, and land the file`,
      },
    ];
  }

  if (ci.kind === "absent") {
    return [
      {
        name: `the CI workflow "${ci.name}", which trunk-red.yml listens to, exists`,
        ok: false,
        fix: `name the workflow "${ci.name}", or remove ${TRUNK_RED} and run install.ts repo with --ci <its name>`,
      },
    ];
  }

  const { events, pushBranches, checks, pathFiltered } = ci.workflow;
  const fix = `add it to the workflow "${ci.name}": the ruleset requires its test check, and trunk-red.yml reads its runs on ${branch}`;

  return [
    {
      name: `the CI workflow "${ci.name}" has a job that reports the check test`,
      ok: checks.has("test"),
      fix: `give a job of the workflow "${ci.name}" the id test and no name, or the name test, and no matrix: the ruleset requires a check named test`,
    },
    {
      name: `the CI workflow "${ci.name}" has no paths filter on pull_request or push`,
      ok: pathFiltered.length === 0,
      fix: `remove paths and paths-ignore from on.${pathFiltered.join(" and on.")}: the required check test never reports on a change they filter out`,
    },
    {
      name: `the CI workflow "${ci.name}" runs on pull_request`,
      ok: events.has("pull_request"),
      fix,
    },
    {
      name: `the CI workflow "${ci.name}" runs on push to ${branch}`,
      ok: events.has("push") && (pushBranches === null || pushBranches.includes(branch)),
      fix,
    },
  ];
}

function bypassItem({ repo, defaultBranch, bypass }: Facts): Judged {
  const name = `${defaultBranch}'s rulesets have no bypass actor but an App on a signed-commits rule alone`;
  const fix = `${apply(repo)}, which empties those of the ruleset that targets ${defaultBranch} alone; another ruleset's, at https://github.com/${repo}/settings/rules or in its organization's settings. The agents' App, whose commits are unsigned, may bypass a ruleset whose one rule requires signed commits`;

  return bypass.kind === "hidden"
    ? { name, ok: false, hidden: bypass.reason, fix }
    : { name, ok: bypass.rulesets.length === 0, fix };
}

function actionsItem({ repo, actions }: Facts): Judged {
  const fix = `gh api -X PUT repos/${repo}/actions/permissions -F enabled=true -f allowed_actions=all, or allow ${ALLOWED_ACTIONS}`;

  if (actions.kind === "hidden") {
    return {
      name: "GitHub Actions runs the workflows' actions",
      ok: false,
      hidden: actions.reason,
      fix,
    };
  }

  if (!actions.enabled) return { name: "GitHub Actions enabled", ok: false, fix };

  if (actions.allowed === "all") return { name: "GitHub Actions runs every action", ok: true, fix };

  return actions.allowed === "selected"
    ? {
        name: `GitHub Actions runs selected actions only: the owner checks that it allows ${ALLOWED_ACTIONS}`,
        ok: true,
        fix,
      }
    : { name: `GitHub Actions runs ${ALLOWED_ACTIONS}`, ok: false, fix };
}

/** Every item the factory needs, in a fixed order, each judged from the facts read. */
export function evaluate(facts: Facts): Item[] {
  const { repo, rules } = facts;
  const branch = facts.defaultBranch;
  const automatic = apply(repo);

  const fileFix = (path: string): string => {
    if (path === VERIFY_SKILL) return "record the verify recipe, step 4 of /factory:install";

    if (path === "CLAUDE.md") return "merge the factory's sections into CLAUDE.md";

    if (ENVIRONMENT_FILES.includes(`${REPO_PREFIX}${path}`)) return "run install.ts environment";

    return path === SETTINGS
      ? "run install.ts repo, which merges the hooks and the deny rules into it"
      : "run install.ts repo";
  };

  const owner: Judged[] = [
    ...requiredFiles().map((path) => {
      const place = placeOf(path, facts.files);
      const fix = place === path ? fileFix(path) : `write the script ${RUN_BY.get(path)} runs`;

      return {
        name: `${place} on ${branch}`,
        ok: facts.files.has(place),
        fix: `${fix}, then land it on ${branch}`,
      };
    }),
    ...CONTENT_RULES.flatMap(({ path, says, holds, fix }) => {
      const text = facts.files.get(path);

      return text === undefined
        ? []
        : [{ name: `${path} ${says}`, ok: holds(text), fix: `${fix}, then land it on ${branch}` }];
    }),
    {
      name: `${SETTINGS} runs the factory's hooks and holds its deny rules`,
      ok: facts.hooksInstalled,
      fix: `run install.ts repo, which merges the hooks and the deny rules into it, then land it on ${branch}`,
    },
    {
      name: `${SETTINGS} turns on the github-flow plugin, from its marketplace's main branch`,
      ok: facts.pluginOn,
      fix: `set its enabledPlugins and extraKnownMarketplaces entries to those of the factory's settings.json, true for the plugin: install.ts repo keeps a value the file already holds; then land it on ${branch}`,
    },
    ...ciItems(facts),
  ];

  const pinnedTo = rules.pinned.get(SIGNED_CHECK);

  const settings: Judged[] = [
    ...LABELS.map(({ name }) => ({
      name: `label ${name}`,
      ok: facts.labels.has(name),
      fix: automatic,
    })),
    ...REQUIRED_CHECKS.map((check) => ({
      name: `${branch} requires the check ${check} from GitHub Actions`,
      ok: rules.pinned.get(check) === GITHUB_ACTIONS_APP,
      fix: automatic,
    })),
    {
      name: `${branch} requires resolved review threads`,
      ok: rules.threadsResolved,
      fix: automatic,
    },
    {
      name: `${branch} requires the check ${SIGNED_CHECK} from the factory's App`,
      ok: pinnedTo !== undefined && pinnedTo !== GITHUB_ACTIONS_APP,
      fix: `${automatic} --app-id <the App ID of the factory's App>, once the App's id and key are in the environment ${ENVIRONMENT_NAME}: a check any workflow writes, under the name owner-gate, a pull request's workflow can forge`,
    },
    bypassItem(facts),
    {
      name: "auto-merge allowed",
      ok: facts.allowAutoMerge === true,
      hidden: facts.allowAutoMerge === null ? UNSEEN_SETTING : undefined,
      fix: automatic,
    },
    {
      name: "squash merge allowed",
      ok: facts.allowSquashMerge === true,
      hidden: facts.allowSquashMerge === null ? UNSEEN_SETTING : undefined,
      fix: automatic,
    },
    ...interactionLimitItems(facts),
    environmentItem(facts),
  ];

  const secretItem = (
    secrets: Secrets,
    secret: string,
    where: string,
    gesture: string,
  ): Judged => ({
    name: `secret ${secret}${where}`,
    ok: secrets.kind === "listed" && secrets.names.has(secret),
    hidden: secrets.kind === "hidden" ? secrets.reason : undefined,
    fix: guide(repo, gesture),
  });

  const envSecrets: Secrets =
    facts.environment.kind === "read"
      ? facts.environment.secrets
      : facts.environment.kind === "hidden"
        ? facts.environment
        : { kind: "listed", names: new Set() };

  const guided: Judged[] = [
    ...[...SECRETS].map(([secret, gesture]) => secretItem(facts.secrets, secret, "", gesture)),
    ...APP_SECRETS.map((secret) =>
      secretItem(envSecrets, secret, ` in the environment ${ENVIRONMENT_NAME}`, GESTURE.appSecrets),
    ),
    {
      name: `${APP_KEY} is no repository secret`,
      ok: facts.secrets.kind === "listed" && !facts.secrets.names.has(APP_KEY),
      hidden: facts.secrets.kind === "hidden" ? facts.secrets.reason : undefined,
      fix: `gh secret delete ${APP_KEY} --repo ${repo}, once it is set in the environment ${ENVIRONMENT_NAME}: a workflow a pull request adds reads every repository secret, and would sign as the App`,
    },
  ];

  const notes: Judged[] = [
    actionsItem(facts),
    ...(rules.mergeQueue
      ? [
          {
            name: `${branch} has no merge queue, on which ${SIGNED_CHECK} never reports`,
            ok: false,
            fix: `remove the merge_queue rule from the ruleset at https://github.com/${repo}/settings/rules: the App's key is out of reach of a merge group's branch, so the factory's App cannot sign its owner-gate there, and a merge group would wait for ${SIGNED_CHECK} until it times out`,
          },
        ]
      : []),
    {
      name: rules.mergeQueue
        ? `${branch} has a merge queue`
        : `${branch} has no merge queue: a pull request merges once its checks pass; conflict.yml marks one that conflicts, and trunk-red.yml has a red ${branch} repaired`,
      ok: true,
      fix: "",
    },
    ...(facts.isPrivate
      ? [
          {
            name: `private repository: a workflow's token defaults to ${facts.workflowToken ?? "a level this token cannot see"}. The factory's workflows declare what they need; a job of your own that reads more than the code, pull requests included, declares its permissions too`,
            ok: true,
            fix: "",
          },
        ]
      : []),
    {
      name:
        facts.tierStale === null
          ? "tier cases validated: the classifier judges what passes the floor"
          : `tier cases not validated, every change waits for the owner: ${facts.tierStale}`,
      ok: true,
      fix: "",
    },
  ];

  return [
    ...settings.map(kinded("automatic")),
    ...guided.map(kinded("guided")),
    ...owner.map(kinded("owner")),
    ...notes.map(kinded("owner")),
  ];
}

const KIND_WORDS: readonly (readonly [Kind, string])[] = [
  ["automatic", "automatic"],
  ["guided", "guided"],
  ["owner", "owner's"],
];

/** The count of each kind: how many of its items are ok, out of all; then of the items not visible, if any. */
export function tally(items: readonly Item[]): string {
  const counts = KIND_WORDS.map(([kind, word]) => {
    const of = items.filter((item) => item.kind === kind);

    return `${word} ${of.filter((item) => item.ok).length}/${of.length} ok`;
  });

  const hidden = items.filter((item) => item.hidden !== undefined).length;

  return `gestures: ${counts.join(", ")}${hidden === 0 ? "" : `; ${hidden} not visible`}`;
}

/** No fix on an item not visible: the setting may be in place, and one of the fixes deletes a secret. */
function lineOf({ name, ok, hidden, fix }: Item): string {
  if (ok) return `ok       ${name}`;

  return hidden === undefined
    ? `missing  ${name}: ${fix}`
    : `not visible  ${name}: ${hidden}; run check.ts from a terminal whose gh may read it`;
}

export function format(items: readonly Item[]): string {
  return [...items.map((item) => lineOf(item)), tally(items)].join("\n");
}

function secretsOf(answer: GhAnswer): Secrets {
  return answer.kind === "ok"
    ? { kind: "listed", names: new Set(lines(answer.stdout)) }
    : { kind: "hidden", reason: answer.reason };
}

/** `null` when the branch has no such file. */
async function fileOf(repo: string, branch: string, path: string): Promise<string | null> {
  const answer = await ghAnswer([
    "api",
    `repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`,
    "-H",
    "Accept: application/vnd.github.raw",
  ]);

  if (answer.kind === "ok") return answer.stdout;

  if (answer.reason.includes("HTTP 404")) return null;

  throw new Error(`gh api repos/${repo}/contents/${path} failed: ${answer.reason}`);
}

async function ciOf(repo: string, branch: string, trunkRed: string | null): Promise<Ci> {
  const name = trunkRed === null ? null : ciNameOf(trunkRed);

  if (name === null) return { kind: "unnamed" };

  const workflows = lines(
    await gh([
      "api",
      `repos/${repo}/actions/workflows`,
      "--paginate",
      "--jq",
      '.workflows[] | "\\(.path)\\t\\(.name)"',
    ]),
  ).map((line) => line.split("\t"));

  const path = workflows.find(([, known]) => known === name)?.[0];
  const text = path === undefined ? null : await fileOf(repo, branch, path);
  const workflow = text === null ? null : parseWorkflow(text);

  return workflow === null ? { kind: "absent", name } : { kind: "read", name, workflow };
}

async function readFacts(repo: string): Promise<Facts> {
  const repository = parseRepositoryLines(
    await gh(["api", `repos/${repo}`, "--jq", REPOSITORY_JQ]),
  );

  const branch = repository.defaultBranch;
  const required = requiredFiles();

  const read = async (paths: readonly string[]): Promise<(readonly [string, string])[]> => {
    const texts = await Promise.all(paths.map((path) => fileOf(repo, branch, path)));

    return paths.flatMap((path, index) => {
      const text = texts[index] ?? null;

      return text === null ? [] : [[path, text] as const];
    });
  };

  const [labels, ruleLines, secrets, token, actions, found, environment, interactionLimit] =
    await Promise.all([
      gh(["api", `repos/${repo}/labels`, "--paginate", "--jq", ".[].name"]),
      gh(["api", `repos/${repo}/rules/branches/${branch}`, "--paginate", "--jq", RULES_JQ]),
      ghAnswer(["secret", "list", "--repo", repo, "--json", "name", "--jq", ".[].name"]),
      ghAnswer([
        "api",
        `repos/${repo}/actions/permissions/workflow`,
        "--jq",
        ".default_workflow_permissions",
      ]),
      ghAnswer(["api", `repos/${repo}/actions/permissions`, "--jq", ACTIONS_JQ]),
      read(required),
      environmentOf(repo, true),
      readInteractionLimit(repo, repository.isPrivate),
    ]);

  const rules = parseRuleLines(ruleLines);

  const bypass = await Promise.all(
    [...rules.rulesetIds].map(async (id) => ({
      id,
      answer: await ghAnswer(["api", `repos/${repo}/rulesets/${id}`, "--jq", BYPASS_JQ]),
    })),
  );

  const files = new Map(found);
  const settings = files.get(SETTINGS) ?? null;

  const scripts = new Set([
    ...required.map((path) => placeOf(path, files)),
    ...hookScripts(settings ?? "{}"),
  ]);

  const others = [...scripts].filter((path) => !required.includes(path));

  for (const [path, text] of await read(others)) files.set(path, text);

  const fragment = readTemplates().find(({ path }) => path === SETTINGS_FRAGMENT)?.content ?? "{}";
  const installed = settings === null ? null : installedIn(settings, fragment, files);

  return {
    repo,
    ...repository,
    interactionLimit,
    labels: new Set(lines(labels)),
    files,
    hooksInstalled: installed?.hooks ?? false,
    pluginOn: installed?.plugins ?? false,
    ci: await ciOf(repo, branch, files.get(TRUNK_RED) ?? null),
    tierStale: tierStalenessOf(files.get(TIER_CASES) ?? null, files.get(TIER_PROMPT) ?? null),
    workflowToken: token.kind === "ok" ? token.stdout.trim() : null,
    rules,
    bypass: bypassOf(bypass),
    actions: actionsOf(actions),
    secrets: secretsOf(secrets),
    environment,
  };
}

const OPTIONS = {
  repo: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
} as const;

/** The repository to check, or the reason the arguments name none. */
export function repoArgument(argv: readonly string[]): { repo: string } | { error: string } | null {
  let values: { repo?: string | undefined; help: boolean };

  try {
    ({ values } = parseArgs({ args: [...argv], options: OPTIONS, strict: true }));
  } catch (error) {
    return { error: messageOf(error) };
  }

  if (values.help) return null;

  if (values.repo === undefined) return { error: "--repo is missing" };

  return isRepo(values.repo)
    ? { repo: values.repo }
    : { error: `--repo is not owner/name: ${JSON.stringify(values.repo)}` };
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = repoArgument(argv);

  if (parsed === null) {
    console.log(USAGE);

    return 0;
  }

  if ("error" in parsed) {
    console.error(`check: ${parsed.error}\n\n${USAGE}`);

    return 2;
  }

  const items = evaluate(await readFacts(parsed.repo));
  console.log(format(items));

  return items.every((item) => item.ok) ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(await main(Bun.argv.slice(2)));
  } catch (error) {
    console.error(`check: ${messageOf(error)}`);
    process.exit(2);
  }
}
