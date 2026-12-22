#!/usr/bin/env bun

/**
 * Whether the day's release is due, which `daily-release.yml` asks each time GitHub serves its schedule, a few times a
 * day at hours it chooses:
 *
 *   bun ./scripts/releasing/daily-release.ts              # prints why, and writes `due` to GITHUB_OUTPUT
 *   bun ./scripts/releasing/daily-release.ts --dry-run    # the same, with every pull request left as it is
 *   bun ./scripts/releasing/daily-release.ts --hours <h,h> --tz <zone>    # the schedule's: due before the owner's brief alone
 *
 * Due once a day, in the zone of `TZ`, when a plugin changed since `main` and the push run of CI on dev's head is
 * green. Not while a release run by hand has its pull request open, nor again on the day a release's own pull request
 * was left open, by a red check or a timeout: closing it has the next run try again the same day. One left open on an
 * earlier day is closed with its branch: its plan went with the run that made it, and this one plans again.
 *
 * A release no one started by hand is due from `LEAD_MS` to `MIN_LEAD_MS` before the owner's brief alone: nothing tells
 * him of its pull request but that brief, which lists it once green, and the run that merges it waits a few hours for
 * his approval, then ends.
 */

import { appendFileSync } from "node:fs";

import { gitReadSync } from "../../tools/platform/git.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import { RELEASE_BRANCH } from "../ci/arm-auto-merge.ts";
import { type BriefHours, parseHours, untilNextHour } from "../ci/owner-brief.ts";
import { FACTORY_APP } from "../ci/release-tier.ts";
import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import { catalogAt, type CommitId, commitAt, unbumped, versionAt } from "./check-plugin-bumps.ts";
import { type Clock, type Gh, ghCli, SYSTEM_CLOCK, type WaitLimits, waitFor } from "./ci-wait.ts";
import { localDate } from "./release-plan.ts";

const CI_LIMITS: WaitLimits = { timeoutMs: 30 * 60_000, pollMs: 15_000 };

/**
 * How long before the owner's brief a scheduled release may open: the four and a half hours `release.ts --app` waits for
 * him then leave him an hour and a half after it to answer.
 */
export const LEAD_MS = 3 * 60 * 60_000;

/**
 * How long before the brief it may open at the latest, since the brief lists a green pull request alone: `CI_LIMITS`,
 * then half an hour to plan the bumps and run the pull request's checks.
 */
export const MIN_LEAD_MS = CI_LIMITS.timeoutMs + 30 * 60_000;

/** What `daily-release.yml` asks: nothing closed on a dry run, the owner's brief hours for a scheduled run. */
export interface Args {
  readonly dry: boolean;
  readonly brief: BriefHours | null;
}

export function parseArgs(args: readonly string[]): Args | null {
  if (args.length === 0) return { dry: false, brief: null };

  if (args.length === 1 && args[0] === "--dry-run") return { dry: true, brief: null };

  const [f1, hours, f2, tz, ...extra] = args;

  if (f1 !== "--hours" || f2 !== "--tz" || extra.length > 0) return null;

  const brief = parseHours(hours, tz);

  return brief === null ? null : { dry: false, brief };
}

/** Why a scheduled release waits at `now`, null when his next brief would list it while its run still waits for him. */
export function missesBrief(now: Date, brief: BriefHours): string | null {
  const wait = untilNextHour(now, brief);

  return wait >= MIN_LEAD_MS && wait <= LEAD_MS
    ? null
    : `the owner's next brief, which lists the release, comes in ${Math.round(wait / 60_000)} min, not in ${MIN_LEAD_MS / 60_000} to ${LEAD_MS / 60_000}`;
}

export interface Due {
  readonly due: boolean;
  readonly why: string;
  /** The release pull requests of the App to close before a release that is due. */
  readonly stale: readonly string[];
}

