# Claude Meta-Tools Plugin

Meta tooling for Claude Code: write prompts that prompt better, and the `/verify` that checks
what they produced, and keep AI slop out of the product UI Claude builds.

5.0.0 focused this plugin on prompts: instruction-file maintenance, research and
fact-checking left it for two plugins [since retired](../archive/), `/explain` and
`/troubleshoot` for [understanding](../understanding/). 6.0.0 narrowed it to `/meta-prompt`: `/explain-workflow`
moved to [understanding](../understanding/), `/prompt-health` is covered by the native
`/claude-api prompt-audit`, `/prompt-coach` and `/dump-system-prompt` were dropped (the npm
package ships a native binary since Claude Code 2.1.113, so there is no `cli.js` to parse).
The release after 7.1.0 replaced `/ambition`'s three directions (altitude, depth, range) with
the 2x–100x ladder: the checks to build first, and the prompt that runs the scaled task.
The release after 8.0.0 runs the scaled task in the current session by default; `--prompt` writes
the prompt.

## Skills

### `/meta-prompt`

Write the prompt another Claude will act on, from a rough request or the preceding
conversation, carrying the user's intent at the user's level of certainty. Decisions and
ruled-out options travel with their reasons, open points stay open for the reader to raise,
references are verified against the repo and pointed to rather than copied, and nothing the
reader loads by itself is repeated. The prompt is prose in the order the reader uses it,
with no field labels. For the user to paste, it is the user's own first-person message and
the whole response; for a subagent, it is the input of the Agent call.

```bash
/meta-prompt add rate limiting to the API gateway
/meta-prompt            # no arguments: hand off the task discussed in this session
```

### `/mission`

Give a fresh agent the outcome, the evidence that would prove it, and room to
choose the approach. Omit the task to use the conversation.

```text
/claude-meta-tools:mission
/claude-meta-tools:mission --for opus Make interrupted imports resumable
/claude-meta-tools:mission --review Check the draft above
```

`--for opus|fable|sonnet` tailors the wording without switching models. Omit
it for a neutral prompt. `--review` alone or with a profile returns only gaps
and suggested corrections. Neither mode performs the task.

The profiles follow Anthropic's guidance on [finishing long tasks with Opus](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5),
[ownership with Fable](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2)
and [scope with Sonnet](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5).
The checks follow [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/)
and [How the Claude Code team thinks about verification](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/).

### `/ambition`

Scale a task, plan, roadmap or backlog to 10x–100x, only as fast as its checks can follow.
It reads what it can find by itself, then asks at most three questions, each with a
recommended answer, and only when the answer would change the plan; a clear request gets
none. It places the request on a 2x / 5x / 10x / 100x ladder, divides the estimate by about
thirty to sort the blockers into real, inherited and missing checks, picks a play (end-to-end
by default), names the checks to build first, then offers to run it in the current session,
and runs nothing until the user confirms. The final report ends with the access or
information it lacked to do the work without the user.

`--prompt` asks the same questions, then writes the prompt that runs the task, for an agent
that has not seen the session. A question you decline takes the recommended answer, and the
run still waits for your confirmation. In a session with no user, a scheduled task or
`claude -p`, it takes its recommended answers, runs without confirmation, leaves the
irreversible actions undone and opens its report with those assumptions. `log` records a run
that failed its checks in `IMPOSSIBLE.md` with its cause; `rerun` re-tests an open entry.
User-invoked only, since it widens scope on purpose.

```bash
/ambition add an index to the orders query
/ambition               # no arguments: the task discussed in this session
/ambition --prompt add an index to the orders query   # write the prompt for another agent
/ambition log           # record a failed run in IMPOSSIBLE.md
/ambition rerun         # list the open IMPOSSIBLE.md entries and re-test one
```

### `/deslop-ui`

One test for the screens people work in, what could the user no longer do or decide without this
element, and the four reflexes that produce slop: filling, decorating, narrating, stopping at the
happy path. Asked to clean a screen up, Claude fixes style, copy and layout, and asks before it
removes data or a control. Asked to build or change one, it holds its own work to the test and
names the slop around it without touching it. User-invoked only. Not meant for a landing page,
whose job is a visual identity.

```bash
/deslop-ui src/pages/billing.tsx
/deslop-ui add an invite form to the members page
/deslop-ui              # no arguments: the screen discussed in this session
```

### `/verify-creator`

Write the `/verify` of a product, so that an agent's "it's done" can be believed without
retesting. It proposes the goal in one sentence and waits for your answer, plays the product
in a throwaway copy, keeps only the traps it saw red on a real past bug, then hands two or
three of those bugs and one sound change to agents that know nothing: each has to reach the
right verdict with the skill alone.

```text
/claude-meta-tools:verify-creator             # the repository's product: writes /verify
/claude-meta-tools:verify-creator apps/web    # one app of a monorepo: writes /verify-web
```

Run it again on a product that has one: it keeps the goal, replays each command and each
trap, and changes only what is false.

Claude Code ships two neighbours. `/run-skill-generator` records how to launch and drive an
app, and the bundled `/verify` can record the recipe that worked for it: this skill builds on
the first and adds what neither does, a goal you agreed to, traps from the product's own
history and the trial on real bugs. See
[Run and verify your app](https://code.claude.com/docs/en/skills#run-and-verify-your-app).

## Which brief

Choose by what crosses to the other agent, not by the model or harness that receives it.

| What crosses | Skill |
|---|---|
| An intent, with the questions the user left open | `/meta-prompt` |
| An assignment with verifiable outcomes and freedom of method | `/mission` |
| An outcome with no open question, for a `/goal` evaluator to judge | none: write the [condition](https://code.claude.com/docs/en/goal#write-an-effective-condition) itself |
| The state of a session, to continue it elsewhere | a handoff skill; this plugin ships none |

For a native `/goal` run, `/meta-prompt` writes the context to send before the
condition. `/mission` is a standalone message for the agent.

## License

Apache-2.0

## Author

Augustin BENGOLEA <bengous@protonmail.com>
