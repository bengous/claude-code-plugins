# The review's exam

What the review of a pull request catches and what it misses, measured by replaying it on past pull requests. Read it before you edit `.claude/commands/pr-review.md`, or the model or the effort in `review.yml`.

Measured with `claude-opus-5-6` and the prompt `a8ef0a74e001`, on 31 December 2026.

## The cases

55 past pull requests, each put back to the commit the review read: 41 that carried a bug someone fixed later, 56 bugs in all, and 14 with none known, each sorted by hand. A third was drawn at random and kept aside while the prompt was tuned. A second agent, which did not know which review it read, decided whether a comment names the known bug; another replayed each finding that stopped a healthy pull request.

The cases stay out of this repository: the review reads it, and would find its answers there. They are in the owner's project, with the scripts and the procedure.

What stood in for the real thing: each review ran in a subagent, given the change and the code as files, not in GitHub Actions, and read the first round of its pull request alone. The two steps, a later round and the action were then played in the trial repository.

## The scores

An average review, on the 56 bugs, 38 tuned on and 18 kept aside:

| Review | Bugs that stop the merge | Bugs named at all | Reviews that stop a healthy pull request | Of these, for nothing |
|---|---|---|---|---|
| The prompt before this page | 25 | 34 | 3 of 54 | 0 |
| The prompt in force without its paragraph **Candidates** | 26 | 32 | 16 of 54 | 0 |
| Claude Code's `/code-review` alone | 41 | 47 | 10 of 14 | 8 |
| `/code-review` first, the prompt in force judging what it found: **in force** | 36 | 47 | 8 of 24 | 1 |

- *For nothing*: neither a defect nor a line the repository asks for was behind it. The other stops of a healthy pull request asked for a missing `Owner's call:` line, most of them, or found a defect nobody had reported.
- Two passes of one review differ by up to 6 bugs: a change that moves a score by less shows nothing.
- The effort `medium` names fewer bugs, 20 of the 38 a review for 24: the effort stays `high`, `xhigh` on a sensitive path.
- A prompt with its rules taken out stops 12 bugs of the 38, for 19: the exam sees what a rule brings.
- `/code-review` alone, with this repository's rules in a `REVIEW.md`, ran in GitHub Actions on 30 of the pull requests, scored by the place of its comments alone. It stops 6 healthy ones of 10, and puts a blocking comment in the file of 22 known bugs of 28, where `/code-review` without them does on 21.

## After an edit

`scripts/ci/review-exam.test.ts` fails when the prompt or the model is no longer the one measured. Replay the exam from the owner's project and write the new scores here, or change the line *Measured with* to the new prompt and add under it one line that says why it was not replayed.
