#!/usr/bin/env bun

/**
 * Hold `factory/LIFECYCLE.md` to the factory's code, so its diagrams do not go
 * stale while the code moves. Fails, naming each one, on:
 *
 * - a label the factory's code reads or writes that no registry knows:
 *   `LABELS` of `factory/scripts/gh.ts`, which the install creates on every
 *   factory repository, or `REPO_LABELS` below, this repository's own;
 * - a registered label that no Mermaid diagram of the page names, or that
 *   its state table has no row for;
 * - a row of the state table whose label no registry knows any more (stale);
 * - a registered label that no file of the factory's code names any more;
 * - one of the four views missing: lanes, state machine, sequence, state table;
 * - a check the ruleset requires, or a workflow, that the page does not name,
 *   and a workflow the page names that does not exist.
 *
 * It checks names, not arrows: a transition drawn wrong stays green. The code
 * is read by `LABEL_PATTERNS`, one per form the factory's code names a label
 * in, and by its constant lists of names; a label written in a form none of
 * them reads is not seen, and a new form needs its pattern here.
 *
 * Usage: bun ./scripts/gates/check-factory-diagrams.ts
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LABELS, REQUIRED_CHECKS, SIGNED_CHECK } from "../../factory/scripts/gh.ts";

/** Labels this repository's factory runs and `LABELS` does not hold, since the install does not ship them yet. */
export const REPO_LABELS: readonly { readonly name: string; readonly why: string }[] = [
  { name: "exploratory", why: "the report hold, run here before the templates take it" },
  { name: "merge-report", why: "the report hold, run here before the templates take it" },
  { name: "brief", why: "owner-brief.yml, which the templates do not ship yet" },
  { name: "brief-approved", why: "the brief's decision, which the templates do not ship yet" },
  { name: "renovate-red", why: "renovate-red.yml, which the templates do not ship yet" },
  { name: "proposed", why: "the brief's proposed issues, which the templates do not ship yet" },
  { name: "flaky", why: "this repository's CI reports a flaky test with it" },
  { name: "major", why: "Renovate's, read by owner-gate.yml: a major waits on the owner" },
  {
    name: "replacement",
    why: "Renovate's, read by owner-gate.yml: a replacement waits on the owner",
  },
];

export const LIFECYCLE = "factory/LIFECYCLE.md";

/** The directories whose files are the factory's code, from the repository's root; tests aside. */
export const CODE_DIRS = [".github/workflows", ".github/factory", "scripts/ci", ".claude/hooks"];

const NAME = String.raw`([a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?)(?![\w:$-])`;

/**
 * The ways the factory's code names a label, each capturing the name, or names joined by `|`. A pattern
 * reads the whole file, so an entry written over several lines is read too.
 */
export const LABEL_PATTERNS: readonly RegExp[] = [
  // gh api -f "labels[]=needs-human"
  new RegExp(String.raw`labels\[\]=${NAME}`, "dgu"),
  // DELETE repos/$REPO/issues/$PR/labels/human-approved
  new RegExp(String.raw`/labels/${NAME}`, "dgu"),
  // repos/$REPO/issues?state=open&labels=trunk-red
  new RegExp(String.raw`[?&]labels=${NAME}`, "dgu"),
  // .label.name == "ready", label.name === 'needs-human', an escaped quote in a jq filter
  new RegExp(String.raw`label\.name\s*===?\s*\\?["']${NAME}`, "dgu"),
  // any(.labels[]; .name == "needs-human")
  new RegExp(String.raw`\.labels\[\];\s*\.name\s*==\s*\\?["']${NAME}`, "dgu"),
  // [.labels[].name] | index("in-progress")
  new RegExp(String.raw`\[\.labels\[\]\.name\]\s*\|\s*index\(\\?["']${NAME}`, "dgu"),
  // contains(github.event.issue.labels.*.name, 'brief')
  new RegExp(String.raw`labels\.\*\.name,\s*'${NAME}'`, "dgu"),
  // grep -qx needs-human <<<"$labels", grep -qxE 'major|replacement' <<<"$added"
  /grep\s+-qxE?\s+['"]?([a-z][\w:|-]*)['"]?\s+<<</dgu,
  // [[ "$labels" == *",major,"* ]]
  new RegExp(String.raw`\*",${NAME},"\*`, "dgu"),
  // labels.includes("tier:human"), removeLabel(gh, repo, ref, "in-progress")
  new RegExp(String.raw`(?:labels\.includes|removeLabel)\([^)"']*["']${NAME}["']\s*\)`, "dgu"),
  // label=ready, later passed as labels[]=$label
  new RegExp(String.raw`(?<![\w-])label=${NAME}`, "dgu"),
  // export const REPORT_LABEL = "exploratory"
  new RegExp(String.raw`\b[A-Z_]*LABEL\s*=\s*["']${NAME}`, "dgu"),
  // { label: "human-approved", move: "add", ... }, on one line or several
  new RegExp(String.raw`\{\s*label:\s*["']${NAME}["'],\s*move:`, "dgu"),
  // "tier:low", "tier:human"
  new RegExp(String.raw`["'\x60](tier:[a-z]+)["'\x60]`, "dgu"),
];

/** A constant list of quoted names: `const OWNERS_MERGE = ["human-approved", "major"]`. */
const NAME_LIST = /\bconst\s+[A-Z_]+\s*=\s*\[([^\]]*)\]/dgu;

