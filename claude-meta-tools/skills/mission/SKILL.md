---
name: mission
description: Agree with the user on what a piece of work must achieve and what will prove it, in plan mode, then carry it out once approved. Use when the user asks for a mission, wants the open questions settled before the work starts, or wants a mission to paste in another session or reviewed.
argument-hint: "[--prompt | --review] [request or draft]"
---

# Mission

<input>$ARGUMENTS</input>

A mission says what will be true when the work is done, why it matters and what will prove it.
The method stays with whoever does the work. With no request above, take it from the conversation.

## Settle it, then do it

1. Call `EnterPlanMode`, unless plan mode is already on. In a session where it leaves your edits
   unblocked, hold them until the user approves.
2. Look up what the files can tell you. Ask the user what only they know and what would change
   the outcome, its proof or its limits, until no such question is left. Decide the rest yourself.
3. Write the mission as the plan, and present it for approval. It replaces the outline plan mode
   suggests: no approach, no steps, no list of files to modify, since an approved step gets
   followed even after the work shows a better way.
4. The approval is the user's go-ahead for the whole mission and ends any earlier "not yet". Carry
   it out here until its proof has been seen.

## What it holds

Lead with the outcome and why it matters to the user. Group by outcome, even when the request
came as phases. The user approves it from one screen: about 300 words, a line per point, nothing
said twice.

Carry what the files won't tell: the user's decisions with their reasons, the options they ruled
out and why, the facts that took time to establish, what is still open. A preference stays a
preference. What you chose yourself stands apart, for the user to correct: neither that nor an
open point is ever presented as their decision.

For each outcome, name the proof, on the finished work, that a plausible shortcut would fail.
Zero duplicates could mean an empty import: the distinct records must be there too. A check
weakened to pass proves nothing. When a wrong result would be costly, a fresh agent judges the
proof against the mission.

Set the limits: every requested case is covered, and anything beyond is listed, not done. Say
what must not change and which actions wait for the user. Never invent a feature, a threshold or
a permission. Check each file you name, and leave out private data.

The work ends when every outcome is proven, or when nothing authorized can advance. An ordinary
setback is worked through, a deliberate access boundary is reported, and a progress report is
not an end. The last message gives the results seen, what is blocked and what needs the user's
judgment.

## For another reader

- `--prompt`, or a mission to paste elsewhere: skip plan mode. Ask first what would change the
  outcome. Then answer with the mission alone, in the user's first person and language, for a
  reader who has none of this conversation. Do not start the work.
- A subagent, when the user wants one to do the work: the approved mission is the prompt you launch
  it with, in your own voice, the user's decisions attributed to the user. It can ask nobody, so
  say what to do about each open point, what it may change and what to return.
- `--review`: give only the gaps that matter, each with the smallest correction, or say there are
  none. Do not rewrite the draft.
