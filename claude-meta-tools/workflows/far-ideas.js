export const meta = {
  name: "far-ideas",
  description:
    "Ideas for a want, asked three times of an agent that has not seen the conversation, each round forbidden the ideas before it",
  whenToUse:
    "To get past the first ideas on a want. /ambition runs it, then tries what it returns.",
  phases: [
    { title: "Round 1", detail: "past the answers most people would give" },
    { title: "Round 2", detail: "without the ideas of round 1" },
    { title: "Round 3", detail: "without the ideas of rounds 1 and 2" },
  ],
};

const brief = args?.trim?.() ?? "";

if (brief === "") throw new Error("far-ideas takes the want as one text, and got none");

const promptFor = (
  taken,
) => `The want below reached you already cut down. Before typing it, its author dropped what seemed too long, too tedious, too expensive, beyond their skills, or not how such things are done, and did not notice doing it. What is left takes limits for granted: the form it names, who does the work, how many, how often, for whom, what has to exist first.

First write, in a few words each, the answers most people would give to this want. They are taken: nothing below may resemble them.

Then find the three limits whose removal changes the want the most, and give for each, in four short sentences: the limit, as the author would say it if they noticed it; what the want becomes once it is gone, as a concrete thing one could look at; the fact about the world, or about what a machine can now do, that makes this possible; what would prove it wrong soonest.

<want>
${brief}
</want>

<taken>
${taken.length === 0 ? "Nothing yet." : taken.join("\n\n")}
</taken>`;

const rounds = [];

for (const title of ["Round 1", "Round 2", "Round 3"]) {
  phase(title);

  const ideas = await agent(promptFor(rounds), {
    label: title,
    phase: title,
    agentType: "claude-meta-tools:stranger",
    model: "opus",
  });

  if (!ideas) throw new Error(`${title} gave no ideas`);
  rounds.push(ideas);
}

return rounds.map((ideas, index) => `# Round ${index + 1}\n\n${ideas}`).join("\n\n");
