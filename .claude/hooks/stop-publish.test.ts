import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { answerOf, bodyGuideOf, question, repoOf } from "./stop-publish.ts";

const SKILL = readFileSync(
  join(import.meta.dir, "..", "..", "github-flow", "skills", "pr", "SKILL.md"),
  "utf8",
);

describe("answerOf", () => {
  test("reads the structured output of claude -p", () => {
    const stdout = JSON.stringify({
      result: "",
      structured_output: { finished: true, title: " feat(x): y \n", body: "Closes #1." },
    });

    expect(answerOf(stdout)).toEqual({ finished: true, title: "feat(x): y", body: "Closes #1." });
  });

  test("returns null on no JSON, no structured output, or a field of another type", () => {
    for (const stdout of [
      "",
      "not json",
      "[]",
      JSON.stringify({ result: "{}" }),
      JSON.stringify({ structured_output: { finished: "yes", title: "", body: "" } }),
      JSON.stringify({ structured_output: { finished: true, title: 1, body: "" } }),
    ]) {
      expect(answerOf(stdout)).toBeNull();
    }
  });
});

describe("repoOf", () => {
  test("reads owner/name from an HTTPS, an SSH and a proxied remote", () => {
    expect(repoOf("https://github.com/bengous/claude-code-plugins")).toBe(
      "bengous/claude-code-plugins",
    );
    expect(repoOf("git@github.com:bengous/claude-code-plugins.git")).toBe(
      "bengous/claude-code-plugins",
    );
    expect(repoOf("http://proxy@127.0.0.1:4545/git/bengous/claude-code-plugins\n")).toBe(
      "bengous/claude-code-plugins",
    );
  });

  test("returns null on a URL with no owner", () => {
    expect(repoOf("plugins")).toBeNull();
  });
});

describe("bodyGuideOf", () => {
  test("keeps the body's shape and style of the pr skill, without its session line", () => {
    const guide = bodyGuideOf(SKILL);

    expect(guide).toStartWith("## Body");
    expect(guide).toContain("**Why** one sentence");
    expect(guide).toContain("## Style");
    expect(guide).not.toContain("opened_by");
  });

  test("names the skill when its sections are missing", () => {
    expect(bodyGuideOf("# PR\n")).toContain("`pr` skill");
  });
});

describe("question", () => {
  test("carries the refused body and its findings on a second ask", () => {
    const text = question("SHAPE", { body: "BODY", findings: "body.md:1: missing: **Danger**" });

    expect(text).toContain("SHAPE");
    expect(text).toContain("BODY");
    expect(text).toContain("missing: **Danger**");
    expect(question("SHAPE")).not.toContain("refused");
  });
});
