---
name: ambition
description: Scales a task, plan, roadmap or backlog to 10x–100x with the checks it needs, then runs it in this session, or with --prompt writes the prompt that runs it elsewhere.
argument-hint: "[--prompt] <task, plan, roadmap or backlog> | log | rerun [entry]"
disable-model-invocation: true
---

# Ambition

Users anchor on how long work took when people typed it. Models repeat the same cautious
timelines and scopes. Plan the version of the task that a far more capable agent would run.
Anything that makes good work cheap also makes bad work cheap, so scale ambition only as
fast as the checks can follow.

## Modes

<input>$ARGUMENTS</input>

1. Upgrade (default): a task, plan, roadmap, backlog or estimate. No input: the latest plan
   or task in this conversation. If there is none, ask for it in one line and stop.
2. `log`: a run failed its check or hit a wall. Write the entry to `IMPOSSIBLE.md`.
3. `rerun [entry]`: re-test an open entry of `IMPOSSIBLE.md`.

`--prompt` anywhere in an upgrade's input is a flag, not part of the task: step 6 writes a
prompt for another agent instead of running the task here.

## Rules

- Size the answer to what the agent can do, not to the current pace.
- Change the plan, not only its speed. Ask: if building cost a tenth, would we still make
  this plan?
- Every speculative build gets a success threshold and a kill date before it starts. Code
  is cheap; maintenance is not.

## Upgrade mode

Settle step 1, write steps 2 to 5 as short lists, then step 6.

### 1. Settle the reading

In a codebase, read the relevant files, tests, CI and backlog, so every constraint, check
and path is real. Then find the choices that would change the plan and that only the user
can make: the outcome they want, who it serves, which constraint binds. A constraint the
user did not state, and that part of the plan would rest on, is one of them, even written
in the repo: ask whether it counts here, with "it does not" among the options.

Ask them in one `AskUserQuestion` call, three at most, your recommended answer first, and
wait for the answers. They aim the full-size plan: every option is a different target, none
a smaller or phased version of the request. With no such choice, say in one line how you
read the request and go on.

A question left without an answer takes your recommended one, as an assumption. A user who
declined it or let it pass is still there, and step 6 waits for their confirmation. A
session is unattended only when it has no user: a scheduled task, `claude -p`, no question
tool.

### 2. Place the rung

- 2x, the same work faster. Bottleneck: review.
- 5x, parallel streams without handoffs. Bottleneck: coordination.
- 10x, different work; the plan changes. Bottleneck: automated checks.
- 100x, different questions; experiments replace debates and the product changes.
  Bottleneck: judgment, taste and killing.

Say where the request sits, the user's human-speed anchor, and your own reflex to pad the
timeline or soften the scope.

### 3. Why not tomorrow

Divide the stated or implied duration by about thirty. This is a diagnostic, not a promise.
Ask what would have to be true to hit that date, and sort each blocker:

| Group | Examples | Action |
| :--- | :--- | :--- |
| Real | external reviews, migration runtime, notice windows, third parties | The real plan. Start them in parallel now, before any code. |
| Inherited | multi-round design docs, fixed QA weeks, ceremonies, sequential handoffs, the agent's own estimate | Sized for human speed. Cut or bypass. |
| Missing check | no way to know it worked, too much to review, no sandbox, no evals | Build first. This is the real ceiling. |

### 4. Pick the play

Pick the play that fits the scope, or combine two. Without a clear fit, use end-to-end.

- End-to-end (single project or feature): give the agent the whole outcome, not a safe
  slice. A working prototype in a sandbox replaces the spec or wireframe.
- Risk × check sort (backlog): low-risk, easy-to-check items go to agents in batches,
  gated by automated checks, behind flags. High-risk, hard-to-check items keep human
  judgment.
- Experiment funnel (open decision, when building costs less than the meeting): build
  several working prototypes, dogfood and kill half, test the survivors with a few users,
  then a small cohort or fake door, then an A/B test.
- Build to learn (uncertain bet): ship a decent guess to a small cohort, with a success
  threshold and a kill date agreed before launch.
- New competitor (roadmap): what would a two-person team starting today with agents build
  to take your users, what would it not build, and which pain would it remove?

### 5. Design the checks first

Before feature code, specify for this project, with real commands, files, flags or metrics:

1. Definition of good: what separates a shippable result from plausible slop.
2. Automated check: tests, evals, types, contract tests, visual diffs or budgets that
   reject bad output without line-by-line review.
3. Safe exposure: preview, feature flag, staged rollout, instant rollback or kill switch.
4. Real signal: the metric that decides keep or kill, the success threshold and kill date
   if experimental, and the health signals: revert rate (the slop signal), time from
   evidence to decision, share of experiments killed on time.

Name every missing check that must exist before the main build.

### 6. Run it here, or hand it off

Without `--prompt`, the run stays in this session. State the goal at the target rung as
the whole outcome, the guardrails (what must not break, flag or rollback, success threshold
and kill date if experimental, the irreversible actions that wait for the user's approval)
and the definition of done as a checklist of objective evidence: tests, screenshots,
benchmarks, telemetry. Then offer in one line to run it, starting with the missing checks,
or to adjust the rung or constraints first. Run it only after the user confirms, under
[Run rules](#run-rules). In an unattended session, run it at once and leave the
irreversible actions undone.

With `--prompt`, read [handoff.md](handoff.md) and write the prompt it describes instead.

## Run rules

- First build the missing checks and sandboxes, or confirm them green, before shipping.
- Keep the done checklist up to date as items pass.
- Persistence: do not end on a summary that announces the next step, an offer to wait, or
  a milestone report; work through ordinary errors; stop when no step can advance without
  the user's input or a blocker is deliberate.
- The wall: after working through ordinary obstacles, if a part can pass only by
  weakening, skipping, editing or re-baselining a check, or by hard-coding results, leave
  it unshipped, log it to `IMPOSSIBLE.md` as in [Log mode](#log-mode), and continue with
  the rest.
- Final report: when you assumed answers, its first lines are those assumptions, ahead of
  the result. Then each done criterion with its evidence, every change outside the goal,
  what remains, and last the access or information you lacked to do the work without the
  user (a credential, a log, a dashboard, a decision), each with what it would have allowed,
  or that nothing was missing.

## Log mode

Diagnose the failure as one cause:

- `underspecified`: the goal or the definition of good was vague, so the agent guessed.
- `missing-check`: the agent had no runnable check, sandbox or feedback loop.
- `model-ceiling`: goal and check were clear, and the model could not clear the bar.

Create `IMPOSSIBLE.md` at the repo root if missing, then append:

```markdown
## <YYYY-MM-DD> <task>

- Status: OPEN | SOLVED
- Cause: underspecified | missing-check | model-ceiling
- Model / harness: <if known>
- Goal:
- Prompt: <exact or condensed>
- Context: <commit, key files, environment>
- Failing check: <command or criterion, and the observed result>
- Next time: <better input, tighter spec, or check to add>
```

Give the path written, and whether the fastest fix is the spec or check now, or the next
model.

## Rerun mode

1. Read `IMPOSSIBLE.md`. If it does not exist, say so in one line.
2. List the `OPEN` entries, or take the one named.
3. From its cause and "Next time", sharpen the prompt, the check, or both. Show the rerun
   prompt and wait for confirmation.
4. After the run: on a pass, set `SOLVED` and add the date, the model and what unlocked it.
   On a fail, add a dated note with the model and how the result differed from the last
   attempt.
