/* The factory's states and required checks, and the one way its scripts call `gh`. */

import { run } from "../lib/platform/process.ts";

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

export const LABELS: readonly { readonly name: string; readonly description: string }[] = [
  { name: "ready", description: "The owner hands this issue to the factory" },
  { name: "in-progress", description: "A factory session works on this issue" },
  { name: "blocked", description: "Stopped by something outside the issue" },
  {
    name: "blocked-by-trunk",
    description: "Blocked by the red default branch: restarts once it is green",
  },
  { name: "needs-human", description: "A bound was reached: the factory stopped" },
  { name: "trunk-red", description: "The repair issue of a red default branch" },
  { name: "tier:low", description: "The head commit lands once its checks are green" },
  { name: "tier:human", description: "The head commit waits for the owner" },
  { name: "human-approved", description: "The owner approves this pull request's head commit" },
  {
    name: "floor-lifted",
    description: "The owner lets the kind of this reverted low pull request past the floor again",
  },
];

export const REQUIRED_CHECKS: readonly string[] = ["test", "review", "owner-gate"];

/** The check `owner-gate.yml` signs as the factory's App, which the ruleset requires from the App alone. */
export const SIGNED_CHECK = "owner-gate (signed)";

/** The `integration_id` of GitHub Actions, which any workflow a pull request adds writes as. */
export const GITHUB_ACTIONS_APP = "15368";

/** What the rules of every ruleset that targets the default branch require, merged. */
export type BranchRules = {
  readonly checks: ReadonlySet<string>;
  /** Each required check pinned to one App, with that App's `integration_id`. */
  readonly pinned: ReadonlyMap<string, string>;
  readonly threadsResolved: boolean;
  readonly mergeQueue: boolean;
  /** The repository's own rulesets among them, which `github.ts apply` may complete. */
  readonly repositoryRulesetIds: ReadonlySet<string>;
  /** Every ruleset among them, the organization's included. */
  readonly rulesetIds: ReadonlySet<string>;
};

/**
 * One tagged line per fact the rules endpoint holds: `check <context>`, `pinned <integration id> <context>`,
 * `threads`, `queue`, `ruleset <id>`, `applies <id>`.
 */
export const RULES_JQ = [
  '.[] | (if .type == "required_status_checks" then (.parameters.required_status_checks[]',
  '| "check \\(.context)", (if .integration_id == null then empty else "pinned \\(.integration_id) \\(.context)" end))',
  'elif .type == "pull_request" and .parameters.required_review_thread_resolution == true then "threads"',
  'elif .type == "merge_queue" then "queue" else empty end),',
  '(if .ruleset_source_type == "Repository" then "ruleset \\(.ruleset_id)" else empty end),',
  '"applies \\(.ruleset_id)"',
].join(" ");

export function parseRuleLines(text: string): BranchRules {
  const checks = new Set<string>();
  const pinned = new Map<string, string>();
  const rulesetIds = new Set<string>();
  let threadsResolved = false;
  let mergeQueue = false;
  const repositoryRulesetIds = new Set<string>();

  for (const line of lines(text)) {
    const [tag = "", ...rest] = line.split(" ");
    const value = rest.join(" ");

    if (tag === "check") checks.add(value);
    else if (tag === "pinned") {
      const [app = "", ...context] = rest;

      pinned.set(context.join(" "), app);
    } else if (tag === "threads") threadsResolved = true;
    else if (tag === "queue") mergeQueue = true;
    else if (tag === "ruleset") repositoryRulesetIds.add(value);
    else if (tag === "applies") rulesetIds.add(value);
    else throw new Error(`the rules query printed a line it should not: ${line}`);
  }

  return { checks, pinned, threadsResolved, mergeQueue, repositoryRulesetIds, rulesetIds };
}

export type GhAnswer =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "failed"; readonly reason: string };

/** The waits before each new try of a call whose connection to GitHub dropped: three tries in all. */
export const RETRY_WAITS_MS: readonly number[] = [1000, 3000];

/** What `gh` prints when the network, not GitHub, failed the call, or GitHub's front answered busy. */
const DROPPED =
  /connection reset|connection refused|broken pipe|i\/o timeout|TLS handshake timeout|timeout awaiting|unexpected EOF|no such host|HTTP 50[234]/iu;

const BODY_FLAGS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);

/**
 * Whether a second try of the call cannot do twice what the first did: a `gh api` call other than
 * a POST, which `gh` sends when told to or when the call has a body, and a `list` or `view` of
 * another command. A POST or a command such as `gh pr create` may have created its thing before
 * the answer was lost.
 */
function repeatable(args: readonly string[]): boolean {
  if (args[0] !== "api") return args[1] === "list" || args[1] === "view";

  const flag = args.findIndex((arg) => arg === "-X" || arg === "--method");

  if (flag !== -1) return args[flag + 1]?.toUpperCase() !== "POST";

  return !args.some((arg) => BODY_FLAGS.has(arg));
}

async function ghOnce(args: readonly string[], stdin?: string): Promise<GhAnswer> {
  const result = await run(["gh", ...args], stdin === undefined ? {} : { stdin });

  if (result.kind === "missing") throw new Error("gh is not on the PATH");

  if (result.kind === "timedOut" || result.code !== 0 || result.outputLost === true) {
    const [first = "no output"] = lines(result.stderr.trim());

    return { kind: "failed", reason: first };
  }

  return { kind: "ok", stdout: result.stdout };
}

/**
 * What `gh` printed, or the first line of its error; `stdin` is fed to it when given. A call the
 * network dropped is tried again after each of `RETRY_WAITS_MS` when it is `repeatable`.
 */
export async function ghAnswer(args: readonly string[], stdin?: string): Promise<GhAnswer> {
  let answer = await ghOnce(args, stdin);

  if (!repeatable(args)) return answer;

  for (const wait of RETRY_WAITS_MS) {
    if (answer.kind === "ok" || !DROPPED.test(answer.reason)) return answer;

    await Bun.sleep(wait);
    answer = await ghOnce(args, stdin);
  }

  return answer;
}

export async function gh(args: readonly string[]): Promise<string> {
  const answer = await ghAnswer(args);

  if (answer.kind === "failed") throw new Error(`gh ${args.join(" ")} failed: ${answer.reason}`);

  return answer.stdout;
}
