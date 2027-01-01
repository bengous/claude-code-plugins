import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

const REVIEW = ".claude/commands/pr-review.md";

const digestOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

const textOf = (path: string): Promise<string> => Bun.file(join(ROOT, path)).text();

/**
 * What an agent reads before it works, or before it judges, and the words each may hold. Every incident adds a rule
 * and nothing takes one out: these three grew from 2,950 to 5,770 words in five weeks, and the review, exam in hand,
 * judges as well on a third fewer. At the limit, a new rule takes the place of one that no longer earns its words.
 */
const LIMITS = [
  [REVIEW, 1600],
  ["CLAUDE.md", 2100],
  ["AGENTS.md", 1300],
] as const;

test.each(LIMITS)("%s holds at most %d words: cut a rule to add one", async (path, limit) => {
  const words = (await textOf(path)).trim().split(/\s+/u).length;

  expect(words).toBeLessThanOrEqual(limit);
});

describe("the exam of the review", () => {
  /** The line of the page that says what the scores were measured with. */
  const measured = /^Measured with `(?<model>[^`]+)` and the prompt `(?<prompt>[0-9a-f]{12})`/mu;

  test("names the model and the prompt in force: after an edit, replay it or say on the page why not", async () => {
    const [page, prompt, workflow] = await Promise.all([
      textOf("docs/repo-ops/review-exam.md"),
      textOf(REVIEW),
      textOf(".github/workflows/review.yml"),
    ]);

    const models = new Set(
      [...workflow.matchAll(/--model (?<model>\S+)/gu)].map((match) => match.groups?.["model"]),
    );

    const { model, prompt: digest } = measured.exec(page)?.groups ?? {};

    expect({ models: [...models], prompt: digestOf(prompt) }).toEqual({
      models: [model],
      prompt: digest ?? "",
    });
  });
});
