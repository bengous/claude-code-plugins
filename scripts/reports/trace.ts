#!/usr/bin/env bun

/**
 * The chronology of an issue through the factory, read back from the owner's Axiom dataset `claude-logs`:
 *
 *   bun ./scripts/reports/trace.ts <issue>... [--days <n>]
 *
 * The skeleton comes from the workflows alone (`scripts/ci/trace-event.ts`): the routine fired on the issue and the
 * session it answered, each run of the owner gate on a pull request that closes it, the merge. The review rounds of
 * those pull requests come from `review.yml`, which marks them with the pull request. What the Worker's session sent
 * of itself is detail, joined by the `ccr.session.id` Claude Code puts on each of its events: how many, from when to
 * when, and whether its prompt names the issue, which it shows only where the environment exports prompts.
 *
 * Two queries per issue, no id copied by hand. Each issue is complete when it was dispatched, its session spoke, and one of its pull requests was gated, reviewed and merged, in that order; anything missing is listed
 * as a gap, a silent session among them. Exits 0 when every issue given is complete, 1 otherwise, 2 on a usage error.
 *
 * Needs `AXIOM_QUERY_TOKEN`, an Axiom API token that can query `claude-logs`, kept off GitHub. Axiom keeps 30 days.
 */

import { AXIOM, DATASET, ISSUE_SEPARATOR } from "../ci/trace-event.ts";

/**
 * A custom mark of an OpenTelemetry record, as Axiom files it. Axiom documents `attributes.custom` for the keys of no
 * semantic convention; checked against the first real records of the dataset.
 */
export const mark = (key: string): string => `tostring(['attributes.custom']['${key}'])`;

/** A run of a workflow step, as the skeleton query returns it. */
export interface Step {
  readonly time: string;
  readonly job: string;
  readonly pr: string;
  readonly sha: string;
  readonly run: string;
  readonly attempt: string;
  readonly session: string;
  readonly by: string;
  readonly action: string;
  readonly tier: string;
}

/** The events of one session or one review round, as the detail query sums them. */
export interface Detail {
  readonly session: string;
  readonly job: string;
  readonly pr: string;
  readonly sha: string;
  readonly run: string;
  readonly n: number;
  readonly first: string;
  readonly last: string;
  readonly mentions: number;
}

const quote = (value: string): string => `"${value.replaceAll(/["\\]/gu, "")}"`;

const list = (values: readonly string[]): string =>
  `(${values.map((value) => quote(value)).join(", ")})`;

/** The workflow steps marked with `issue`, oldest first. */
export function skeletonQuery(issue: number): string {
  return [
    `['${DATASET}']`,
    `| where ${mark("factory.issue")} matches regex "(^|${ISSUE_SEPARATOR})${issue}(${ISSUE_SEPARATOR}|$)"`,
    `| project time = _time, job = ${mark("factory.job")}, pr = ${mark("github.pr")}, sha = ${mark("github.sha")},` +
      ` run = ${mark("github.run_id")}, attempt = ${mark("github.run_attempt")}, session = ${mark("ccr.session.id")},` +
      ` by = ${mark("factory.by")}, action = ${mark("github.action")},` +
      ` tier = ${mark("factory.tier")}`,
    "| order by time asc",
    "| take 1000",
  ].join("\n");
}

/** The events of the sessions and of the review rounds of the pull requests, summed per session and per round. */
export function detailQuery(
  issue: number,
  sessions: readonly string[],
  prs: readonly string[],
): string {
  const who = [
    ...(sessions.length > 0 ? [`(session in ${list(sessions)} and job == "")`] : []),
    ...(prs.length > 0 ? [`(job == "review" and pr in ${list(prs)})`] : []),
  ];

  return [
    `['${DATASET}']`,
    `| extend session = ${mark("ccr.session.id")}, job = ${mark("factory.job")}, pr = ${mark("github.pr")},` +
      ` sha = ${mark("github.sha")}, run = ${mark("github.run_id")}`,
    `| where ${who.join(" or ")}`,
    `| summarize n = count(), first = min(_time), last = max(_time),` +
      ` mentions = countif(${mark("prompt")} contains "#${issue}") by session, job, pr, sha, run`,
  ].join("\n");
}

export interface Chronology {
  readonly lines: readonly { readonly time: string; readonly text: string }[];
  readonly gaps: readonly string[];
}

const at = (time: string): number => Date.parse(time);

const short = (sha: string): string => sha.slice(0, 7);

