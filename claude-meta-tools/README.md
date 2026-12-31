# Claude Meta-Tools Plugin

Meta tooling for Claude Code: agree with Claude on what the work must achieve, write the `/verify`
that checks what it produced, turn the rules it keeps missing into checks, and keep AI slop out of
the product UI it builds.

5.0.0 focused this plugin on prompts: instruction-file maintenance, research and
fact-checking left it for two plugins [since retired](../archive/), `/explain` and
`/troubleshoot` for [understanding](../understanding/). 6.0.0 narrowed it to `/meta-prompt`: `/explain-workflow`
moved to [understanding](../understanding/), `/prompt-health` is covered by the native
`/claude-api prompt-audit`, `/prompt-coach` and `/dump-system-prompt` were dropped (the npm
package ships a native binary since Claude Code 2.1.113, so there is no `cli.js` to parse).

## Skills

### `/mission`

Agree on what the work must achieve before it starts, then have it done. Claude enters
[plan mode](https://code.claude.com/docs/en/permission-modes#analyze-before-you-edit-with-plan-mode),
asks you what only you know and what would change the result, and presents a mission instead of a
list of steps: the outcome and why it matters, the proof a shortcut would fail, your decisions with
their reasons, what you ruled out, its own choices for you to correct, the limits. You approve it on
Claude Code's own screen, and the same session does the work until the proof has been seen.

```bash
/mission replaying an export must not create duplicate customers
/mission                # no arguments: the work discussed in this session
/mission --prompt       # the mission as a prompt to paste in another session, nothing started
/mission --review <draft>   # the gaps of a mission you wrote, each with its smallest correction
```

Say you want a subagent to do the work, and the approved mission becomes the prompt it gets: a
subagent cannot enter plan mode or ask you anything, so your questions are settled before it starts.

Plan mode blocks Claude's edits until you approve. Where `/plan` opens
[a sidebar](https://code.claude.com/docs/en/permission-modes#plan-in-a-sidebar) instead, nothing
blocks them: the skill still tells Claude to wait for your approval.

Up to 10.0.0 this skill only wrote a prompt, with a `--for` profile per model. The profiles are gone,
and so is `/meta-prompt`, the other way to write a prompt: it is
[archived](../archive/claude-meta-tools-legacy/), and `/mission` carries what it carried. What a
mission asks for as proof follows
[Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/) and
[How the Claude Code team thinks about verification](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/).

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

### `/shift-left`

A rule in `CLAUDE.md` is a request: nothing happens when it is missed. `/shift-left` finds the ones
a check could refuse instead, and leaves the others alone. It commits a breach of each rule in a
throwaway clone, so a rule that only claims to be enforced shows. Then it asks you about the few
worth a check, one at a time, with a real breach and what the check would cost: a rule you do not
pick stays text. A check is built once it has refused a real breach, at commit and by the command
your CI runs. Another agent, which knows nothing of how it was built, then tries to get past it and
to have it refuse sound work. Last, the rule leaves the text.

```text
/shift-left                                  # every written rule of the repository
/shift-left AGENTS.md                        # one file
/shift-left never edit a merged migration    # one rule
Fix this and shift left.                     # after you corrected Claude: that mistake alone
```

Expect most rules to stay text. On this repository, about sixty rules gave three worth asking
about; sorting them took 25 minutes and roughly 300,000 tokens. The sort alone changes nothing, and
it is where the skill stops when no one is there to answer.

Its neighbours: the bundled
[`/doctor prompt-audit`](https://code.claude.com/docs/en/memory#audit-your-instruction-files) finds
instructions that are outdated or contradict each other, and writes no check.
[`/code-quality:correct`](../code-quality/) starts from one mistake and knows more about oxlint,
strict TypeScript and Bun tests. `/verify-creator`, above, checks what people meet in the product,
not how its code is written.

The name is the advice Lauren Tan gave on 20 December 2026, "whenever you find yourself correcting
your agent, tell it to 'shift left'"
([post](https://x.com/poteto/status/2134680206749352047)). Going from the design down to the text,
and proving a check on a real past mistake, come from the `correct` skill of her
[pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT). Keeping the enforced set small
is the advice of Claude Code's
[best practices](https://code.claude.com/docs/en/best-practices#enforce-the-rules-that-cant-have-exceptions).

## License

Apache-2.0

## Author

Augustin BENGOLEA <bengous@protonmail.com>
