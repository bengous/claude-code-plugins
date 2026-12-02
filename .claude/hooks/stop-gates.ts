#!/usr/bin/env bun

/**
 * Stop hook — runs the gates in the session's checkout at the end of a turn
 * and blocks it, once, while one is red.
 *
 * The checkout is the one of the project's repository around the payload's
 * `cwd`: `CLAUDE_PROJECT_DIR` stays the launching checkout by design, and
 * `cwd` is the one field that follows a session into a worktree. The gates run
 * when that checkout holds work `origin/dev` lacks, a dirty tree or a commit,
 * whoever made it.
 *
 * One block per turn: Claude Code sets `stop_hook_active` on the Stop that
 * follows a block. Its own cap of eight blocks in a row starts again at each
 * tool call, so an agent that edits between two blocks never meets it.
 *
 * Skipped in plan mode, where a block loops through ExitPlanMode, while a
 * subagent, workflow or teammate runs in the background, since it may still be
 * editing, and in a cloud session, which the factory's verify hooks hold.
 */

import { $ } from "bun";

import { isRecord, stringField } from "../../agent-hooks/core/util/json.ts";
import { gitRead } from "../../tools/platform/git.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import { checkoutRoot, gitDiscoveryEnv } from "./checkout.ts";
import { HOOK_EXIT, inCloudSession } from "./hook-io.ts";

export interface StopInput {
  readonly cwd: string | undefined;
  /** The session the turn ends in, which `claude --resume` takes. */
  readonly sessionId: string | undefined;
  /** Claude Code is continuing because a Stop hook blocked. */
  readonly continuing: boolean;
  readonly planMode: boolean;
  /** A subagent, workflow or teammate of the session is running or pending. */
  readonly editing: boolean;
}

const GATES_COMMAND = ["bun", "./scripts/gates/run-gates.ts"];

const TRUNK = "origin/dev";

const EDITING_TASK_TYPES = new Set(["subagent", "workflow", "teammate"]);

const ACTIVE_TASK_STATUSES = new Set(["running", "pending"]);

/** The fields of a Stop payload the hook decides on, or null for a payload that is no JSON object. */
export function parseStopInput(raw: string): StopInput | null {
  try {
    const payload: unknown = JSON.parse(raw);

    if (!isRecord(payload)) return null;

    const tasks = payload["background_tasks"];

    return {
      cwd: stringField(payload, "cwd"),
      sessionId: stringField(payload, "session_id"),
      continuing: payload["stop_hook_active"] === true,
      planMode: payload["permission_mode"] === "plan",
      editing:
        Array.isArray(tasks) &&
        tasks.some(
          (task) =>
            isRecord(task) &&
            EDITING_TASK_TYPES.has(stringField(task, "type") ?? "") &&
            ACTIVE_TASK_STATUSES.has(stringField(task, "status") ?? ""),
        ),
    };
  } catch {
    return null;
  }
}

export function skipsGates(input: StopInput): boolean {
  return input.continuing || input.planMode || input.editing;
}

/**
 * Whether the checkout's tree differs from its HEAD. With `-uall` git names
 * each untracked file, and a repository nested in the checkout, an agent
 * worktree under `.claude/worktrees/` among them, as one entry that ends with
 * a slash: a checkout of its own, whose work is not this one's.
 */
export async function isDirty(checkout: string): Promise<boolean> {
  const env = await gitDiscoveryEnv();
  const args = ["-C", checkout, "status", "--porcelain", "-z", "-uall"];
  const entries = (await gitRead(args, { env, raw: true })).split("\0");

  return entries.some((entry) => entry !== "" && !entry.endsWith("/"));
}

/** The number of commits of the checkout's HEAD that the trunk lacks. */
export async function commitsAhead(checkout: string): Promise<number> {
  const env = await gitDiscoveryEnv();

  return Number(await gitRead(["-C", checkout, "rev-list", "--count", `${TRUNK}..HEAD`], { env }));
}

/** Whether the checkout holds a dirty tree or a commit the trunk lacks. */
export async function holdsWork(checkout: string): Promise<boolean> {
  return (await isDirty(checkout)) || (await commitsAhead(checkout)) > 0;
}

/** The report of red gates in the checkout around the session's `cwd`, or null when the turn may end. */
async function redGates(input: StopInput): Promise<string | null> {
  const projectDir = process.env["CLAUDE_PROJECT_DIR"] ?? process.cwd();
  const checkout = await checkoutRoot(input.cwd, projectDir);

  if (!(await holdsWork(checkout))) return null;

  const gates = await $`${GATES_COMMAND}`.cwd(checkout).nothrow().quiet();

  if (gates.exitCode === 0) return null;

  const report = `${gates.stdout.toString()}${gates.stderr.toString()}`.trim();

  return `\`${GATES_COMMAND.join(" ")}\` is red in ${checkout}; fix it before ending the turn.\n${report}`;
}

if (import.meta.main) {
  const input = parseStopInput(await Bun.stdin.text());

  if (input === null || inCloudSession(process.env) || skipsGates(input)) {
    process.exit(HOOK_EXIT.ALLOW);
  }

  try {
    const red = await redGates(input);

    if (red !== null) {
      console.error(red);
      process.exit(HOOK_EXIT.BLOCK);
    }
  } catch (error) {
    // Claude Code shows the first stderr line of a failed hook, and an
    // uncaught throw makes that line a Bun source frame.
    console.error(`stop-gates: ${messageOf(error)}`);
    process.exit(HOOK_EXIT.ERROR);
  }
}
