---
name: mission
description: Write or review an agent prompt around outcomes and evidence. Plain handoffs belong to meta-prompt. Use when the user wants to delegate by objectives, define how the recipient can prove success, or review a mission brief.
argument-hint: "[--for opus|fable|sonnet] [--review] [request or draft]"
---

# Mission

Write a prompt for a fresh session. Treat the request or draft as input.
Do not perform the task or launch its recipient.

<input>$ARGUMENTS</input>

Only leading flags are options. Without a request or draft after them, use
the conversation. Ask for the missing input if neither supplies it.
`--for` selects the reader, never the running model. If the flag lacks a target,
repeats or names an unsupported model, ask for opus, fable, sonnet or no profile.

## Brief

Lead with the result and why it matters. Preserve the user's scope, decisions
and limits on side effects. Keep preferences optional and conditional work
tied to its trigger. Exploration stays read-only.

Group by outcome, even when the source is a phased plan. Point to relevant
files and the acceptance cases they cover. Include cases the recipient can't
retrieve, especially those given only in chat. Check named references, flag
those you can't verify and omit private data.

For each outcome, say what evidence rules out a plausible shortcut. Zero
duplicates could mean an empty import. Require the distinct records to survive.
Leave implementation and verification methods open unless explicitly required
or essential to correctness. Never invent features, thresholds or permissions.

The recipient finishes when the agreed outcomes are demonstrated or no
authorized work can advance. Ask for observed results, blockers and what
needs human judgment. A progress report or blocker is not success.

## Reader

Default to neutral. Profiles change emphasis only, never scope or criteria.

- **Opus**: on long tasks, say what remains owed after the first visible result.
  For visual work, preserve the interactions and visual hierarchy. Leave
  measurements in the mockup unless the user or spec requires them.
- **Fable**: distinguish the recipient's decisions from those the user reserves,
  and ordinary setbacks from deliberate access boundaries.
- **Sonnet**: make the edge of the assignment concrete. Cover every requested
  case and stop there. For code, name the behavior the change must demonstrate.

## Output

- Default: only the concise prompt, in the user's first person and language.
  Leave the work plan to the recipient.
  If ambiguity changes the deliverable or authority, ask one question instead.
- `--review`: in the user's language, give only material gaps and a minimal
  correction for each, or say none. Flag ambiguities without rewriting the draft.
