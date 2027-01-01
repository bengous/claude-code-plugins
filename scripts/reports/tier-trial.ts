#!/usr/bin/env bun

/**
 * Count what the trial of another tier (`scripts/ci/tier-trial.ts`) judged, and say whether it may be turned on.
 *
 *   bun ./scripts/reports/tier-trial.ts
 *
 * It reads `origin/dev` as it is, `git fetch origin` first, and the verdicts on its commits since the trial began. A
 * freed pull request is one the gate held for the owner and the trial would have merged. For each it names the later
 * fixes that touched its lines, or the line beside them, for a reader to say what the defect cost: whether it was
 * serious, whether it showed, whether a revert undid it. One that was reverted stops the trial, and the gate's rule
 * stands. Verdicts given under other rules than today's (`RULES`) are left out: a new prompt starts a new count.
 *
 * `ready` means enough was judged and freed with no revert. Turning the trial on is the owner's, in a pull request of
 * its own, which keeps the same stop. The trial frees what the gate holds and holds nothing the gate lets through.
 */

import { type Reverts, revertsOf, type Tier } from "../../.github/factory/tier.ts";
import { gitReadSync } from "../../tools/platform/git.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import type { Gh } from "../ci/owner-mention.ts";
import { CHECK, pullOf, RULES } from "../ci/tier-trial.ts";
import { ghCli } from "../releasing/ci-wait.ts";

/** How many pull requests the trial judges, and frees, before it may be turned on. */
const ENOUGH = { judged: 20, freed: 10 } as const;

const DEV = "origin/dev";

const TRIAL = "scripts/ci/tier-trial.ts";

const CONCURRENCY = 8;

const EXTERNAL_ID = /^(\d+) (low|human|none) (low|human) ([0-9a-f]+)$/u;

const FIX = /^fix\b/iu;

/** The gate reads a revert by the same word in the title. */
const REVERT = /\brevert\b/iu;

const HUNK = /^@@ -(\d+)(?:,(\d+))? /u;

/** Files whose lines a fix touches without correcting what put them there. */
const ASIDE = /\.test\.tsx?$|\.lock$|(?:^|\/)CHANGELOG\.md$|^archive\//u;

interface Commit {
  readonly sha: string;
  readonly subject: string;
}

/** What the trial said of a commit's pull request. */
export interface Judged {
  readonly sha: string;
  readonly subject: string;
  readonly pr: number;
  readonly gate: Tier | null;
  readonly trial: Tier;
}

/** A freed pull request, with the subjects of the later commits that fixed or reverted it. */
export interface Freed {
  readonly judged: Judged;
  readonly fixes: readonly string[];
  readonly reverts: readonly string[];
}

export type Standing = "stopped" | "ready" | "running";

export function standingOf(judged: number, freed: readonly Freed[]): Standing {
  if (freed.some(({ reverts }) => reverts.length > 0)) return "stopped";

  return judged >= ENOUGH.judged && freed.length >= ENOUGH.freed ? "ready" : "running";
}

/** The commits of `dev` since the one that brought the trial, oldest first, that one left out. */
function commitsIn(cwd: string): readonly Commit[] {
  const began = gitReadSync(["log", "--diff-filter=A", "--format=%H", DEV, "--", TRIAL], { cwd })
    .trim()
    .split("\n")
    .at(-1);

  if (began === undefined || began === "") throw new Error(`${DEV} does not hold ${TRIAL}`);

  return gitReadSync(["log", "--reverse", "--format=%H %s", `${began}..${DEV}`], { cwd })
    .split("\n")
    .flatMap((line) =>
      line === ""
        ? []
        : [{ sha: line.slice(0, line.indexOf(" ")), subject: line.slice(line.indexOf(" ") + 1) }],
    );
}

/** A check run of `GET /repos/{repo}/commits/{sha}/check-runs`, the fields read here. */
interface ApiCheckRun {
  readonly external_id: string | null;
  readonly app: { readonly slug: string } | null;
}

/** The trial's verdict on a commit under today's rules, or null when it holds none. */
async function judgedOn(gh: Gh, { sha, subject }: Commit): Promise<Judged | null> {
  // SAFETY: GET /repos/{repo}/commits/{sha}/check-runs returns an object whose check_runs hold ApiCheckRun's fields.
  const { check_runs: runs } = JSON.parse(
    await gh(["api", `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=${CHECK}`]),
  ) as { readonly check_runs: readonly ApiCheckRun[] };

  for (const { external_id: id, app } of runs) {
    const [, pr, gate, trial, rules] = EXTERNAL_ID.exec(id ?? "") ?? [];

    if (app?.slug === "github-actions" && rules === RULES) {
      return {
        sha,
        subject,
        pr: Number(pr),
        gate: gate === "low" || gate === "human" ? gate : null,
        trial: trial === "low" ? "low" : "human",
      };
    }
  }

  return null;
}

