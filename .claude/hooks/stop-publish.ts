#!/usr/bin/env bun

/**
 * Stop hook of a cloud session: sends the session back to `verify` while its
 * tree changed since verify ran, then publishes its branch as a pull request
 * against `dev` once a fork of the session says the work is finished.
 *
 * One hook for both steps: Claude Code runs matching Stop hooks in parallel,
 * and two of them could send the session two messages at once.
 *
 * 1. `require-verify.sh stop`, fed the same payload: its block is this hook's.
 * 2. The state decides, never a memory of an earlier ask: a branch other than
 *    `dev` or `main`, a clean tree, commits `origin/dev` lacks, no pull
 *    request ever opened from the branch, be it open, merged or closed, and no
 *    subagent, workflow or teammate still running. Each new branch with
 *    commits and no pull request is published, so a session that makes several
 *    pull requests works.
 * 3. A fork of the session (`claude -p --resume <id> --fork-session`), with no
 *    tool and a structured answer alone, says whether the work is finished and
 *    gives the title and the body; `check-pr.ts` of the `pr` skill checks the
 *    body, and a refused body goes back to a new fork once with its findings.
 * 4. The hook pushes the branch and opens the pull request through REST: GraphQL
 *    is closed in a cloud session, so `gh pr create` fails there. The factory's
 *    App arms its auto-merge.
 * 5. The session is told the number of its pull request, to keep auto-fix on for
 *    it: the publishing itself never reaches its conversation.
 *
 * The fork inherits the repository's hooks: it runs with `FACTORY_STOP_FORK=1`,
 * and this hook does nothing there. A failure to publish blocks nothing: the
 * next Stop finds the same state and tries again.
 */

import { join } from "node:path";

import { isRecord, stringField } from "../../agent-hooks/core/util/json.ts";
import { gitRead } from "../../tools/platform/git.ts";
import { type RunResult, run } from "../../tools/platform/process.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import { checkoutRoot, gitDiscoveryEnv } from "./checkout.ts";
import { HOOK_EXIT, inCloudSession } from "./hook-io.ts";
import { type StopInput, commitsAhead, isDirty, parseStopInput } from "./stop-gates.ts";

/** Set in the fork's environment, so its own Stop does nothing. */
export const FORK_FLAG = "FACTORY_STOP_FORK";

const BASE = "dev";

const PROTECTED_BRANCHES: ReadonlySet<string> = new Set([BASE, "main", "HEAD"]);

const VERIFY_HOOK = join(".claude", "hooks", "require-verify.sh");

const PR_SKILL = join("github-flow", "skills", "pr", "SKILL.md");

const CHECK_PR = join("github-flow", "skills", "pr", "scripts", "check-pr.ts");

/** How many forks one Stop asks at most: the first, and one more with the findings of `check-pr.ts`. */
const ASKS = 2;

const FORK_TIMEOUT_MS = 300_000;

export interface Answer {
  readonly finished: boolean;
  readonly title: string;
  readonly body: string;
}

const ANSWER_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    finished: { type: "boolean" },
    title: { type: "string" },
    body: { type: "string" },
  },
  required: ["finished", "title", "body"],
  additionalProperties: false,
});

/** The fork's structured answer in the JSON `claude -p --output-format json` prints, or null. */
export function answerOf(stdout: string): Answer | null {
  try {
    const result: unknown = JSON.parse(stdout);

    if (!isRecord(result) || !isRecord(result["structured_output"])) return null;

    const answer = result["structured_output"];
    const title = stringField(answer, "title");
    const body = stringField(answer, "body");

    const finished = answer["finished"];

    if ((finished !== true && finished !== false) || title === undefined || body === undefined) {
      return null;
    }

    return { finished, title: title.trim(), body };
  } catch {
    return null;
  }
}

/** `owner/name` of a GitHub remote URL, an HTTPS, SSH or proxied one, or null. */
export function repoOf(url: string): string | null {
  const match = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/u.exec(url.trim());

  return match === null ? null : `${match[1]}/${match[2]}`;
}