/** The chronology of `issue` from its workflow steps and the detail of its sessions and rounds. */
export function chronology(
  issue: number,
  steps: readonly Step[],
  details: readonly Detail[],
): Chronology {
  const lines: { time: string; text: string }[] = [];
  const gaps: string[] = [];
  const dispatches = steps.filter((step) => step.job === "dispatch");
  const gates = steps.filter((step) => step.job === "gate" && step.pr !== "");
  const merges = steps.filter((step) => step.job === "merge" && step.pr !== "");
  const prs = [...new Set([...gates, ...merges].map((step) => step.pr))];
  const rounds = details.filter((detail) => detail.job === "review" && prs.includes(detail.pr));

  if (dispatches.length === 0) gaps.push("no dispatch recorded");

  for (const dispatch of dispatches) {
    const session = dispatch.session === "" ? "no session" : `session ${dispatch.session}`;

    lines.push({
      time: dispatch.time,
      text: `dispatch by ${dispatch.by}, run ${dispatch.run}#${dispatch.attempt} → ${session}`,
    });

    if (dispatch.session === "") {
      gaps.push(`dispatch run ${dispatch.run} recorded no session`);
      continue;
    }

    const spoke = details.filter(
      (detail) => detail.session === dispatch.session && detail.job === "",
    );

    const events = spoke.reduce((sum, detail) => sum + detail.n, 0);

    if (events === 0) {
      gaps.push(`silent session ${dispatch.session}: no event of its own`);
      continue;
    }

    const first =
      spoke.map((detail) => detail.first).toSorted((a, b) => at(a) - at(b))[0] ?? dispatch.time;

    const last =
      spoke.map((detail) => detail.last).toSorted((a, b) => at(b) - at(a))[0] ?? dispatch.time;

    const named = spoke.some((detail) => detail.mentions > 0);

    lines.push({
      time: first,
      text: `session ${dispatch.session}: ${events} events until ${last}${named ? `, its prompt names #${issue}` : ""}`,
    });
  }

  for (const gate of gates) {
    const tier = gate.tier === "" ? "" : `, tier ${gate.tier}`;

    lines.push({
      time: gate.time,
      text: `owner gate on PR #${gate.pr} (${gate.action}) at ${short(gate.sha)}${tier}`,
    });
  }

  for (const round of rounds) {
    lines.push({
      time: round.first,
      text: `review of PR #${round.pr} at ${short(round.sha)}, run ${round.run}: ${round.n} events`,
    });
  }

  for (const merge of merges) {
    lines.push({ time: merge.time, text: `merge of PR #${merge.pr} at ${short(merge.sha)}` });
  }

  if (prs.length === 0) {
    gaps.push("no pull request recorded");
  } else {
    const through = prs.find((pr) => {
      const merge = merges.find((step) => step.pr === pr);
      const reviewed = rounds.filter((round) => round.pr === pr);
      const gated = gates.filter((step) => step.pr === pr);

      return (
        merge !== undefined &&
        gated.some((step) => at(step.time) <= at(merge.time)) &&
        reviewed.some((round) => at(round.first) <= at(merge.time))
      );
    });

    if (through === undefined) {
      for (const pr of prs) {
        const missing = [
          ...(gates.some((step) => step.pr === pr) ? [] : ["no owner gate"]),
          ...(rounds.some((round) => round.pr === pr) ? [] : ["no review round"]),
          ...(merges.some((step) => step.pr === pr) ? [] : ["no merge"]),
        ];

        gaps.push(
          `PR #${pr}: ${missing.length > 0 ? missing.join(", ") : "merged before its gate or its review"}`,
        );
      }
    } else {
      const firstDispatch = dispatches.map((step) => at(step.time)).toSorted((a, b) => a - b)[0];

      const opened = gates
        .flatMap((step) => (step.pr === through ? [at(step.time)] : []))
        .toSorted((a, b) => a - b)[0];

      if (firstDispatch !== undefined && opened !== undefined && opened < firstDispatch) {
        gaps.push(`PR #${through} was gated before the issue was dispatched`);
      }
    }
  }

  return { lines: lines.toSorted((a, b) => at(a.time) - at(b.time)), gaps };
}

/** A value of an APL answer: the queries above project text, counts and times alone. */
type Cell = string | number | boolean | null;

