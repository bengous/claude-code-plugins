---
description: Explain a concept, a piece of code, or what happens step by step when a command, a skill, an agent or a program runs, in the minimum that makes it understood
argument-hint: <topic, file, command, skill or agent>
allowed-tools:
  - Read
  - Glob
  - Grep
  - WebSearch
  - WebFetch
  - mcp__*
---

# Explain: $ARGUMENTS

Make the user genuinely understand the topic in the fewest words that do the job.

- Answer the question asked, not a template. No mandatory analogy, no restating an idea already
  stated. Stop when the topic is understood: past roughly a screen, you are answering questions
  that weren't asked.
- If the topic touches this codebase, ground the explanation in the actual code and cite
  `file:line`. Otherwise explain from knowledge, but verify recent, contested, or precise factual
  claims (numbers, dates, attributions) with the research tools before asserting them. Name a
  verified source inline in the sentence that uses it; never append a sources section.
- Define jargon inline the first time it appears, or don't use it.
- End with a single line naming 2-3 adjacent angles worth digging into, and let follow-up questions
  drive the depth. Never pre-empt them with the full tour.

Then the topic decides the shape:

- **What it is, or why it is so**: prose. No diagram by default; at most one text sketch, under 80
  columns, when it shows something simultaneous or branching that prose can't hold: a fork, a
  feedback loop, concurrent state. A sketch that restates the prose is noise.
- **What happens when it runs**: a trace, as below. A command, a skill, an agent, a hook, a script, a
  request, or a plan that describes one, named alone with no question about it, asks for this one.

## Trace

1. **Find where it starts.** `plugin:name` is the plugin whose `.claude-plugin/plugin.json` has that
   `name`, which can differ from its directory. A plan or a design document says what is meant to
   happen: trace the components it names from their own files, and say where the two differ.
2. **Follow every handoff into its file**: the script it runs, the agent it starts, the skill it
   calls, the hook that fires on the way. Read each one; its name does not say what it does. No
   file calls a hook by name: look in the `hooks` of the user's and the project's settings files, of
   each enabled plugin's `hooks/hooks.json` and of the skill's or agent's own frontmatter, and keep
   those whose event and matcher the run meets.
3. **Write it**, in this order:
   - what starts it and what the user has at the end, one line;
   - the path as one text sketch: the steps from top to bottom under their real names, each branch
     with its condition, each place where it waits for the user, each handoff to another actor. When
     actors answer each other, sketch who sends what to whom instead;
   - the steps, numbered as in the sketch, one line each: what happens, what it passes on, and the
     `file:line` that drives it.

A step no file shows is left out, and a file you could not find is named. The screen of the first
rule does not bound a trace: fold what repeats, never a branch.
