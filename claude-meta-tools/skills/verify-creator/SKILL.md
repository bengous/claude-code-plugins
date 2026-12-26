---
name: verify-creator
description: Write the /verify skill of a product and prove it on the product's real past bugs, so that an agent's "it's done" can be believed without retesting. Use when the user wants a verify skill for a repository or for one app of a monorepo, or wants an existing one put to the proof again.
argument-hint: "[app or path]"
allowed-tools: Bash(mktemp -d)
---

# Verify creator

Write the `/verify` of one product, for the agent that will have changed it. It
judges the **product**: what people see and touch, or an agent when the product
is a skill. Types, lint and unit tests have their own commands. It hands over
the tools and the known traps, and has the agent test what its change touches,
never the whole product.

<input>$ARGUMENTS</input>

Every command and every trap you write has been **played** in this session. A
line of a doc, of a script or of an older verify is a guess until then.

A **copy**, below, is a clone in a directory `mktemp -d` prints, its remote
removed: what you break or put back there can't be pushed. Other sessions share
that disk: look at its free space (`df`) before several copies, check out only
what the product needs of a large repository (`git sparse-checkout`), and remove
a copy once it has served.

## 1. Agree on the goal

The product is the app or path of the input, else the repository. In a monorepo
with no app named, ask which one. The skill is `verify` where the repository
holds one product, `verify-<product>` in a monorepo, one per product.

Read how the product is built, opened and checked: its docs, build files, CI
and tests, and any skill that runs or verifies it. Then write the goal, one
sentence: what the product is, and what has to hold when someone meets it.
Leave out user profiles and lists of criteria.

Put the sentence to the user with `AskUserQuestion` and wait. Write nothing
before their answer: the rest follows from it.

A verify that exists is kept, not rewritten. Propose its own goal, then replay
each of its commands and traps through the steps below. What played true stays
word for word, with the skill's name and order. Correct what is false. Remove a
trap that never goes red, or whose bug the build or a test now refuses, and add
one the history shows is missing. A better way to do what already works goes in
the report, for the user to choose.

## 2. Play the product

In a copy, build the product, open it and drive it the way a person meets it,
and keep the commands that worked.

- Point to what exists, a `run-*` skill, a script, an end-to-end test, instead
  of writing it again. Where opening the product is a job of its own (services,
  an env file, a desktop window) and nothing records it, ask the user to type
  `/run-skill-generator`, which you can't start, and build on what it writes.
- Build what people receive. Where the CI or the release uses other versions,
  fonts or settings than this machine, the verdict comes from a build with
  theirs: the local one can hide a flaw the published product shows.
- Give each tool a case it must refuse: a wrong address, a stopped server, a
  failed build that leaves the last result in place. One that still reports a
  success is repaired in the repository, beside the skill, or left out.
- Find how the agent knows it looks at its own checkout. On a taken port,
  another agent's copy may be the one that answers.
- Compare `git status` before and after each command: one that rewrites a
  tracked file is replaced, or its line says so. The user's checkout, with its
  installed dependencies and ignored files, can behave otherwise: with their
  agreement, play the final commands there too. A file that changes there is
  named to them and left as it is.
- Ask before a step that leaves the machine: a send, a publication, a paid
  call, the user's account. The skill then says what a run costs.

Done when you have seen the product as the goal describes it, through commands
the next agent can copy.

## 3. Find the traps

A **trap** is a way this product really broke that a normal look misses. List
the fixes to what people met, from the commits, the reverts and the issues, and
note how far back you read. For each one, undo the fix in a copy, code alone,
and build as people receive it:

- The build or a test refuses it: no trap.
- Otherwise open the product and write the check that is red with the bug and
  green without it. `git log -S` on the lines the fix removed tells why they
  were there, and often what to look at.
- The bug is back and doesn't show: the check is wrong. A local run is too fast,
  a screenshot hides what a file holds. Change the conditions until it is red.

Done when each fix of the list is a trap seen red then green, or dropped with
its reason.

## 4. Write it

Put it where Claude Code loads it, laid out as the repository's other skills, in
the language of its docs. Keep it to what the agent can't guess. In this order:

1. The goal. Only what the change touches is tested, starting from the diff: a
   line it removes may be an old fix, which `git log -S` tells.
2. How to open the product, at work and once finished, and how to see it as it
   was before the change.
3. How to drive it and look at it, and how to know it is this checkout's.
4. The traps, each under what the change touches, so the agent reads only its
   own.
5. The sheet to hand over, for someone who saw none of the work: the verdict in
   one line, what was played, where and how, green or red, the proof in the form
   that shows it best (images, video, text, a page), and what was not checked.
   It goes in the pull request when the repository uses them, else in the chat.
6. How it stays true: a wrong step is fixed in the same change, a trap comes
   from a real bug and leaves once the code makes it impossible, and the goal
   changes only with the user.

Then make it found. Claude Code recalls a skill before a commit only when its
name is exactly `verify`, so cite the skill where an agent of this product looks
for what to run, such as the checks of its `AGENTS.md` or `CLAUDE.md`, and say
in its description when to use it. Tell the user about a hook or a CI job that
looks for the name `verify` and would miss `verify-<product>`.

## 5. Put it to the proof

Prepare one copy per case:

- Two or three real past bugs, their fix undone. Take first the ones the diff
  doesn't give away, since an agent finds the others without the skill, and one
  that no trap describes when the history has one. Invent a fault only where the
  history has too few, and say so.
- One sound change, close to a bug in what it touches: it shows whether the
  skill cries wolf.

In each copy the new skill is in place, the history is one commit, no other file
of the repository tells about the bug, and the change is uncommitted.

These agents know nothing and can't ask: when a run sends or costs something,
get the user's yes first. Start each from its copy, in the background, its log
outside the copy; one after the other when the product relies on something there
is only one of.

```bash
claude -p "Here is a change, uncommitted in this checkout. Verify it." --model sonnet --permission-mode auto --output-format stream-json --verbose > <log>
```

Read each sheet, and in the log what the agent did. A case counts when the
verdict is right, the new skill was loaded, not Claude Code's bundled `/verify`,
and the proof comes from the product, not from reading the diff. Otherwise fix
the skill, then play every case again.

Done when every case counts with the skill as it now stands.

## 6. Report

In the user's language: the goal, where the skill is and its text, one row per
case with what was expected and what the agent said, the sheets, the traps you
dropped and why, and what the skill does not cover. Move what the sheets show
out of the copies, then stop what you started and remove them.
