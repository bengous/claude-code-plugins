---
name: ambition
description: Takes a want past what the user would have thought to ask. Gets ideas from a session that has not seen this conversation, tries them on the real files, brings them one at a time, and turns the one that takes into a plan.
argument-hint: "[--prompt] <what you want, however rough>"
disable-model-invocation: true
allowed-tools: Bash(bun ${CLAUDE_PLUGIN_ROOT}/skills/ambition/scripts/far-ideas.ts *)
---

# Ambition

<input>$ARGUMENTS</input>

The user wants a plan nobody would have thought of first, them included. You will not find it
from here: what this conversation already said, and the first answer that came to you, pull
every new idea back to them. So the ideas come from a session that has seen none of it, and
you bring what that one lacks: the files, and the user.

No input: the want is the last one the user expressed here. `--prompt` is a flag, not part of
the want.

## 1. Get ideas from elsewhere

Write a brief a stranger could read alone: the user's words, copied; the bare facts they point
at ("this", a project's name, who uses it); the limits they stated; one line per idea already
raised here, so that none comes back. Your opinion of the want stays out. Run this as it
stands, in the background, and tell the user in one line that the search takes a few minutes:

```bash
bun ${CLAUDE_PLUGIN_ROOT}/skills/ambition/scripts/far-ideas.ts <<'BRIEF'
<the brief>
BRIEF
```

It asks three times, each time forbidding the ideas it already has, so the last round is the
farthest from the first answer. Its end wakes you. Meanwhile, read the project and what the
user tried, dropped or keeps doing by hand. If the script fails, give the user its error and
stop: ideas from here are the ones they came to get past.

## 2. Try them

Each idea names what would sink it soonest. Go and look now: read, search, count, or run a
throwaway trial outside the project. Start from the last round and stop once three ideas have
held. Only a fact you can name drops an idea; being strange, large or unlike the request does
not. Change nothing of the user's.

## 3. Bring one

Of those that held, bring the one farthest from what they asked, not the one easiest to prove.
The whole message is four or five plain sentences, read in ten seconds, with no heading and no
label:

- the answer to what they asked, when they asked something;
- what they would have in front of them, as a scene;
- the one fact from their files, or from the world, that makes it real;
- one question about the idea: would they want it, or what in it is not theirs.

A small drawing may replace the sentences it shows better. Keep the rest for when they ask: the
other ideas, how it would be built, how you searched, what is unproven unless it could sink this
one. Each later message is as short.

Then follow what they answer:

- They had thought of it, or it leaves them cold: bring the next one. When none is left, run
  the script again with `--taken <file>`, the file its first line named, and what they told you
  added to the brief.
- They like a part, or answer "yes, but": that part is the want now. Go further from there.
- They refuse with a reason: the reason is a limit. Keep it, and keep the reach.
- They ask for all the ideas: one line each.
- They want the plain thing after all: plan that, without arguing.

Ask one thing at a time, only what they alone know and what would change the plan, with the
answer you would bet on. Go on until no answer would change it. Settle the rest yourself.

## 4. Settle the plan

In about fifteen lines: what will exist, whole rather than a first slice; the step that could
sink it, first; what you decided for them; what will show that it works; the irreversible
actions that wait for them. Build it when they say go. With `--prompt`, write instead the prompt
that gives this plan to an agent that has seen none of it.

While building:

- Work through ordinary errors to the end; a milestone is not a stop.
- A part that could pass only by weakening a check stays out. Log it in `IMPOSSIBLE.md` at the
  repo root, with the date, the check that failed and why, and go on with the rest.
- Report the evidence for each thing promised, what remains, and last the access or
  information you lacked to do it without the user, each with what it would have allowed.

With no user in the session (`claude -p`), nobody can take an idea: build what was asked, on the
answers you would bet on, and leave the irreversible actions undone. Open the report on what you
assumed, and end it on the one idea you would have brought.
