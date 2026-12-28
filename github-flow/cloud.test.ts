import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SKILLS = join(import.meta.dir, "skills");

const REST = readFileSync(join(import.meta.dir, "references", "rest.md"), "utf8");

const skills = readdirSync(SKILLS).map((name) => ({
  name,
  text: readFileSync(join(SKILLS, name, "SKILL.md"), "utf8"),
}));

/** The commands the cloud's GitHub proxy refuses, by their first two words after `gh`. */
const GRAPHQL_COMMAND = /\bgh (?:issue|label|pr|repo) [a-z]+/gu;

/** The commands in the first column of the table of `rest.md`. */
const translated = new Set(
  REST.split("\n")
    .filter((line) => line.startsWith("| `gh "))
    .flatMap((line) => line.split(" | ", 1)[0]?.match(GRAPHQL_COMMAND) ?? []),
);

describe("github-flow in a cloud session", () => {
  test.each(skills.map(({ name, text }) => [name, text] as const))(
    "%s: each gh command the proxy refuses has its REST form",
    (_, text) => {
      const commands = new Set(text.match(GRAPHQL_COMMAND) ?? []);

      expect(commands.size).toBeGreaterThan(0);
      expect([...commands].filter((command) => !translated.has(command))).toEqual([]);
      expect(text).toContain("${CLAUDE_PLUGIN_ROOT}/references/rest.md");
    },
  );
});
