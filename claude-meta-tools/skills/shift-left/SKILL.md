---
name: shift-left
description: Sort a repository's written rules into those a check already holds, those a check could hold and those that stay text, let the user pick, then build the picked checks and have another agent try to get past them. Use when the user says "shift left", asks which rules of CLAUDE.md, AGENTS.md or .claude/rules could be enforced, or wants a mistake they just corrected to be caught without them next time.
argument-hint: "[file, rule or mistake]"
---

# Shift left

<input>$ARGUMENTS</input>

A written rule is a request: nothing happens to the agent that misses it. A
check refuses the breach the moment it is made, and nobody has to read the rule
any more. But a check is code to maintain, it runs on every change, and one day
it refuses sound work. So most rules stay text, and the user decides which do
not: build no check they have not picked.

The rules are those of the input, else those of every file the repository gives
its agents: `CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, and what these import.
When you are called on one mistake the user just corrected, fix it: it is the
only rule, and it is picked. Go to step 3.

## 1. Sort the rules

Work in a throwaway clone, its remote removed. Each rule gets one verdict:

- **Held**: something refuses the breach, and you saw it happen. Write the
  breach in the clone, commit it as a contributor does, and run what CI would
  start for the files it touches; or run the repository's own test that plays
  that breach. A lint rule that only warns, a git hook no one installs, a CI job
  whose trigger leaves the file out: these hold nothing, even when the rule says
  they do.
- **Checkable**: code can tell a breach from sound work, in a file, a diff or a
  command, without judging.
- **Text**: a judgement, a preference, a fact, a rule with ordinary exceptions.
  A number standing in for a judgement, such as a line limit for "keep functions
  short", is another rule than the one written: leave it out.
- **False**: it names a file or a command that is not there.

Then look for breaches of each checkable rule, in the tree and in the history:
the fixes, the reverts, the review comments. One broken twice comes first. One
never broken rarely deserves a check: keep it for a breach that would be costly
or silent.

## 2. Let the user pick

Show what the user may act on, a line each: the rules that promise a check they
do not have, the false ones, the checkable ones you would leave as text, with
the reason. The user can still ask for any of them. Give the held and the text
ones as a count and their names.

Then ask with `AskUserQuestion` about the checkable ones you would take, one
question per rule, the strongest first. Each question says, in a few lines:

- a breach as an agent would write it, with its commit when it really happened;
- the check, and where it stops the agent;
- its cost: what it adds to the repository, the time of a run, the sound code it
  would refuse, the breaches already in the tree.

With no one to answer, the sort is the result: stop here, the repository
unchanged.

## 3. Build what was picked

Take the earliest place that can hold the rule: a design in which the breach has
nowhere to go, a type, a rule the linter already ships, one you write, a test, a
script. All of them run at commit and in CI, by the same command, so that every
contributor meets them. A Claude Code hook or a deny rule stops Claude alone:
keep it for an action, such as a command it must not run.

A check is built once you have seen each of these:

- the breach, a real past one where there is one, goes through a commit without
  the check and is refused with it, at commit and by the command CI runs;
- its message says what to write instead, since it now stands for the rule;
- the whole tree and the last merged changes pass it. For breaches already
  there, fix them or refuse only new ones, as the user prefers;
- it adds little to the time of a commit, or it runs in CI alone.

## 4. Have it attacked

The author of a check does not see its holes. Start an agent that knows nothing
of your work, on a clone that holds the check, with the rule as it was written.
It lists its cases before it reads the check, then commits each one:

- breaches, the way a hurried agent writes them without meaning to dodge: an
  alias, another import form, another file type, a moved or a forgotten file;
- sound work the repository will need, a merge with a conflict and a revert
  among it. Where the check refuses some, the agent does what the message says:
  that shows the harm a wrong refusal leads to.

A dozen likely cases of each say more than a hundred contortions.

Close the holes a hurried agent would fall in, and repair each refusal of sound
work. When closing one costs more than the breach, leave it and say so. Attack
again after a rewrite of the check.

## 5. Shorten the text

Take out of the rules what the check now holds. Keep a few words only where an
agent that meets the check late would have to start over, and keep the part no
check holds, as the user wrote it: a hole is no reason to write a new rule.
Correct a rule that promises a check it does not have.

Report, a line per picked rule: the breach refused, with the output; what the
agent of step 4 got through and what became of it; what was refused wrongly; the
time added; the text removed. End with what you did not see run, such as CI
itself before a push.
