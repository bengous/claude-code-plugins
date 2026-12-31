/* oxlint-disable anti-slop/no-runtime-typeof -- Claude Code's own `.claude.json` is read here as JSON of an open shape: any other shape reads as no trust. */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { checkoutOf, gitOutput } from "./checkout.ts";
import type { Deadline } from "./core/util/exec.ts";
import { isRecord } from "./core/util/json.ts";
import type { Input } from "./hook.ts";
import { freshState, persist, stateKey, statesOf } from "./state.ts";

const WORKTREE_LINE = "worktree ";

/** Claude Code's user file: under `CLAUDE_CONFIG_DIR` when it is set, else in the home directory itself. */
function claudeUserFile(): string {
  const configDir = process.env["CLAUDE_CONFIG_DIR"];

  return path.join(
    configDir === undefined || configDir === "" ? (process.env["HOME"] ?? homedir()) : configDir,
    ".claude.json",
  );
}

/** The key Claude Code files a repository's trust under: its root, with `/` in a Windows path too. */
export function trustKey(root: string, sep: string): string {
  return root.replaceAll(sep, "/");
}

/** Whether the user accepted Claude Code's trust dialog for exactly this repository. */
function acceptedInClaudeCode(root: string): boolean {
  try {
    const user: unknown = JSON.parse(readFileSync(claudeUserFile(), "utf8"));
    const projects = isRecord(user) ? user["projects"] : undefined;
    const project = isRecord(projects) ? projects[trustKey(root, path.sep)] : undefined;

    return isRecord(project) && project["hasTrustDialogAccepted"] === true;
  } catch {
    return false;
  }
}

/** The checkouts git lists for the repository at `root`, its main one first; none when git fails there. */
function worktreesOf(root: string, deadline: Deadline): string[] {
  try {
    return gitOutput(root, ["worktree", "list", "--porcelain", "-z"], deadline)
      .split("\0")
      .filter((line) => line.startsWith(WORKTREE_LINE))
      .flatMap((line) => {
        const listed = line.slice(WORKTREE_LINE.length);

        // git still lists a worktree whose directory was deleted.
        return existsSync(listed) ? [realpathSync.native(listed)] : [];
      });
  } catch {
    return [];
  }
}

/**
 * Whether the kit may run the commands the checkout's config names. A config comes with the repository, so its commands
 * run under the rule Claude Code holds a repository's own hooks to: the user trusted it. The repository the session
 * started in is, every worktree of it included; another one is once the user accepted the trust dialog there. The
 * trusted repository lists its own worktrees.
 */
export function isTrusted(checkout: string, deadline: Deadline): boolean {
  const started = process.env["CLAUDE_PROJECT_DIR"];
  const top = started === undefined || started === "" ? null : checkoutOf(started);
  const project = top === null ? null : realpathSync.native(top);

  if (project === checkout || acceptedInClaudeCode(checkout)) {
    return true;
  }

  if (project !== null && worktreesOf(project, deadline).includes(checkout)) {
    return true;
  }

  const [main] = worktreesOf(checkout, deadline);

  return (
    main !== undefined &&
    acceptedInClaudeCode(main) &&
    worktreesOf(main, deadline).includes(checkout)
  );
}

/** Tells the user once per agent that the checkout's config is left unrun, and how to have it run; null after that. */
export function untrustedNote(input: Input, checkout: string, now: number): string | null {
  const key = stateKey(input.sessionId, input.agentId);

  if (statesOf(key).some((state) => state.checkout === checkout)) {
    return null;
  }

  persist(freshState(key, checkout, now), now);

  return `agent-hooks: ${checkout} is not the repository this session started in, and Claude Code has no record that you trust it: the commands of its .claude/agent-hooks.jsonc are not run. To run them, start Claude Code in that repository, or set projects[${JSON.stringify(trustKey(checkout, path.sep))}].hasTrustDialogAccepted to true in ${claudeUserFile()}.`;
}
