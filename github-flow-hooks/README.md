# GitHub Flow Hooks Plugin

The hooks of [`github-flow`](../github-flow/), which installs this plugin with it: they lint a plan before you approve it, carry it to the pull request that lands it, and refuse to close a pull request without a word on what became of it.

They live apart because a thread of a claude.ai project refuses each skill of a plugin that has a hook ([anthropics/claude-code#114226](https://github.com/anthropics/claude-code/issues/114226)): together, the skills of `github-flow` could not run there. Such a thread runs none of these hooks.

## Plans on pull requests

Three hooks carry the plan of a session to the pull request that session creates, so the plan is read where the diff is reviewed instead of in a file nobody opens.

| Hook | Event | What it does |
|---|---|---|
| `scripts/stamp-plan.ts` | `PreToolUse` on `Write` | On a Write of the harness's own plan file, `~/.claude/plans/<slug>.md`, puts the session line at the top of the content before the file is written. |
| `scripts/gate-plan.ts` | `PreToolUse` on `ExitPlanMode` | Lints the plan ([Plan lint](#plan-lint)). A plan it does not deny goes to `scripts/capture-plan.ts`, which writes it to `~/.claude/plans/by-session/<session_id>[/<agent_id>].md`, tags the harness's own plan file with the session id when it is not tagged yet, then refreshes the comment when the checkout already has a PR. |
| `scripts/attach-plan.ts` | `PostToolUse` on `Bash` | On a `gh pr create` whose output carries a `<host>/<owner>/<repo>/pull/<n>` URL, posts the session's own plan, or the plan of the session named by a marker in its transcript, on that PR of that repository. |

The key is the identity the session already has when the plan is approved: `session_id`, plus `agent_id` when the plan is approved inside a subagent. The branch is not asked for, so the worktree that does not exist yet, the `worktree-<n>` branch renamed later, and a `cd <other-checkout> && gh pr create` all change nothing; the repository comes from the PR URL, not from the session cwd, so `cd ../other-repo && gh pr create` posts on the other repository's PR. A session with no plan of its own and no planning marker in its transcript gets no comment. A subagent handed a plan in its prompt is such a session: it never approved a plan, so its PR carries one only when that plan text kept the `<!-- session_id: <id> -->` line, which the transcript scan then finds.

The plan file opens with `<!-- session_id: <id> -->`, which the comment carries next to the marker and GitHub renders as nothing, so the session that wrote the plan is found at `~/.claude/projects/<project>/<id>.jsonl` and resumed with `claude --resume <id>`. The harness's plan file carries that same line: `stamp-plan.ts` adds it to the Write through `updatedInput`, so the file never changes behind the agent and Claude Code has no changed-file note to send it, and capture writes it only into a plan file written without it. That file is the one re-injected by "Accept and start in a new session (fresh context)": the fresh session reads the marker in its own transcript and its PR carries the plan, with `<!-- executed_by: <id> -->` under the session line naming the session that created the PR.

The comment opens with the marker `<!-- plan -->`, followed by a `<details><summary>Plan</summary>` block. A new plan in the same session edits that comment instead of adding one: the hook lists the PR's comments and matches the first of yours whose body starts with the marker. One PR, one plan comment, whatever the number of revisions.

`PreToolUse`, not `PostToolUse`: the plan dialog's "Yes, clear context" options ([`showClearContextOnPlanAccept`](https://code.claude.com/docs/en/settings-reference#showclearcontextonplanaccept)) resolve the `ExitPlanMode` call as a denial, and `PostToolUse` runs only after a tool succeeds, so a plan approved that way would never be captured. The trade is that the plan is written before the answer: a rejected plan leaves its file behind until the next approval in that session overwrites it, and in a checkout that already has a PR, it reaches the comment.

Only the lint blocks, and it is one hook with the capture, so the plan it denies is never stored nor posted. Every hook exits 0 on every path and reports a failure on stderr, which `claude --debug` shows.

## Plan lint

`scripts/gate-plan.ts`, a `PreToolUse` hook on `ExitPlanMode`, denies a plan that `scripts/plan-lint.ts` finds fault with, and Claude reads the findings as the reason. The checks are the part of a plan review a script can decide, with no model call:

| Check | Finding |
|---|---|
| `placeholder` | A line of prose leaves a choice open: `TBD`, `TBC`, `???`, "to be decided", "decide at implementation", "à décider", "à trancher", "reste à définir". A line that hands the choice out of the plan ("out of scope", "separately", "hors de ce plan"), defers it to a later phase or milestone ("plus tard", "en phase 2", "jalon M4"), or says it is settled is not one: a phased plan details only its current phase. |
| `open-question` | An item under an "Open questions" heading names no option taken: no "I would", "default", "recommended", "je prendrais"... A section written in paragraphs counts as one question, and "None." as none. |

Code spans, fences and HTML comments are not read. `bun scripts/plan-lint.ts <plan.md>...` prints the same findings as `<file>:<line>: <check>: <message>` and exits 1 when there is one, 2 on a file it cannot read, so a plan written outside plan mode is checked the same way.

Plan mode answers a denied `ExitPlanMode` with another call, so each plan is denied once. The hook keeps the digest of the last plan it denied, per session and agent, in `~/.claude/plans/lint/` beside the by-session store; the same plan submitted again, the session line aside, goes on to the user's approval in silence. The user already has the findings: the transcript shows the denial just above the plan dialog, which renders neither a hook's `systemMessage` nor an `ask` reason (CLI 2.1.301, tried live). The deny tells Claude so: revise the plan, or resubmit it unchanged when a finding is wrong. A wrong finding costs one call, and a plan that comes back clean clears the digest. Any failure lets the plan through.

Left out, for refusing good plans as often as bad ones. Measured on 2026-10-17 over the owner's transcripts: 975 distinct plans submitted to `ExitPlanMode`, 530 approved and 247 sent back with a note, hit rate on each:

| Candidate | Approved | Sent back | Why it went |
|---|---|---|---|
| `TODO`, `FIXME`, `XXX` as placeholders | 4.5% | 2.4% | The hits name work to log ("log it as TODO"), not a hole in the plan. |
| A step or slice heading with no check under it | 10.6% | 13.0% | Most plans close on one Verification section instead. |
| No check anywhere in the plan | 0.9% | 0% | Every hit is a throwaway plan of six lines. |
| Backticked names equal up to case and separators | 11.7% | 19.8% | `.x` and `x`, `runId` and `run_id`: a selector and its class, a JSON key and its field. |
| One file name under two paths | 17.2% | 23.9% | `index.ts` and `SKILL.md` live in many folders. |

The kept checks hit 0.9% of the approved plans and 3.6% of those sent back.

## Closing a pull request

A pull request integrated by squash, rebase or cherry-pick stays "closed" on GitHub, with nothing on it to say where its work went.

| Hook | Event | What it does |
|---|---|---|
| `scripts/gate-pr-close.ts` | `PreToolUse` on `Bash`, `if: "Bash(gh pr close *)"` | Denies a `gh pr close` with no non-empty `--comment` (`-c`). The reason gives the convention: the commits that integrated the pull request and what landed, or the reason it was abandoned. |

The hook matches the whole command with two regexes, with no git or network call. A `gh pr close` written as text, in a commit message or a heredoc, is denied too, which costs Claude one retry; in a chain of closes, one comment lets them all through. A variable such as `-c "$NOTE"` counts as a comment, since the hook cannot expand it. Any failure lets the call through.

## Requirements

- `bun`, which runs each hook
- GitHub CLI (`gh`) authenticated, to post a plan

## License

MIT

## Author

Augustin BENGOLEA (bengous@protonmail.com)
