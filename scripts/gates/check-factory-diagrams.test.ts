import { expect, test } from "bun:test";
import { join } from "node:path";

import {
  type Facts,
  factsOf,
  labelsInCode,
  LIFECYCLE,
  problems,
  STATE_TABLE,
} from "./check-factory-diagrams.ts";

const ROOT = join(import.meta.dir, "..", "..");

/** A page with the four views, naming `labels` in a diagram and in the state table. */
function page(labels: readonly string[], extra = ""): string {
  return [
    "```mermaid",
    "flowchart TB",
    '  subgraph O["Owner"]',
    `    A["${labels.join(", ")}"]`,
    "  end",
    "```",
    "```mermaid",
    "stateDiagram-v2",
    "  [*] --> Draft",
    "```",
    "```mermaid",
    "sequenceDiagram",
    "  A->>B: test, review, owner-gate, owner-gate (signed), ci.yml",
    "```",
    "",
    STATE_TABLE,
    "",
    "| State | Who acts |",
    "|---|---|",
    ...labels.map((label) => `| \`${label}\` | someone |`),
    "",
    extra,
  ].join("\n");
}

function facts(overrides: Partial<Facts> = {}): Facts {
  return {
    page: page(["ready", "needs-human"]),
    registered: new Map([
      ["ready", "LABELS"],
      ["needs-human", "LABELS"],
    ]),
    code: new Map([
      ["ready", ".github/workflows/dispatch.yml:13"],
      ["needs-human", ".github/workflows/review.yml:439"],
    ]),
    checks: ["test", "review", "owner-gate", "owner-gate (signed)"],
    workflows: ["ci.yml"],
    ...overrides,
  };
}

test("this repository's page matches its code", () => {
  expect(problems(factsOf(ROOT))).toEqual([]);
});

test("a branch that touches neither the labels nor the page passes", () => {
  expect(problems(facts())).toEqual([]);
});

test("a label a workflow adds without a registry or a diagram fails, named with its line", () => {
  const code = labelsInCode([
    {
      path: ".github/workflows/review.yml",
      text: 'x\n  gh api -X POST "repos/$REPO/issues/$PR/labels" -f "labels[]=on-hold" --silent',
    },
  ]);

  expect(problems(facts({ code: new Map([...facts().code, ...code]) }))).toEqual([
    `.github/workflows/review.yml:2 names the label on-hold, which no registry holds: add it to LABELS in factory/scripts/gh.ts if the install ships it, else to REPO_LABELS in scripts/gates/check-factory-diagrams.ts, then draw it in ${LIFECYCLE}`,
  ]);
});

test("a label renamed in the code and its registry, not on the page, names the missing and the stale state", () => {
  const renamed = facts({
    registered: new Map([
      ["ready", "LABELS"],
      ["stopped", "LABELS"],
    ]),
    code: new Map([
      ["ready", "a:1"],
      ["stopped", "b:2"],
    ]),
  });

  expect(problems(renamed)).toEqual([
    `${LIFECYCLE}: no diagram names the label stopped (LABELS)`,
    `${LIFECYCLE}: the state table has no row for the label stopped (LABELS)`,
    `${LIFECYCLE}: the state table has a row for needs-human, a label no registry holds: stale`,
  ]);
});

test("a registered label the code no longer names is stale", () => {
  expect(problems(facts({ code: new Map([["ready", "a:1"]]) }))).toEqual([
    "LABELS holds the label needs-human, which no file of .github/workflows, .github/factory, scripts/ci, .claude/hooks names any more: remove it there and in factory/LIFECYCLE.md",
  ]);
});

test("a label in the table but in no diagram fails", () => {
  const onlyTable = page(["ready"]).replace(
    STATE_TABLE,
    `${STATE_TABLE}\n\n| \`needs-human\` | x |`,
  );

  expect(problems(facts({ page: onlyTable }))).toEqual([
    `${LIFECYCLE}: no diagram names the label needs-human (LABELS)`,
  ]);
});

