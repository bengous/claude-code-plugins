#!/usr/bin/env bun

/**
 * Count what the trial of another tier (`scripts/ci/tier-trial.ts`) judged, and say whether it may be turned on.
 *
 *   bun ./scripts/reports/tier-trial.ts
 *
 * It reads `origin/dev` as it is, `git fetch origin` first, and the verdicts on its commits since the trial began. A
 * freed pull request is one the gate held for the owner and the trial would have merged. For each it names the later
 * fixes that rewrote its lines, for a reader to say what the defect cost: whether it was serious, whether it showed,
 * whether a revert undid it. One that was reverted stops the trial, and the gate's rule stands. Verdicts given under
 * other rules than today's (`RULES`) are left out: a new prompt starts a new count.
 *
 * `ready` means enough was judged and freed with no revert. Turning the trial on is the owner's, in a pull request of
 * its own, which keeps the same stop.
 */

import { revertsOf, type Tier } from "../../.github/factory/tier.ts";
import { gitReadSync } from "../../tools/platform/git.ts";
import { messageOf } from "../../tools/platform/pure.ts";
import type { Gh } from "../ci/owner-mention.ts";
import { CHECK, RULES } from "../ci/tier-trial.ts";
import { ghCli } from "../releasing/ci-wait.ts";

/** How many pull requests the trial judges, and frees, before it may be turned on. */
const ENOUGH = { judged: 20, freed: 10 } as const;

const DEV = "origin/dev";

const TRIAL = "scripts/ci/tier-trial.ts";

const CONCURRENCY = 8;

const EXTERNAL_ID = /^(\d+) (low|human|none) (low|human) ([0-9a-f]+)$/u;

const FIX = /^(?:fix|revert)\b/iu;

const REVERT = /^revert\b/iu;

const HUNK = /^@@ -(\d+)(?:,(\d+))? /u;

/** Files whose lines a fix rewrites without correcting what put them there. */
const ASIDE = /\.test\.tsx?$|\.lock$|(?:^|\/)CHANGELOG\.md$|^archive\//u;

interface Commit {
  readonly sha: string;
  readonly subject: string;
  readonly body: string;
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

  return gitReadSync(["log", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", `${began}..${DEV}`], {
    cwd,
  })
    .split("\u001E")
    .flatMap((entry) => {
      const [sha = "", subject = "", body = ""] = entry.trim().split("\u001F");

      return sha === "" ? [] : [{ sha, subject, body }];
    });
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

/** The commits that wrote the lines `sha` rewrites or removes, the files of `ASIDE` left out. */
function rewrittenBy(cwd: string, sha: string): ReadonlySet<string> {
  const ranges = new Map<string, string[]>();
  let file = "";

  const diff = gitReadSync(
    ["-c", "core.quotePath=false", "diff", "-U0", "-M", "--diff-filter=MRD", `${sha}^`, sha],
    { cwd },
  );

  for (const line of diff.split("\n")) {
    if (line.startsWith("--- a/")) file = line.slice("--- a/".length);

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

/** Each freed pull request, with the later commits that touched what it brought. */
function freedOf(
  cwd: string,
  repo: string,
  commits: readonly Commit[],
  judged: readonly Judged[],
): readonly Freed[] {
  const freed = judged.filter(({ gate, trial }) => gate === "human" && trial === "low");

  if (freed.length === 0) return [];

  const later = commits.flatMap((commit, at) =>
    FIX.test(commit.subject)
      ? [
          {
            at,
            subject: commit.subject,
            undone: revertsOf(commit.subject, commit.body, repo),
            rewritten: rewrittenBy(cwd, commit.sha),
          },
        ]
      : [],
  );

  return freed.map((item) => {
    const from = commits.findIndex(({ sha }) => sha === item.sha);
    const reverts: string[] = [];
    const fixes: string[] = [];

    for (const { at, subject, undone, rewritten } of later) {
      const undoes =
        undone.prs.includes(item.pr) || undone.commits.some((sha) => item.sha.startsWith(sha));

      if (at <= from) continue;

      if (REVERT.test(subject) && undoes) reverts.push(subject);
      else if (rewritten.has(item.sha)) fixes.push(subject);
    }

    return { judged: item, fixes, reverts };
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
    `Merged without the owner: ${count(alone)} under the gate, ${count(alone + freed.length)} with the trial.`,
    `${commits - judged.length} commit(s) since it began hold no verdict under today's rules.`,
    ...freed.flatMap(({ judged: item, fixes, reverts }) => [
      "",
      `Freed: ${item.subject}`,
      ...reverts.map((subject) => `  - reverted by ${subject}`),
      ...fixes.map((subject) => `  - its lines rewritten by ${subject}`),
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
      text: render(commits.length, judged, freedOf(cwd, repo, commits, judged)),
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
