---
name: show
description: "Show the point at hand as the smallest view that makes it clear: a text sketch, a widget drawn in the conversation, or a published page. Use when the user asks to see, show, draw or visualize something, asks where the work stands, or must approve something whose effects would take paragraphs to explain."
argument-hint: "<topic, or nothing for the point at hand>"
---

# Show

Show: $ARGUMENTS

With no topic, show the point at hand: what the last exchange left hardest to picture.

Read what the view will state before you draw it: the code, the plan, the command output. A view is believed faster than a sentence, so a box, a state or a number nobody checked does more harm in it.

## Pick the view

Take the first one that makes the point clear. A user who typed the command or asked to see something always gets a view, a text sketch at least. When you opened this skill on your own and a sentence does it, write the sentence and draw nothing.

| View | Fits | Needs |
|---|---|---|
| **Text sketch**, in a code block | The shape of code or files. The reader can copy it and search the names in it | Nothing |
| **Inline widget**, drawn in the conversation | What position, colour or size says better than lines of text: where a plan stands, what an approval reaches, a flow with branches, options side by side, numbers | A widget tool |
| **Artifact**, a page at its own URL | What the reader will reopen, share or watch change, or what is too big for the conversation | An artifact tool, and a user who asked for a page |

One view per point. The explanation goes in the reply, beside the view: the widget holds names, states and numbers, never paragraphs, and the reply does not list again what the view shows.

## Text sketch

Match the sketch to the topic, with the names the code uses:

- logic: pseudocode
- who calls what: a call tree
- a user interface: a component tree, with the props or the state that matter
- files: a file tree, each line that matters commented
- a change to any of these: the same shape as a `diff` block, when the reader already knows what surrounds it

Keep the lines the point needs, under 80 columns.

## Inline widget

The Claude desktop app draws one with two tools of its `visualize` server, `mcp__visualize__read_me` and `mcp__visualize__show_widget`. Another app can offer its own tool that draws in the conversation: follow that tool's description instead.

1. Look for the tool among those this session lists, the deferred ones included: load a deferred one before calling it. When none is listed, go to [No widget tool](#no-widget-tool) without calling or searching for one.
2. Before the first widget of the conversation, call `read_me` with the modules the widget needs. It returns the design rules: colours, width, what the frame allows. They win over anything here.
3. Call `show_widget`.
4. Write the explanation in the reply.

Two shapes carry most of a long session:

**Status board**, for where the work stands.

- Each item of the plan is a chip, coloured by its state: done, in progress, waiting, failed. The state is also written or marked, since colour alone is lost on some readers.
- Under the chips, one row per piece of work in progress: its steps in order, the current one marked.
- Last, what waits on the user, or that nothing does.
- Done means checked. An item nobody checked has its own state.

**Request card**, for what you ask the user to do or approve.

- The action, in one line, on its exact object: this branch, this table, this file.
- What it changes: before, then after.
- What it can reach: files, data, people, money, a running service. Then whether it can be undone, and how.
- What happens if they say no.
- What you recommend, and what you have not checked.

The card informs, it does not collect the answer: ask the question in the reply, or with the session's question tool.

## No widget tool

A terminal session has none. The same content goes in text, at once and without an apology for the missing tool:

- status board: a list or a table, one line per item, its state first as a word or a mark, then the steps of what is in progress
- request card: a table, one row per line of the card
- flow: an indented or ASCII sketch; a Mermaid block only where this conversation is known to draw it, since a terminal shows its source
- options side by side: a table

When text cannot carry the point, give the closest sketch and offer a page in one line.

## Artifact

Publishing puts the page on claude.ai, private to the user until they share it. Publish, or update a published page, only when the user asked for it. Otherwise offer it in one line and go on without it. Keep credentials and personal data off the page.

With no artifact tool, and only when the user wants a page: write one self-contained HTML file outside the repository and give its path.