/** The commits that wrote the lines `sha` touches and the one on each side, the files of `ASIDE` left out. */
function touchedBy(cwd: string, sha: string): ReadonlySet<string> {
  const ranges = new Map<string, string[]>();
  let file = "";

  const diff = gitReadSync(
    ["-c", "core.quotePath=false", "diff", "-U1", "-M", "--diff-filter=MRD", `${sha}^`, sha],
    { cwd },
  );

  for (const line of diff.split("\n")) {
    // git ends a name that holds a space with a tab.
    if (line.startsWith("--- a/")) file = line.slice("--- a/".length).replace(/\t$/u, "");

    const [, from, count = "1"] = HUNK.exec(line) ?? [];

    if (from !== undefined && count !== "0" && !ASIDE.test(file)) {
      ranges.set(file, [...(ranges.get(file) ?? []), "-L", `${from},+${count}`]);
    }
  }

  return new Set(
    [...ranges].flatMap(([path, lines]) =>
      gitReadSync(["blame", "--porcelain", ...lines, `${sha}^`, "--", path], { cwd })
        .split("\n")
        .flatMap((line) => /^[0-9a-f]{40}(?= )/u.exec(line) ?? []),
    ),
  );
}

/** What a commit whose title says it reverts undid: its pull request's body names it, the squash leaves that blank. */
async function undoneBy(gh: Gh, repo: string, { sha, subject }: Commit): Promise<Reverts> {
  if (!REVERT.test(subject)) return { prs: [], commits: [] };

  const pull = await pullOf(gh, repo, sha);

  return revertsOf(pull?.title ?? subject, pull?.body ?? "", repo);
}

/** Each freed pull request, with the later commits that touched what it brought. */
async function freedOf(
  gh: Gh,
  cwd: string,
  repo: string,
  commits: readonly Commit[],
  judged: readonly Judged[],
): Promise<readonly Freed[]> {
  const freed = judged.filter(({ gate, trial }) => gate === "human" && trial === "low");

  if (freed.length === 0) return [];

  const later = await Promise.all(
    commits.flatMap((commit, at) =>
      FIX.test(commit.subject) || REVERT.test(commit.subject)
        ? [
            undoneBy(gh, repo, commit).then((undone) => ({
              at,
              subject: commit.subject,
              undone,
              touched: touchedBy(cwd, commit.sha),
            })),
          ]
        : [],
    ),
  );

  return freed.map((judgement) => {
    const from = commits.findIndex(({ sha }) => sha === judgement.sha);
    const reverts: string[] = [];
    const fixes: string[] = [];

    for (const { at, subject, undone, touched } of later) {
      const undoes =
        undone.prs.includes(judgement.pr) ||
        undone.commits.some((sha) => judgement.sha.startsWith(sha));

      if (at > from && undoes) reverts.push(subject);
      else if (at > from && touched.has(judgement.sha)) fixes.push(subject);
    }

    return { judged: judgement, fixes, reverts };
  });
}

const SAID: Readonly<Record<Standing, string>> = {
  stopped: "stopped: a freed pull request was reverted, the gate's rule stands",
  ready: "ready: read the fixes below, then the owner decides whether to turn it on",
  running: `running: it takes ${ENOUGH.judged} judged and ${ENOUGH.freed} freed`,
};

function render(commits: number, judged: readonly Judged[], freed: readonly Freed[]): string {
  const alone = judged.filter(({ gate }) => gate === "low").length;

  const count = (n: number): string =>
    `${n} of ${judged.length}${judged.length === 0 ? "" : ` (${Math.round((100 * n) / judged.length)} %)`}`;

  return [
    `Trial ${SAID[standingOf(judged.length, freed)]}.`,
    `Merged without the owner: ${count(alone)} under the gate, ${count(alone + freed.length)} with the trial added to it.`,
    `${commits - judged.length} commit(s) since it began hold no verdict under today's rules.`,
    ...freed.flatMap(({ judged: item, fixes, reverts }) => [
      "",
      `Freed: ${item.subject}`,
      ...reverts.map((subject) => `  - reverted by ${subject}`),
      ...fixes.map((subject) => `  - touched by ${subject}`),
    ]),
  ].join("\n");
}

/** The report on the checkout at `cwd`, with the exit code. */
export async function report(
  gh: Gh,
  cwd: string,
): Promise<{ readonly code: number; readonly text: string }> {
  try {
    const commits = commitsIn(cwd);
    const repo = (await gh(["api", "repos/{owner}/{repo}", "--jq", ".full_name"])).trim();
    const judged: Judged[] = [];

    for (let at = 0; at < commits.length; at += CONCURRENCY) {
      // oxlint-disable-next-line no-await-in-loop -- eight reads at a time, under GitHub's secondary rate limit
      const read = await Promise.all(
        commits.slice(at, at + CONCURRENCY).map((commit) => judgedOn(gh, commit)),
      );

      judged.push(...read.filter((item) => item !== null));
    }

    return {
      code: 0,
      text: render(commits.length, judged, await freedOf(gh, cwd, repo, commits, judged)),
    };
  } catch (error) {
    return { code: 1, text: `tier-trial: ${messageOf(error)}` };
  }
}

if (import.meta.main) {
  const { code, text } = await report(ghCli, process.cwd());

  if (code === 0) console.log(text);
  else console.error(text);

  process.exitCode = code;
}