/** The plugins whose code, version or place in the catalog differs between `shipped` and `head`. */
export function changedPlugins(
  repo: PluginDir,
  shipped: CommitId,
  head: CommitId,
): readonly string[] {
  const [before, after] = [shipped, head].map(
    (commit) =>
      new Map<string, string>(
        catalogAt(repo, commit).map(({ name, source }) => [
          name,
          `${source} ${versionAt(repo, commit, source)}`,
        ]),
      ),
  );

  const moved = [...new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])].filter(
    (name) => before?.get(name) !== after?.get(name),
  );

  return [
    ...new Set([...unbumped(repo, shipped, head).map(({ name }) => String(name)), ...moved]),
  ].toSorted();
}

interface OpenRelease {
  readonly number: string;
  readonly author: string;
  readonly url: string;
  /** The day it was opened. */
  readonly day: string;
}

async function openReleases(gh: Gh): Promise<readonly OpenRelease[]> {
  const listed = await gh([
    "api",
    "--paginate",
    "repos/{owner}/{repo}/pulls?state=open&base=dev&per_page=100",
    "--jq",
    `.[] | select(.head.ref | startswith("${RELEASE_BRANCH}")) | [.number, .user.login, .html_url, .created_at] | @tsv`,
  ]);

  return listed
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [number = "", author = "", url = "", created = ""] = line.split("\t");

      return { number, author, url, day: localDate(new Date(created)) };
    });
}

function notDue(why: string): Due {
  return { due: false, why, stale: [] };
}

/** Closes each pull request of `stale`, with its branch. */
export async function closeStale(gh: Gh, stale: readonly string[]): Promise<void> {
  for (const number of stale) {
    await gh([
      "pr",
      "close",
      number,
      "--delete-branch",
      "--comment",
      "The run that opened this release ended before its merge. The daily release plans again from dev's head.",
    ]);
  }
}

/** Reads `main` and dev as last fetched, and writes nothing. */
export async function isDue(
  repo: PluginDir,
  gh: Gh,
  now: Date,
  limits: WaitLimits = CI_LIMITS,
  clock: Clock = SYSTEM_CLOCK,
): Promise<Due> {
  const [shipped, head] = [commitAt(repo, "origin/main"), commitAt(repo, "origin/dev")];
  const changed = changedPlugins(repo, shipped, head);

  if (changed.length === 0) return notDue("no plugin changed since main");

  const released = gitReadSync(["-C", repo, "log", "-1", "--format=%cI", shipped]).trim();

  if (localDate(new Date(released)) === localDate(now)) {
    return notDue(`main moved today already, to a commit of ${released}`);
  }

  const open = await openReleases(gh);
  const byHand = open.find(({ author }) => author !== FACTORY_APP);

  if (byHand !== undefined) {
    return notDue(`a release run by hand is under way: ${byHand.url}`);
  }

  const tried = open.find(({ day }) => day === localDate(now));

  if (tried !== undefined) {
    return notDue(`today's release stopped before its merge: ${tried.url}`);
  }

  const ci = await waitFor(gh, { sha: head, event: "push" }, limits, clock);

  if (ci.kind !== "green") {
    return notDue(`the push run of CI on dev's head ${head.slice(0, 7)} is ${ci.kind}`);
  }

  return {
    due: true,
    why: `changed since main: ${changed.join(", ")}`,
    stale: open.map(({ number }) => number),
  };
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));

    if (args === null) {
      throw new Error(
        "usage: bun ./scripts/releasing/daily-release.ts [--dry-run | --hours <h,h> --tz <zone>]",
      );
    }

    const { dry, brief } = args;
    const now = new Date();
    const missed = brief === null ? null : missesBrief(now, brief);

    const repo = pluginDirAt(process.cwd());

    if (repo === null) throw new Error(`not a directory: ${process.cwd()}`);

    const { due, why, stale } = missed === null ? await isDue(repo, ghCli, now) : notDue(missed);

    console.log(`daily-release: ${due ? "due" : "not due"}: ${why}`);

    if (!dry) await closeStale(ghCli, stale);

    const output = process.env["GITHUB_OUTPUT"];

    if (output !== undefined) appendFileSync(output, `due=${due}\n`);
  } catch (error) {
    console.log(`::error::daily-release: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
