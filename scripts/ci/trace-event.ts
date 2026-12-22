#!/usr/bin/env bun

/**
 * The skeleton of an issue's way through the factory, as the workflows see it: one OpenTelemetry log record per step,
 * sent to the owner's private Axiom dataset `claude-logs`, beside the rounds `review.yml` sends there with the same
 * marks. `scripts/reports/trace.ts` reads them back into one chronology per issue. A step is recorded by the workflow
 * that takes it, with a token no session sees: what a Worker's session writes of itself is detail, never the skeleton.
 *
 *   bun ./scripts/ci/trace-event.ts dispatch --repo <owner/name> --issue <n> --by <workflow> [--session <id>]
 *   bun ./scripts/ci/trace-event.ts gate --repo <owner/name> --pr <n> --sha <head> --action <event action> [--tier <tier>]
 *   bun ./scripts/ci/trace-event.ts merge --repo <owner/name> --pr <n>
 *
 * `dispatch` records the routine fired on an issue and the session the fire answered, `cse_…` as Claude Code marks
 * each event of that session with `ccr.session.id`. `gate` records a run of the owner gate on a pull request and the tier it gave the head, and
 * `merge` its merge; both read the pull request with `gh` for the issues its body closes, by GitHub's keywords.
 *
 * Without `AXIOM_INGEST_TOKEN` nothing is read and nothing is sent. A read or a send that fails is a warning: the
 * trace never fails the workflow that records it. The token is never printed.
 */

import { $ } from "bun";

import type { Gh } from "./owner-mention.ts";

/** The owner's Axiom, its EU edge deployment: the host `review.yml` sends the review rounds to. */
export const AXIOM = "https://eu-central-1.aws.edge.axiom.co";

/** The dataset of the factory's traces, `review.yml`'s. */
export const DATASET = "claude-logs";

/** How the issues a step answers are joined in one mark, since a resource attribute of Claude Code holds no comma. */
export const ISSUE_SEPARATOR = "_";

export type Args =
  | {
      readonly step: "dispatch";
      readonly repo: string;
      readonly issue: number;
      readonly by: string;
      readonly session: string | null;
    }
  | {
      readonly step: "gate";
      readonly repo: string;
      readonly pr: number;
      readonly sha: string;
      readonly action: string;
      readonly tier: string | null;
    }
  | { readonly step: "merge"; readonly repo: string; readonly pr: number };

/** The issues of this repository a body closes on merge, by GitHub's closing keywords, each once. */
export function closingRefs(body: string | null): number[] {
  const refs = (body ?? "").matchAll(
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/giu,
  );

  return [...new Set([...refs].map((ref) => Number(ref[1])))];
}

const REPO = /^[\w.-]+\/[\w.-]+$/u;

const NUMBER = /^[1-9]\d*$/u;

const WORD = /^[\w:-]+$/u;

const SHA = /^[0-9a-f]{7,40}$/u;

/** The flags of one command line, each once, or `null` when a flag repeats, lacks its value or is not one. */
function flags(args: readonly string[], known: readonly string[]): Map<string, string> | null {
  const found = new Map<string, string>();

  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i] ?? "", args[i + 1]];

    if (!known.includes(flag) || value === undefined || found.has(flag)) return null;

    found.set(flag, value);
  }

  return found;
}

export function parseArgs(args: readonly string[]): Args | null {
  const [step, ...rest] = args;

  if (step === "dispatch") {
    const f = flags(rest, ["--repo", "--issue", "--by", "--session"]);

    const [repo, issue, by] = [
      f?.get("--repo") ?? "",
      f?.get("--issue") ?? "",
      f?.get("--by") ?? "",
    ];

    if (!REPO.test(repo) || !NUMBER.test(issue) || !WORD.test(by)) return null;

    return { step, repo, issue: Number(issue), by, session: sessionId(f?.get("--session") ?? "") };
  }

  if (step === "gate") {
    const f = flags(rest, ["--repo", "--pr", "--sha", "--action", "--tier"]);
    const get = (flag: string): string => f?.get(flag) ?? "";
    const tier = get("--tier");

    if (
      !REPO.test(get("--repo")) ||
      !NUMBER.test(get("--pr")) ||
      !SHA.test(get("--sha")) ||
      !WORD.test(get("--action")) ||
      (tier !== "" && !WORD.test(tier))
    ) {
      return null;
    }

    return {
      step,
      repo: get("--repo"),
      pr: Number(get("--pr")),
      sha: get("--sha"),
      action: get("--action"),
      tier: tier === "" ? null : tier,
    };
  }

  if (step === "merge") {
    const f = flags(rest, ["--repo", "--pr"]);
    const [repo, pr] = [f?.get("--repo") ?? "", f?.get("--pr") ?? ""];

    if (!REPO.test(repo) || !NUMBER.test(pr)) return null;

    return { step, repo, pr: Number(pr) };
  }

  return null;
}

/**
 * The session a routine's fire answered, as Claude Code marks its events: `cse_` and the id's suffix. The fire answers
 * `session_…` or `cse_…`, alone or at the end of the session's URL, for the same session; anything else is none.
 */
export function sessionId(raw: string): string | null {
  const match = /(?:^|\/)(?:cse|session)_([A-Za-z0-9]+)$/u.exec(raw.trim());

  return match ? `cse_${match[1]}` : null;
}

/** The marks of one step, as text: the keys `review.yml` gives its rounds, and the factory's own. */
export type Marks = Readonly<Record<string, string>>;

