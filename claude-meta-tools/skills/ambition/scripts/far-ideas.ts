#!/usr/bin/env bun

// far-ideas — Ideas for the /ambition skill, from a Claude that has not seen the conversation.
//
//   bun far-ideas.ts [--taken <file>] < brief
//
// Each round starts a new `claude -p` that gets the brief alone, and forbids it every idea the
// rounds before it gave: asked again as is, a model gives the same ideas again. A subagent would
// not do, since Claude Code copies the user's last messages into it. The ideas go to stdout, and
// to a file whose path the first line gives: `--taken` with that path goes on from there.

import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { type Argv, run } from "../../../lib/platform/process.ts";
import { messageOf } from "../../../lib/platform/pure.ts";

const ROUNDS = 3;

const ROUND_TIMEOUT_MS = 5 * 60 * 1000;

/** `--safe-mode` and the replaced system prompt keep out CLAUDE.md, memory, plugins and git status. */
const CLEAN_CLAUDE: Argv = [
  "claude",
  "-p",
  "--safe-mode",
  "--tools",
  "",
  "--no-session-persistence",
  "--model",
  "opus",
  "--system-prompt",
  "Answer in the language of the want.",
];

export type Ask = (prompt: string) => Promise<string>;

export function promptFor(brief: string, taken: string): string {
  return `The want below reached you already cut down. Before typing it, its author dropped what seemed too long, too tedious, too expensive, beyond their skills, or not how such things are done, and did not notice doing it. What is left takes limits for granted: the form it names, who does the work, how many, how often, for whom, what has to exist first.

First write, in a few words each, the answers most people would give to this want. They are taken: nothing below may resemble them.

Then find the three limits whose removal changes the want the most, and give for each, in four short sentences: the limit, as the author would say it if they noticed it; what the want becomes once it is gone, as a concrete thing one could look at; the fact about the world, or about what a machine can now do, that makes this possible; what would prove it wrong soonest.

<want>
${brief}
</want>

<taken>
${taken === "" ? "Nothing yet." : taken}
</taken>`;
}

/** The new ideas, round by round; `keep` gets each round as it lands, so a later failure loses none. */
export async function farIdeas(
  brief: string,
  taken: string,
  ask: Ask,
  keep: (round: string) => void,
): Promise<readonly string[]> {
  const rounds: string[] = [];

  for (let round = 0; round < ROUNDS; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each round is forbidden what the one before it gave
    const ideas = await ask(promptFor(brief, [taken, ...rounds].filter(Boolean).join("\n\n")));
    rounds.push(ideas);
    keep(ideas);
  }

  return rounds;
}

async function askCleanClaude(prompt: string): Promise<string> {
  const result = await run(CLEAN_CLAUDE, {
    cwd: tmpdir(),
    stdin: prompt,
    timeoutMs: ROUND_TIMEOUT_MS,
  });

  if (result.kind === "missing") throw new Error("claude is not on the PATH");

  if (result.kind === "timedOut") {
    throw new Error(`claude gave no answer in ${ROUND_TIMEOUT_MS / 1000} s`);
  }

  const ideas = result.stdout.trim();

  if (result.code !== 0 || ideas === "") {
    throw new Error(
      `claude exited ${result.code}: ${result.stderr.trim() || ideas || "no answer"}`,
    );
  }

  return ideas;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { taken: { type: "string" } } });
  const brief = (await Bun.stdin.text()).trim();

  if (brief === "") throw new Error("no brief on stdin");
  const file = values.taken ?? join(mkdtempSync(join(tmpdir(), "ambition-")), "taken.md");
  const taken = values.taken === undefined ? "" : readFileSync(values.taken, "utf8").trim();

  console.log(`Ideas kept in: ${file}\n`);

  await farIdeas(brief, taken, askCleanClaude, (ideas) => {
    appendFileSync(file, `${ideas}\n\n`);
    console.log(`${ideas}\n\n---\n`);
  });
}

if (import.meta.main) {
  try {
    await main();
  } catch (cause) {
    console.error(`far-ideas: ${messageOf(cause)}`);
    process.exitCode = 1;
  }
}
