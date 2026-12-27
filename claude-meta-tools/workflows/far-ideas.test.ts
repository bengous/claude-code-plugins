import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type AgentOptions = { readonly agentType: string; readonly model: string };

type Call = { readonly prompt: string; readonly options: AgentOptions };

type Agent = (prompt: string, options: AgentOptions) => Promise<string | null>;

type Phase = (title: string) => void;

type Workflow = (args: string | undefined, agent: Agent, phase: Phase) => Promise<string>;

// SAFETY: the constructor of an async function builds one from its parameters' names and its body;
// the names given below are the globals the script reads, and it returns its report.
const AsyncFunction = (async () => {}).constructor as new (...source: string[]) => Workflow;

const SOURCE = readFileSync(join(import.meta.dir, "far-ideas.js"), "utf8");

const META_END = "\n};\n";

const META = SOURCE.slice(0, SOURCE.indexOf(META_END) + META_END.length);

/** Runs the workflow as its runtime does, a body over globals, its `meta` taken out, with `answers` in turn. */
async function play(args: string | undefined, answers: readonly (string | null)[]) {
  const workflow = new AsyncFunction("args", "agent", "phase", SOURCE.slice(META.length));

  const calls: Call[] = [];
  const phases: string[] = [];

  const agent: Agent = (prompt, options) => {
    calls.push({ prompt, options });

    return Promise.resolve(answers[calls.length - 1] ?? null);
  };

  const report = await workflow(args, agent, (title) => {
    phases.push(title);
  });

  return { report, calls, phases };
}

function takenIn({ prompt }: Call): string | undefined {
  return prompt.split("<taken>\n")[1]?.split("\n</taken>")[0];
}

test("forbids each round every idea the rounds before it gave", async () => {
  const { report, calls } = await play("a release system", ["idea 1", "idea 2", "idea 3"]);

  expect(calls.map((call) => takenIn(call))).toEqual([
    "Nothing yet.",
    "idea 1",
    "idea 1\n\nidea 2",
  ]);
  expect(calls.every(({ prompt }) => prompt.includes("<want>\na release system\n</want>"))).toBe(
    true,
  );
  expect(report).toBe("# Round 1\n\nidea 1\n\n# Round 2\n\nidea 2\n\n# Round 3\n\nidea 3");
});

test("asks the agent that starts without the conversation, on Opus", async () => {
  const { calls } = await play("a release system", ["idea 1", "idea 2", "idea 3"]);

  for (const { options } of calls) {
    expect(options).toMatchObject({ agentType: "claude-meta-tools:stranger", model: "opus" });
  }
});

test("opens the phases its meta announces, by the same titles", async () => {
  const { phases } = await play("a release system", ["idea 1", "idea 2", "idea 3"]);

  expect(phases).toEqual([...META.matchAll(/title: "([^"]+)"/gu)].map(([, title]) => title ?? ""));
});

test("the agent it asks holds no tool and no instruction file", () => {
  const stranger = readFileSync(join(import.meta.dir, "..", "agents", "stranger.md"), "utf8");
  const frontmatter = Bun.YAML.parse(stranger.split("---\n")[1] ?? "");

  expect(frontmatter).toMatchObject({ name: "stranger", tools: [], omitClaudeMd: true });
});

test.each([
  ["no want", undefined, [], "got none"],
  ["a blank want", "  ", [], "got none"],
  ["a round that gives nothing", "a release system", ["idea 1", null], "Round 2 gave no ideas"],
])("fails on %s", async (_, args, answers, message) => {
  await expect(play(args, answers)).rejects.toThrow(message);
});
