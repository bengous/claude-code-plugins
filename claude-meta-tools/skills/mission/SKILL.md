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

Lead with the result and why it matters. Preserve the user's scope, decisions,
preferences and limits on side effects. Exploration stays read-only. Point to
the files the recipient needs and what each establishes. Check named references
you can read, mark unverified ones in place and omit private data.

Pair each independent outcome with observable evidence. Reuse supplied
acceptance cases. Derive missing checks from the requested behavior without
inventing features, thresholds or permissions. Say what needs human judgment.

- Could a shortcut pass while the problem survives? An import that drops every
  row creates no duplicates. Require the distinct records to survive too.
- Could a sound solution fail only for taking another route? Leave the method
  open unless the user or a real dependency requires it.

An interim report leaves the mission open. The recipient finishes when the
outcomes are demonstrated or no authorized work can advance. Ask for observed
results and unresolved blockers. A blocker is not a success.

## Reader

Default to a neutral brief. Emphasize only what applies to the selected reader.
Keep scope and acceptance criteria identical across profiles.

- **Opus**: on long tasks, say what remains owed after the first visible result.
  For visual work, carry over concrete design cues.
- **Fable**: distinguish the recipient's decisions from those the user reserves,
  and ordinary setbacks from deliberate access boundaries.
- **Sonnet**: make the edge of the assignment concrete. Cover every requested
  case and stop there. For code, name the behavior the change must demonstrate.

## Output

Use the user's language.

- Default: return only the paste-ready prompt in the user's first person. Group
  complex work by outcome, without a work plan. Keep simple requests short.
  If ambiguity changes the deliverable or authority, ask one question instead.
- `--review`: return only material gaps and a minimal correction for each, or
  say none. Flag ambiguities here instead of rewriting or executing the draft.