/** One OTLP/JSON log record of `step`, its marks on the resource and on the record, as Claude Code puts its own. */
export function payload(step: string, marks: Marks, nowMs: number) {
  const attributes = (pairs: Marks) =>
    Object.entries(pairs).map(([key, value]) => ({ key, value: { stringValue: value } }));

  const nanos = `${BigInt(nowMs) * 1_000_000n}`;
  const all = { "service.name": "factory", "factory.job": step, ...marks };

  return {
    resourceLogs: [
      {
        resource: { attributes: attributes(all) },
        scopeLogs: [
          {
            scope: { name: "factory.trace" },
            logRecords: [
              {
                timeUnixNano: nanos,
                observedTimeUnixNano: nanos,
                severityNumber: 9,
                severityText: "INFO",
                body: { stringValue: `factory.${step}` },
                attributes: attributes({ ...all, "event.name": `factory.${step}` }),
              },
            ],
          },
        ],
      },
    ],
  };
}

/** A pull request as `GET /repos/{repo}/pulls/{n}` returns it, the fields read here. */
export interface ApiPull {
  readonly body: string | null;
  readonly head: { readonly sha: string };
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
}

/** The run that records the step, as GitHub Actions names it. */
export interface Run {
  readonly id: string;
  readonly attempt: string;
}

/**
 * The marks of the step `args` names, or `null` when there is nothing to record: a pull request closed without a
 * merge. A pull request's are read with `gh`.
 */
export async function marksOf(gh: Gh, args: Args, run: Run): Promise<Marks | null> {
  const marks = new Map([
    ["github.repository", args.repo],
    ["github.run_id", run.id],
    ["github.run_attempt", run.attempt],
  ]);

  if (args.step === "dispatch") {
    marks.set("factory.issue", `${args.issue}`);
    marks.set("factory.by", args.by);

    if (args.session !== null) marks.set("ccr.session.id", args.session);

    return Object.fromEntries(marks);
  }

  // SAFETY: the shape GitHub's REST API documents for a pull request.
  const pull = JSON.parse(await gh(["api", `repos/${args.repo}/pulls/${args.pr}`])) as ApiPull;
  const issues = closingRefs(pull.body).join(ISSUE_SEPARATOR);

  marks.set("github.pr", `${args.pr}`);

  if (issues !== "") marks.set("factory.issue", issues);

  if (args.step === "gate") {
    marks.set("github.sha", args.sha);
    marks.set("github.action", args.action);

    if (args.tier !== null) marks.set("factory.tier", args.tier);

    return Object.fromEntries(marks);
  }

  if (pull.merged_at === null) return null;

  marks.set("github.sha", pull.head.sha);
  marks.set("factory.merge_sha", pull.merge_commit_sha ?? "");

  return Object.fromEntries(marks);
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Sends one step's record to the dataset, and says what came of it in one line, the token never in it. */
export async function send(
  fetcher: Fetch,
  base: string,
  token: string,
  step: string,
  marks: Marks,
  nowMs: number,
): Promise<{ readonly ok: boolean; readonly line: string }> {
  try {
    const response = await fetcher(`${base}/v1/logs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-axiom-dataset": DATASET,
      },
      body: JSON.stringify(payload(step, marks, nowMs)),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok)
      return { ok: false, line: `Axiom answered ${response.status} to factory.${step}` };

    return { ok: true, line: `sent factory.${step} to ${DATASET}` };
  } catch (error) {
    return {
      ok: false,
      line: `factory.${step} not sent: ${error instanceof Error ? error.name : "error"}`,
    };
  }
}

async function ghCli(args: readonly string[]): Promise<string> {
  const out = await $`gh ${args}`.quiet().nothrow();

  if (out.exitCode !== 0) throw new Error(`gh ${args.join(" ")}: ${out.stderr.toString().trim()}`);

  return out.text();
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));

  if (args === null) {
    console.error(
      "usage: bun ./scripts/ci/trace-event.ts dispatch --repo <owner/name> --issue <n> --by <workflow> [--session <id>]\n" +
        "       bun ./scripts/ci/trace-event.ts gate --repo <owner/name> --pr <n> --sha <head> --action <action> [--tier <tier>]\n" +
        "       bun ./scripts/ci/trace-event.ts merge --repo <owner/name> --pr <n>",
    );
    process.exit(2);
  }

  const token = process.env["AXIOM_INGEST_TOKEN"] ?? "";

  if (token === "") {
    console.log("trace: off, no AXIOM_INGEST_TOKEN");
    process.exit(0);
  }

  const run = {
    id: process.env["GITHUB_RUN_ID"] ?? "",
    attempt: process.env["GITHUB_RUN_ATTEMPT"] ?? "",
  };

  let marks: Marks | null;

  try {
    marks = await marksOf(ghCli, args, run);
  } catch (error) {
    console.log(
      `::warning title=Trace not sent::${error instanceof Error ? error.message.split("\n")[0] : "read failed"}`,
    );
    process.exit(0);
  }

  if (marks === null) {
    console.log(`trace: nothing to record for factory.${args.step}`);
    process.exit(0);
  }

  const base = process.env["AXIOM_URL"] ?? AXIOM;
  const sent = await send(fetch, base, token, args.step, marks, Date.now());

  console.log(sent.ok ? `trace: ${sent.line}` : `::warning title=Trace not sent::${sent.line}`);
}