/** An APL answer in Axiom's tabular format: per table, its fields and its columns, one array per field. */
interface Tabular {
  readonly tables?: readonly {
    readonly fields?: readonly { readonly name: string }[];
    readonly columns?: readonly (readonly Cell[])[];
  }[];
}

/** The rows of the first table of a tabular answer, each field by name, as text. */
export function rows(answer: Tabular): Record<string, string>[] {
  const table = answer.tables?.[0];
  const fields = table?.fields ?? [];
  const columns = table?.columns ?? [];
  const count = columns[0]?.length ?? 0;

  return Array.from({ length: count }, (_, i) =>
    Object.fromEntries(fields.map((field, f) => [field.name, `${columns[f]?.[i] ?? ""}`])),
  );
}

export type Query = (apl: string) => Promise<Tabular>;

/** A row of the skeleton query as a step, a field it lacks empty. */
function stepOf(row: Readonly<Record<string, string>>): Step {
  const field = (name: string): string => row[name] ?? "";

  return {
    time: field("time"),
    job: field("job"),
    pr: field("pr"),
    sha: field("sha"),
    run: field("run"),
    attempt: field("attempt"),
    session: field("session"),
    by: field("by"),
    action: field("action"),
    tier: field("tier"),
  };
}

/** A row of the detail query as the sums of a session or a round, a count it lacks zero. */
function detailOf(row: Readonly<Record<string, string>>): Detail {
  const field = (name: string): string => row[name] ?? "";

  return {
    session: field("session"),
    job: field("job"),
    pr: field("pr"),
    sha: field("sha"),
    run: field("run"),
    n: Number(field("n") || "0"),
    first: field("first"),
    last: field("last"),
    mentions: Number(field("mentions") || "0"),
  };
}

/** One issue's chronology, from the two queries. */
export async function trace(query: Query, issue: number): Promise<Chronology> {
  const steps = rows(await query(skeletonQuery(issue))).map((row) => stepOf(row));

  const sessions = [
    ...new Set(steps.map((step) => step.session).filter((session) => session !== "")),
  ];

  const prs = [...new Set(steps.map((step) => step.pr).filter((pr) => pr !== ""))];

  const details =
    sessions.length + prs.length === 0
      ? []
      : rows(await query(detailQuery(issue, sessions, prs))).map((row) => detailOf(row));

  return chronology(issue, steps, details);
}

export function parseArgs(
  args: readonly string[],
): { readonly issues: number[]; readonly days: number } | null {
  const issues: number[] = [];
  let days = 30;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";

    if (arg === "--days" && /^[1-9]\d*$/u.test(args[i + 1] ?? "")) {
      days = Number(args[++i]);
    } else if (/^[1-9]\d*$/u.test(arg)) {
      issues.push(Number(arg));
    } else {
      return null;
    }
  }

  return issues.length > 0 ? { issues: [...new Set(issues)], days } : null;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));

  if (args === null) {
    console.error("usage: bun ./scripts/reports/trace.ts <issue>... [--days <n>]");
    process.exit(2);
  }

  const token = process.env["AXIOM_QUERY_TOKEN"] ?? "";

  if (token === "") {
    console.error(
      "trace: AXIOM_QUERY_TOKEN is not set: an Axiom API token that can query claude-logs",
    );
    process.exit(2);
  }

  const base = process.env["AXIOM_URL"] ?? AXIOM;
  const end = Date.now();

  const query: Query = async (apl) => {
    const response = await fetch(`${base}/v1/query/_apl?format=tabular`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        apl,
        startTime: new Date(end - args.days * 86_400_000).toISOString(),
        endTime: new Date(end).toISOString(),
      }),
    });

    if (!response.ok)
      throw new Error(
        `Axiom answered ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );

    // SAFETY: Axiom's documented answer to `format=tabular`; `rows` reads every part of it as optional.
    return (await response.json()) as Tabular;
  };

  let complete = 0;

  for (const issue of args.issues) {
    let result: Chronology;

    try {
      result = await trace(query, issue);
    } catch (error) {
      console.error(`trace: #${issue}: ${error instanceof Error ? error.message : "query failed"}`);
      process.exit(2);
    }

    console.log(`#${issue}`);

    for (const line of result.lines) console.log(`  ${line.time}  ${line.text}`);

    for (const gap of result.gaps) console.log(`  GAP  ${gap}`);

    if (result.gaps.length === 0) complete++;
  }

  console.log(`${complete}/${args.issues.length} issues complete`);
  process.exit(complete === args.issues.length ? 0 : 1);
}
