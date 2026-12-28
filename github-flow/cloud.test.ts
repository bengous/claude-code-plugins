import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
  // A project's thread refuses every skill of a plugin that has a hook: anthropics/claude-code#114226.
  test("the plugin has no hook, in a file, its manifest or a skill's frontmatter", async () => {
    const manifest: unknown = await Bun.file(
      join(import.meta.dir, ".claude-plugin", "plugin.json"),
    ).json();

    expect(existsSync(join(import.meta.dir, "hooks"))).toBe(false);
    expect(manifest).not.toHaveProperty("hooks");

    for (const { name, text } of skills) {
      expect(`${name}: ${text.split("\n---\n", 1)[0]}`).not.toMatch(/^hooks:/mu);
    }
  });

  test("an install brings the hooks along, as a plugin of their own", async () => {
    const manifest: unknown = await Bun.file(
      join(import.meta.dir, ".claude-plugin", "plugin.json"),
    ).json();

    expect(manifest).toHaveProperty("dependencies", ["github-flow-hooks"]);
  });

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
