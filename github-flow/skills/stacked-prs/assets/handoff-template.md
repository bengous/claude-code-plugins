# Handoff <branch>: <subject> (issue #N)

Mission: execute issue #N. Prerequisite: <previous layer finished; the
worktree base is the top of the stack, not the epic branch>.

Every issue reference below is optional. With no issue tracker in play, drop
the `#N` from the title, state the mission in one sentence here, and replace
the issue lines of Required reading and Deliverables with the local spec.

## Required reading, in this order

1. <local epic (draft in the orchestration folder): direction and guardrails>
2. <child issue: its goal, its *Done when*, what it rules out>
3. `gh issue view N --comments`: late instructions, if any.

## Input required from the user

<What to ask BEFORE acting: versions to pin, accounts, pending decisions.
Write "None" when there is nothing: the section stays, so that its absence
is a choice and not an omission.>

## Pre-flight

1. <green baseline: the exact command to run before touching anything>
2. <check the real state of the code against what the issue assumes;
   report every gap before acting>

## File scope

- Editable: <precise list>
- Never: <precise list, what the neighbours' tests protect>

## Main traps

- <trap 1, and why it is one>
- <trap 2>

## Deliverables

1. Commits on **the branch of this worktree**, green verification gate,
   `git push -u origin <branch>`, never the trunk. No `gh stack` command
   from the worktree: the orchestrator attaches the branch to the stack
   and opens its PR from the main checkout.
2. <measurements and proofs expected, as a comment on issue #N>
3. Report your state in the final message: the local epic and the handoffs
   README are one file for every worktree, and the orchestrator writes
   them. A file you create in the orchestration folder is deleted with this
   worktree: put what must outlive it in the final message.
