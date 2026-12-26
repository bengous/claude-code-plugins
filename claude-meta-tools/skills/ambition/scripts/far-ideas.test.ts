import { expect, test } from "bun:test";

import { type Ask, farIdeas } from "./far-ideas.ts";

/** Answers `idea 1`, `idea 2`... and records the prompts it got. */
function numberedIdeas() {
  const prompts: string[] = [];

  const ask: Ask = (prompt) => {
    prompts.push(prompt);

    return Promise.resolve(`idea ${prompts.length}`);
  };

  return { ask, prompts };
}

function takenIn(prompt: string | undefined): string | undefined {
  return prompt?.split("<taken>\n")[1]?.split("\n</taken>")[0];
}

test("forbids each round every idea the rounds before it gave", async () => {
  const { ask, prompts } = numberedIdeas();

  const rounds = await farIdeas("a release system", "", ask, () => {});

  expect(rounds).toEqual(["idea 1", "idea 2", "idea 3"]);
  expect(prompts.map((prompt) => takenIn(prompt))).toEqual([
    "Nothing yet.",
    "idea 1",
    "idea 1\n\nidea 2",
  ]);
  expect(prompts.every((prompt) => prompt.includes("<want>\na release system\n</want>"))).toBe(
    true,
  );
});

test("goes on from the ideas an earlier run gave", async () => {
  const { ask, prompts } = numberedIdeas();

  await farIdeas("a release system", "an earlier idea", ask, () => {});

  expect(takenIn(prompts[0])).toBe("an earlier idea");
  expect(takenIn(prompts[1])).toBe("an earlier idea\n\nidea 1");
});

test("keeps the rounds that landed when a later one fails", async () => {
  const kept: string[] = [];
  let asked = 0;

  const failing = farIdeas(
    "a release system",
    "",
    () => {
      asked += 1;

      return asked === 2 ? Promise.reject(new Error("no answer")) : Promise.resolve("idea 1");
    },
    (ideas) => {
      kept.push(ideas);
    },
  );

  // oxlint-disable-next-line typescript/await-thenable -- bun types `rejects` as void
  await expect(failing).rejects.toThrow("no answer");
  expect(kept).toEqual(["idea 1"]);
});
