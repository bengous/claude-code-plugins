# Claude Meta-Tools Plugin

Meta tooling for Claude Code: write prompts that prompt better, and the `/verify` that checks
what they produced, and keep AI slop out of the product UI Claude builds.

5.0.0 focused this plugin on prompts: instruction-file maintenance, research and
fact-checking left it for two plugins [since retired](../archive/), `/explain` and
`/troubleshoot` for [understanding](../understanding/). 6.0.0 narrowed it to `/meta-prompt`: `/explain-workflow`
moved to [understanding](../understanding/), `/prompt-health` is covered by the native
`/claude-api prompt-audit`, `/prompt-coach` and `/dump-system-prompt` were dropped (the npm
package ships a native binary since Claude Code 2.1.113, so there is no `cli.js` to parse).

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

Go past what you would have thought to ask. A model's first idea is everybody's, and what a
conversation already said pulls the next ideas back to it. So the ideas come from an agent that
gets your want without the conversation, asked three times, each time forbidding the ideas it
already has. This session then tries them on your real files and brings you one, short enough to
read in ten seconds. Say it leaves you cold and the next one comes; say what you like in it and
the search goes on from there. It asks one question at a time, as long as an answer would change
the plan, and builds nothing before you say go.

```bash
/ambition add an index to the orders query
/ambition               # no arguments: the last thing you said you wanted in this session
/ambition --prompt add an index to the orders query   # end on a prompt for another agent
```

The report of a run ends with the access or information it lacked to do the work without you,
and a part that could pass only by weakening a check is left out and logged in
`IMPOSSIBLE.md`. With no user in the session (`claude -p`), nobody can take an idea: it builds
what was asked on the answers it would bet on, leaves the irreversible actions undone, opens its
report on what it assumed and ends it on the idea it would have brought. User-invoked only,
since it widens scope on purpose.

The search is a [dynamic workflow](https://code.claude.com/docs/en/workflows) of its own, which
you can watch or stop in `/workflows`. Run alone, it returns the ideas untried:

```bash
/claude-meta-tools:far-ideas I would like to learn Spanish this year
```

It asks the `stranger` agent, which holds no tool and loads no instruction file. In a git
repository, Claude Code also gives it the branch, the status and the last commit titles, which it
is told to leave out. Each search is three Opus calls on your usage, whatever model the session
runs on. In auto mode you approve the first workflow alone; in manual mode, a second search in the
same conversation asks again.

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
