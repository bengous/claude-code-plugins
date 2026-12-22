#!/usr/bin/env bun

/**
 * List the merged pull requests with a part no one has seen run: a `Not played: <what>` line of the body that no
 * comment `Played: <link>` answers (`unplayedOf` in `scripts/ci/owner-brief.ts`).
 *
 *   bun ./scripts/reports/unplayed.ts [--days <n>]
 *
 * It reads the pull requests merged into `dev` in the last `--days` days (default 14), the releases aside, whose pages
 * quote the lines of the others. On trial until 5 January 2027: with no defect found through it by then, it goes, and
 * so does the paragraph of `CLAUDE.md`, *Waiting*, that names it.
 */

import { parseArgs } from "node:util";

import { messageOf } from "../../tools/platform/pure.ts";
import { closedSince, unplayedIn } from "../ci/owner-brief.ts";
import type { Gh } from "../ci/owner-mention.ts";
import { ghCli } from "../releasing/ci-wait.ts";
import { VERSION_BUMP } from "./sample-review.ts";

const USAGE = "Usage: bun ./scripts/reports/unplayed.ts [--days <n>]";

const DEFAULT_DAYS = "14";

const DAY_MS = 86_400_000;

const REPO = "{owner}/{repo}";

/** A merged pull request, with what no one has seen run of it. */
interface Unplayed {
  readonly title: string;
  readonly url: string;
  readonly parts: readonly string[];
}

/** The pull requests merged into `dev` after `since` that hold an unplayed part, in the order they merged. */
async function unplayedSince(gh: Gh, since: Date): Promise<readonly Unplayed[]> {
  const merged = (await closedSince(gh, REPO, "dev", since))
    .flatMap((pull) => (pull.merged_at === null ? [] : [{ pull, at: new Date(pull.merged_at) }]))
    .filter(({ pull, at }) => at > since && !VERSION_BUMP.test(pull.title))
    .toSorted((a, b) => a.at.getTime() - b.at.getTime());

  const read = await Promise.all(
    merged.map(async ({ pull }) => ({
      title: pull.title,
      url: pull.html_url,
      parts: await unplayedIn(gh, REPO, pull),
    })),
  );

  return read.filter(({ parts }) => parts.length > 0);
}

function render(listed: readonly Unplayed[], days: number): string {
  return [
    `${listed.length} pull request(s) merged in the last ${days} days hold a part no one has seen run.`,
    ...listed.flatMap(({ title, url, parts }) => [
      "",
      `${url} ${title}`,
      ...parts.map((part) => `  - ${part}`),
    ]),
  ].join("\n");
}

type Cli =
  | { readonly kind: "run"; readonly days: number }
  | { readonly kind: "usage"; readonly why: string };

function parseCli(argv: readonly string[]): Cli {
  try {
    const { days } = parseArgs({
      args: [...argv],
      options: { days: { type: "string", default: DEFAULT_DAYS } },
    }).values;

    return /^[1-9]\d*$/u.test(days)
      ? { kind: "run", days: Number(days) }
      : { kind: "usage", why: `--days ${days} is not a positive integer` };
  } catch (error) {
    return { kind: "usage", why: messageOf(error) };
  }
}

/** The report the arguments ask for at `now`, or why there is none, with the exit code. */
export async function report(
  argv: readonly string[],
  gh: Gh,
  now: Date,
): Promise<{ readonly code: number; readonly text: string }> {
  const cli = parseCli(argv);

  if (cli.kind === "usage") return { code: 2, text: `${cli.why}\n${USAGE}` };

  try {
    const listed = await unplayedSince(gh, new Date(now.getTime() - cli.days * DAY_MS));

    return { code: 0, text: render(listed, cli.days) };
  } catch (error) {
    return { code: 1, text: `unplayed: ${messageOf(error)}` };
  }
}

if (import.meta.main) {
  const { code, text } = await report(process.argv.slice(2), ghCli, new Date());

  if (code === 0) console.log(text);
  else console.error(text);

  process.exitCode = code;
}
