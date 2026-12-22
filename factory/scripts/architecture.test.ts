import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { readTemplates, TEMPLATES_DIR } from "./templates.ts";

const FACTORY = join(import.meta.dir, "..");

const ROOT = join(FACTORY, "..");

const ARCHITECTURE = readFileSync(join(FACTORY, "ARCHITECTURE.md"), "utf8");

/** The workflow files of a `.github/workflows` directory. */
function workflows(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(".yml"));
}

/** The text of the document's section whose `##` heading starts with `title`, up to the next `##` heading. */
function section(title: string): string {
  const start = ARCHITECTURE.indexOf(`\n## ${title}`);

  expect(start).toBeGreaterThan(-1);

  const end = ARCHITECTURE.indexOf("\n## ", start + 1);

  return ARCHITECTURE.slice(start, end === -1 ? undefined : end);
}

test("the drift table names every factory workflow this repository runs that the templates lack", () => {
  const shipped = new Set(workflows(join(TEMPLATES_DIR, "repo/.github/workflows")));

  // ci.yml is the repository's own CI, which the factory requires and never ships.
  const here = workflows(join(ROOT, ".github/workflows")).filter(
    (name) => !shipped.has(name) && name !== "ci.yml",
  );

  const named = new Set(section("Drift").match(/[\w-]+\.yml/gu));

  expect(here.filter((name) => !named.has(name))).toEqual([]);
});

test("the drift table names no workflow the templates already ship as missing from them", () => {
  const shipped = workflows(join(TEMPLATES_DIR, "repo/.github/workflows"));

  const rows = section("Drift")
    .split("\n")
    .filter((line) => line.startsWith("| `") && line.trimEnd().endsWith("| no |"));

  expect(rows.filter((row) => shipped.some((name) => row.includes(`\`${name}\``)))).toEqual([]);
});

test("the drift table says of no check or file the templates hold that they have none", () => {
  const held = readTemplates().flatMap(({ path, content }) => [path, content]);

  const lacking = section("Drift")
    .split("\n")
    .flatMap((row) => /^\| `([^`]+)` \|.*\| no\b[^|]*\|$/u.exec(row)?.[1] ?? []);

  expect(lacking).toContain("auto-merge.yml");
  expect(lacking.filter((name) => held.some((text) => text.includes(name)))).toEqual([]);
});

test("the document names no owner login, routine id or App id outside a labelled example", () => {
  const lines = ARCHITECTURE.split("\n").filter((line) => !line.includes("(example)"));

  expect(lines.filter((line) => /bengous|trig_\w+|integration_id|\b\d{6,}\b/iu.test(line))).toEqual(
    [],
  );
});

test("the README links to the document instead of repeating it", () => {
  expect(readFileSync(join(FACTORY, "README.md"), "utf8")).toContain("](ARCHITECTURE.md)");
});