/** The part of the `pr` skill that says how the body reads, without the session line the hook writes. */
export function bodyGuideOf(skill: string): string {
  const start = skill.indexOf("## Body");
  const sessionLine = skill.indexOf("**Session line.**", start);
  const style = skill.indexOf("## Style", start);

  if (start === -1 || sessionLine === -1 || style === -1) {
    return "The body follows the `pr` skill of the github-flow plugin.";
  }

  return `${skill.slice(start, sessionLine).trim()}\n\n${skill.slice(style).trim()}`;
}

export function question(guide: string, refused?: { body: string; findings: string }): string {
  const lines = [
    "The end-of-turn hook of this repository asks this; it is no task. Answer from what this session did, with no tool.",
    "",
    `Is the change committed on this branch finished: made, verified with the verify skill and committed, with nothing left to do on it? A change on a branch of its own is finished even when the issue it serves is blocked. If not, answer finished false and leave title and body empty. If so, give the title and the body of its pull request against \`${BASE}\`.`,
    "",
    "The title becomes the one commit of the change: `type(scope): what the code does`, with `!` after the scope for a breaking change.",
    "",
    "The body is Markdown, in this shape; the hook adds the session line under the footer itself:",
    "",
    guide,
  ];

  if (refused !== undefined) {
    lines.push(
      "",
      "`check-pr.ts` refused this body; answer again with a body it passes:",
      "",
      refused.body,
      "",
      "Its findings:",
      "",
      refused.findings,
    );
  }

  return lines.join("\n");
}

function outputOf(result: RunResult): string {
  if (result.kind === "missing") return `${result.program} is not on the PATH`;

  const output = `${result.stdout}${result.stderr}`.trim();

  return result.kind === "timedOut" ? `timed out after ${result.timeoutMs} ms: ${output}` : output;
}

/** The process's exit code, or null when it timed out or never started. */
function exitCodeOf(result: RunResult): number | null {
  return result.kind === "exited" ? result.code : null;
}

function stdoutOf(result: RunResult): string {
  return result.kind === "missing" ? "" : result.stdout;
}

async function ask(sessionId: string, checkout: string, prompt: string): Promise<Answer> {
  const fork = await run(
    [
      "claude",
      "-p",
      "--resume",
      sessionId,
      "--fork-session",
      "--max-turns",
      "1",
      "--tools",
      "",
      "--output-format",
      "json",
      "--json-schema",
      ANSWER_SCHEMA,
      prompt,
    ],
    { cwd: checkout, env: { [FORK_FLAG]: "1" }, timeoutMs: FORK_TIMEOUT_MS },
  );

  const answer = exitCodeOf(fork) === 0 ? answerOf(stdoutOf(fork)) : null;

  if (answer === null) throw new Error(`the fork gave no answer: ${outputOf(fork)}`);

  return answer;
}

/** The findings of `check-pr.ts` on the body, or null when it passes. */
async function findingsOf(checkout: string, body: string): Promise<string | null> {
  const check = await run(["bun", CHECK_PR, "-"], { cwd: checkout, stdin: body });

  const code = exitCodeOf(check);

  if (code === 0) return null;

  if (code === 1) return stdoutOf(check).trim();

  throw new Error(`check-pr.ts could not check the body: ${outputOf(check)}`);
}

/** A title and a body the fork gave and `check-pr.ts` passes, or null when the fork says the work is not finished. */
async function pullRequestOf(sessionId: string, checkout: string): Promise<Answer | null> {
  const guide = bodyGuideOf(await Bun.file(join(checkout, PR_SKILL)).text());
  let refused: { body: string; findings: string } | undefined;

  for (let asked = 0; asked < ASKS; asked += 1) {
    const answer = await ask(sessionId, checkout, question(guide, refused));

    if (!answer.finished) return null;

    if (answer.title === "") throw new Error("the fork answered finished with no title");

    const findings = await findingsOf(checkout, answer.body);

    if (findings === null) return answer;

    refused = { body: answer.body, findings };
  }

  throw new Error(`check-pr.ts refused the fork's body ${ASKS} times:\n${refused?.findings ?? ""}`);
}