test("a workflow added without the page, or named by the page and gone, fails", () => {
  expect(problems(facts({ workflows: ["ci.yml", "sweep.yml"] }))).toEqual([
    `${LIFECYCLE}: the workflow sweep.yml is not named`,
  ]);
  expect(problems(facts({ page: page(["ready", "needs-human"], "see gone.yml") }))).toEqual([
    `${LIFECYCLE}: names the workflow gone.yml, which .github/workflows does not hold: stale`,
  ]);
});

test("a required check the page does not name fails", () => {
  expect(problems(facts({ checks: ["test", "deploy"] }))).toEqual([
    `${LIFECYCLE}: the required check deploy is not named`,
  ]);
});

test("a page without one of the four views fails", () => {
  const noSequence = facts().page.replace("sequenceDiagram", "flowchart LR");

  expect(problems(facts({ page: noSequence }))).toEqual([
    `${LIFECYCLE}: a sequence (sequenceDiagram) is missing`,
  ]);
});

test("each form the factory's code names a label in is read, a variable and a longer word are not", () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ['gh api -f "labels[]=needs-human" -f "labels[]=tier:$tier"', ["needs-human"]],
    [
      'gh api -X DELETE "repos/$REPO/issues/$PR/labels/in-progress" "…/labels/$stale"',
      ["in-progress"],
    ],
    ['gh api "repos/$REPO/issues?state=open&labels=trunk-red&per_page=100"', ["trunk-red"]],
    ["select(.label.name == \\\"ready\\\"), label.name === 'brief'", ["ready", "brief"]],
    ['any(.labels[]; .name == "needs-human")', ["needs-human"]],
    ['[.labels[].name] | index("in-progress"), .name | index("ready-ish")', ["in-progress"]],
    [
      "contains(github.event.issue.labels.*.name, 'in-progress'), contains(x, 'other')",
      ["in-progress"],
    ],
    [
      'grep -qx needs-human <<<"$labels"; grep -qxE \'major|replacement\' <<<"$added"',
      ["needs-human", "major", "replacement"],
    ],
    ['grep -q needs <<<"$labels"', []],
    ['[[ "$labels" == *",major,"* ]]', ["major"]],
    [
      'labels.includes("tier:human"); removeLabel(gh, repo, ref, "in-progress"); other.includes("x")',
      ["tier:human", "in-progress"],
    ],
    ["label=ready; if x; then label=needs-human; fi; mylabel=nope", ["ready", "needs-human"]],
    ['export const REPORT_LABEL = "exploratory";', ["exploratory"]],
    [
      '{ label: "human-approved", move: "add", effect: "x" },\n  {\n    label: "floor-lifted",\n    move: "add",',
      ["human-approved", "floor-lifted"],
    ],
    ['const MARKERS = { label: "owner-waits", merge: "owner-merge" };', []],
    ['const TIERS = ["tier:low", "tier:human"];', ["tier:low", "tier:human"]],
    ['const OWNERS_MERGE = ["human-approved", "major"];', ["human-approved", "major"]],
    ['const KINDS = ["low", "human"];', []],
  ];

  for (const [text, labels] of cases) {
    expect([...labelsInCode([{ path: "x", text }], new Set(["human-approved"])).keys()]).toEqual([
      ...labels,
    ]);
  }
});

test("a label is named with the line of the file it is on", () => {
  const found = labelsInCode([
    { path: "a.ts", text: 'x\ny\n{\n  label: "paused",\n  move: "add",' },
  ]);

  expect(found.get("paused")).toBe("a.ts:4");

  const listed = labelsInCode(
    [{ path: "b.ts", text: 'const OWNERS = [\n  "human-approved",\n  "frozen",\n];' }],
    new Set(["human-approved"]),
  );

  expect(listed.get("frozen")).toBe("b.ts:3");
});

test("a label named inside a longer word is not counted as named", () => {
  const page2 = page(["ready-to-read", "needs-human"]).replace(
    "| `ready-to-read` | someone |",
    "| `ready` | someone |",
  );

  expect(problems(facts({ page: page2 }))).toEqual([
    `${LIFECYCLE}: no diagram names the label ready (LABELS)`,
  ]);
});
