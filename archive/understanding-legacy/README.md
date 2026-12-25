# understanding-legacy (archived)

A command of the `understanding` plugin, retired when `/understanding:explain` took over its job.
Archived rather than deleted so the prompt stays readable.

## Contents

```
commands/
  explain-workflow.md   # traced a command, a skill or an agent, step by step, as ASCII diagrams
```

## Why archived

The user had to know which of two commands explained what. `/explain` now covers both: it traces the
topic when the question is what happens as it runs, and keeps its short form otherwise. The trace
kept what the reader uses, the path drawn once and numbered steps with their `file:line`, in 20 lines
of instructions instead of 180: the fixed report template and the drawing lessons are gone.

## What replaces it

`/understanding:explain <command, skill, agent, script or plan>`.

`/understanding:recap` left at the same time and is not here: its text is now the body of
`/understanding:didnt-read`, where `/didnt-read all` gives its three layers. Claude Code has its own
`/recap`, a one-line summary of the session
([Commands](https://code.claude.com/docs/en/commands)).
