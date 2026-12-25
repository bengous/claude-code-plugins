# Understanding Plugin

Understand a topic, a bug, a Claude Code workflow, or the last reply: minimal explanations,
root-cause diagnosis, execution traces, layered recaps.

`/explain` and `/troubleshoot` moved from software-craft 1.1.0 (originally claude-meta-tools).

## Commands

### `/explain`

Explain a concept, a piece of code, or what happens when something runs, in the minimum that makes
it understood. It cites `file:line` when the topic touches the codebase and verifies contested or
precise claims with the research tools. The topic decides the shape:

- what it is, or why it is so: prose, with at most one sketch, only when it shows a mechanism prose
  can't hold;
- what happens when it runs (a command, a skill, an agent, a hook, a script, a plan that describes
  one): a trace, followed into each file it hands over to, as one sketch and numbered steps.

```bash
/explain event loop starvation in Node
/explain git:commit                      # a trace: what runs, step by step
/explain plans/release-pipeline.md
```

The trace was `/explain-workflow` until the two merged
([its last text](../archive/understanding-legacy/)).

### `/troubleshoot`

Diagnose the root cause of a bug or issue — investigation only, no code changes.
Reads code and git history, traces data flow, optionally adds labeled debug
statements, then reports Root Cause / Evidence / Context / Next Steps.

```bash
/troubleshoot login form silently drops the session cookie
```

### `/didnt-read`

Re-explain the last reply from zero, for a user who did not read it, in layers that each stand
alone: the decision waiting for the user and what changed in the world; the shape of what happened,
as one pseudocode, call tree, Mermaid diagram, table or short argument; the numbered steps, each
with what checked it. Read-only and user-invoked only.

```bash
/didnt-read                 # layers 1 and 3; also: steps
/didnt-read all             # the three layers; also: decisions, diagram
/didnt-read why did the push fail?
```

It took over `/recap`, a name Claude Code now gives to its own one-line summary of the session.

Known gaps: the model sometimes shortens a quoted command or inlines a constant in the diagram.
Not worth a rule unless it misleads a decision.

## Skills

### `/understanding:show`

Show the point at hand as the smallest view that makes it clear: a text sketch in a code block
(call tree, file tree, `diff` of a shape), a widget drawn in the conversation, or a published
artifact. Two widget shapes are described for long sessions: a **status board** (where the work
stands, what waits on you) and a **request card** (what an approval changes, what it can reach,
whether it can be undone).

```bash
/understanding:show where the migration stands
/understanding:show what approving this change can reach
/understanding:show                     # the point at hand
```

Claude also invokes it on its own, when you ask to see something or when an approval would take
paragraphs to explain. `/explain` keeps its own rule: a sketch for a trace, none by default elsewhere.

The widget needs the two tools of the Claude desktop app's `visualize` server, `read_me` and
`show_widget`. Claude Code does not carry them itself, the app that hosts the session adds them:

| Session | `visualize` tools | Checked |
|---|---|---|
| Desktop app, Code tab, local session | yes | seen in a session, when the skill was asked for |
| Terminal | no | Claude Code 2.1.354, interactive: `/mcp` answers `No MCP servers loaded` in an empty configuration |
| Cloud session | no | Claude Code 2.1.346, a session opened from the desktop app: absent from its list of tools |

Without them the same content comes as text. A page is published only when you ask for one;
when text cannot carry the point, Claude offers it.

The idea of the smallest view, and of sketching code as trees and diffs, comes from Dex Horthy's
[`show-me`](https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md).

## License

MIT

## Author

Augustin BENGOLEA <bengous@protonmail.com>
