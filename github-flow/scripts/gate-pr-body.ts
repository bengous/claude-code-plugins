#!/usr/bin/env bun

/**
 * PreToolUse on the GitHub MCP tools that write a pull request: denies a body
 * the pr skill's check refuses, with the check's findings. A session that opens
 * its pull request through these tools skips the script the skill runs before
 * `gh pr create`, so the hook runs the same check on what the tool would write.
 * A call with no body, or a payload that does not read, goes through.
 */

import { type Caps, checkBody, formatFindings, readCaps } from "../skills/pr/scripts/check-pr.ts";
import { parsePayload } from "./plan-comment.ts";

/** Why the call is denied, or null when the body passes or there is none. */
export function verdict(body: string | undefined, cwd: string): string | null {
  if (body === undefined || body.trim().length === 0) return null;

  let caps: Caps;

  try {
    caps = readCaps(cwd);
  } catch (error) {
    return `The pr skill's check could not judge the body: ${error instanceof Error ? error.message : String(error)}`;
  }

  const findings = checkBody(body, caps);

  return findings.length === 0
    ? null
    : [
        "The pull request body breaks the shape of the pr skill:",
        formatFindings(findings, "body"),
        "Rewrite it with the pr skill, then call again.",
      ].join("\n");
}

if (import.meta.main) {
  const payload = parsePayload(await Bun.stdin.text());
  const reason = verdict(payload?.tool_input?.body, payload?.cwd ?? process.cwd());

  if (reason !== null) {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
  }

  process.exit(0);
}