/** Where a match's first group starts: the name, not the opening brace or keyword before it. */
function groupAt(match: RegExpExecArray): number {
  return match.indices?.[1]?.[0] ?? match.index;
}

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/**
 * Each label the files name, with the first `path:line` that names it. A constant list of quoted names that
 * holds one label of `known` is a list of labels: each of its names counts, so a name added beside a known
 * label is read too.
 */
export function labelsInCode(
  files: readonly SourceFile[],
  known: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const found = new Map<string, string>();

  for (const file of files) {
    const lineOf = (at: number): string =>
      `${file.path}:${file.text.slice(0, at).split("\n").length}`;

    const add = (name: string, at: number): void => {
      if (!found.has(name)) found.set(name, lineOf(at));
    };

    for (const pattern of LABEL_PATTERNS) {
      for (const match of file.text.matchAll(pattern)) {
        for (const name of (match[1] ?? "").split("|").filter(Boolean)) add(name, groupAt(match));
      }
    }

    for (const match of file.text.matchAll(NAME_LIST)) {
      const listed = [...(match[1] ?? "").matchAll(/["']([a-z][a-z0-9:-]*)["']/gu)].map(
        (quoted) => ({ name: quoted[1] ?? "", at: groupAt(match) + quoted.index }),
      );

      if (listed.some(({ name }) => known.has(name))) {
        for (const { name, at } of listed) add(name, at);
      }
    }
  }

  return found;
}

/** The text of every fenced Mermaid block of a Markdown page, joined. */
export function mermaidText(markdown: string): string {
  return [...markdown.matchAll(/^```mermaid\n([\s\S]*?)^```/gmu)]
    .map((match) => match[1])
    .join("\n");
}

/** The heading of the page's state table. */
export const STATE_TABLE = "## Every state";

/** The label each row of the state table names: a row whose first cell is a single backticked name. */
export function tableLabels(markdown: string): string[] {
  const start = markdown.indexOf(`\n${STATE_TABLE}\n`);

  if (start === -1) return [];

  const end = markdown.indexOf("\n## ", start + 1);
  const table = markdown.slice(start, end === -1 ? undefined : end);

  return [...table.matchAll(/^\|\s*`([^`]+)`\s*\|/gmu)].map((match) => match[1] ?? "");
}

export interface Facts {
  readonly page: string;
  readonly registered: ReadonlyMap<string, string>;
  readonly code: ReadonlyMap<string, string>;
  readonly checks: readonly string[];
  readonly workflows: readonly string[];
}

/** Whether `text` names `name` as a whole word: `ready` is not found in `ready-to-read` or `already`. */
function names(text: string, name: string): boolean {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

  return new RegExp(String.raw`(?<![\w:-])${escaped}(?![\w:-])`, "u").test(text);
}

/** The four views of the page: three Mermaid kinds and the state table. */
export const VIEWS: readonly {
  readonly what: string;
  readonly found: (page: string) => boolean;
}[] = [
  {
    what: "a lanes view (flowchart with a subgraph per actor)",
    found: (page) => /^flowchart\b[\s\S]*?^\s*subgraph\b/mu.test(mermaidText(page)),
  },
  {
    what: "a state machine (stateDiagram-v2)",
    found: (page) => /^stateDiagram-v2\b/mu.test(mermaidText(page)),
  },
  {
    what: "a sequence (sequenceDiagram)",
    found: (page) => /^sequenceDiagram\b/mu.test(mermaidText(page)),
  },
  { what: `a state table under "${STATE_TABLE}"`, found: (page) => tableLabels(page).length > 0 },
];

export function problems(facts: Facts): string[] {
  const failures: string[] = [];
  const diagrams = mermaidText(facts.page);
  const rows = new Set(tableLabels(facts.page));

  for (const view of VIEWS) {
    if (!view.found(facts.page)) failures.push(`${LIFECYCLE}: ${view.what} is missing`);
  }

  for (const [name, where] of facts.code) {
    if (!facts.registered.has(name)) {
      failures.push(
        `${where} names the label ${name}, which no registry holds: add it to LABELS in factory/scripts/gh.ts if the install ships it, else to REPO_LABELS in scripts/gates/check-factory-diagrams.ts, then draw it in ${LIFECYCLE}`,
      );
    }
  }

  for (const [name, registry] of facts.registered) {
    if (!names(diagrams, name)) {
      failures.push(`${LIFECYCLE}: no diagram names the label ${name} (${registry})`);
    }

    if (!rows.has(name)) {
      failures.push(`${LIFECYCLE}: the state table has no row for the label ${name} (${registry})`);
    }

    if (!facts.code.has(name)) {
      failures.push(
        `${registry} holds the label ${name}, which no file of ${CODE_DIRS.join(", ")} names any more: remove it there and in ${LIFECYCLE}`,
      );
    }
  }

  for (const name of rows) {
    if (!facts.registered.has(name)) {
      failures.push(
        `${LIFECYCLE}: the state table has a row for ${name}, a label no registry holds: stale`,
      );
    }
  }

  for (const check of facts.checks) {
    if (!names(facts.page, check))
      failures.push(`${LIFECYCLE}: the required check ${check} is not named`);
  }

  for (const workflow of facts.workflows) {
    if (!names(facts.page, workflow))
      failures.push(`${LIFECYCLE}: the workflow ${workflow} is not named`);
  }

  for (const named of new Set(facts.page.match(/[\w-]+\.yml\b/gu))) {
    if (!facts.workflows.includes(named)) {
      failures.push(
        `${LIFECYCLE}: names the workflow ${named}, which .github/workflows does not hold: stale`,
      );
    }
  }

  return failures;
}

function codeFiles(root: string): SourceFile[] {
  return CODE_DIRS.flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((name) => /\.(?:ts|sh|yml)$/u.test(name) && !name.endsWith(".test.ts"))
      .map((name) => ({
        path: `${dir}/${name}`,
        text: readFileSync(join(root, dir, name), "utf8"),
      })),
  );
}

export function factsOf(root: string): Facts {
  const registered = new Map<string, string>([
    ...LABELS.map(({ name }): [string, string] => [name, "LABELS in factory/scripts/gh.ts"]),
    ...REPO_LABELS.map(({ name }): [string, string] => [
      name,
      "REPO_LABELS in scripts/gates/check-factory-diagrams.ts",
    ]),
  ]);

  return {
    page: readFileSync(join(root, LIFECYCLE), "utf8"),
    registered,
    code: labelsInCode(codeFiles(root), new Set(registered.keys())),
    checks: [...REQUIRED_CHECKS, SIGNED_CHECK],
    workflows: readdirSync(join(root, ".github/workflows")).filter((name) => name.endsWith(".yml")),
  };
}

if (import.meta.main) {
  const failures = problems(factsOf(join(import.meta.dir, "..", "..")));

  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}