/** `gh` with its stdin, empty for a call that reads none. */
async function gh(args: string[], checkout: string, stdin = ""): Promise<string> {
  const call = await run(["gh", ...args], { cwd: checkout, stdin });

  if (exitCodeOf(call) !== 0)
    throw new Error(`gh ${args.slice(0, 4).join(" ")}: ${outputOf(call)}`);

  return stdoutOf(call);
}

async function hasPullRequest(repo: string, branch: string, checkout: string): Promise<boolean> {
  const owner = repo.split("/")[0] ?? "";
  const query = `repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`;
  const pulls: unknown = JSON.parse(await gh(["api", query], checkout));

  return Array.isArray(pulls) && pulls.length > 0;
}

/** The branch to publish, or null when the state asks for no pull request. */
async function publishableBranch(checkout: string): Promise<string | null> {
  const env = await gitDiscoveryEnv();
  const branch = await gitRead(["-C", checkout, "rev-parse", "--abbrev-ref", "HEAD"], { env });

  if (PROTECTED_BRANCHES.has(branch)) return null;

  if (await isDirty(checkout)) return null;

  return (await commitsAhead(checkout)) > 0 ? branch : null;
}

/** Publishes the session's branch, and answers the message for the session, or null when nothing was published. */
async function publish(input: StopInput, checkout: string): Promise<string | null> {
  if (input.sessionId === undefined || input.editing) return null;

  const branch = await publishableBranch(checkout);

  if (branch === null) return null;

  const env = await gitDiscoveryEnv();
  const repo = repoOf(await gitRead(["-C", checkout, "remote", "get-url", "origin"], { env }));

  if (repo === null) throw new Error("origin names no GitHub repository");

  if (await hasPullRequest(repo, branch, checkout)) return null;

  const pullRequest = await pullRequestOf(input.sessionId, checkout);

  if (pullRequest === null) return null;

  await gitRead(["-C", checkout, "push", "--quiet", "-u", "origin", branch], { env });

  const body = `${pullRequest.body.trimEnd()}\n\n<!-- opened_by: ${input.sessionId} -->\n`;
  const payload = JSON.stringify({ title: pullRequest.title, head: branch, base: BASE, body });

  const opened: unknown = JSON.parse(
    await gh(["api", "-X", "POST", `repos/${repo}/pulls`, "--input", "-"], checkout, payload),
  );

  const number = isRecord(opened) ? opened["number"] : undefined;

  return `Pull request #${String(number)} of ${repo} is open from ${branch}: keep auto-fix on for it until it merges.`;
}

/** Runs `require-verify.sh stop` on the payload: its message when it sends the session back, else null. */
async function verifyBlock(raw: string, projectDir: string): Promise<string | null> {
  const verify = await run(["bash", join(projectDir, VERIFY_HOOK), "stop"], { stdin: raw });

  return verify.kind === "exited" && verify.code === HOOK_EXIT.BLOCK ? verify.stderr.trim() : null;
}

if (import.meta.main) {
  if (!inCloudSession(process.env) || process.env[FORK_FLAG] === "1") process.exit(HOOK_EXIT.ALLOW);

  const raw = await Bun.stdin.text();
  const projectDir = process.env["CLAUDE_PROJECT_DIR"] ?? process.cwd();

  try {
    const sentBack = await verifyBlock(raw, projectDir);

    if (sentBack !== null) {
      console.error(sentBack);
      process.exit(HOOK_EXIT.BLOCK);
    }

    const input = parseStopInput(raw);

    if (input === null) process.exit(HOOK_EXIT.ALLOW);

    const opened = await publish(input, await checkoutRoot(input.cwd, projectDir));

    if (opened !== null) {
      console.error(opened);
      process.exit(HOOK_EXIT.BLOCK);
    }
  } catch (error) {
    // Claude Code shows the first stderr line of a failed hook, and an
    // uncaught throw makes that line a Bun source frame.
    console.error(`stop-publish: ${messageOf(error)}`);
    process.exit(HOOK_EXIT.ERROR);
  }
}
