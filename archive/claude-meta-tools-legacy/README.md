# claude-meta-tools-legacy (archived)

A skill of the `claude-meta-tools` plugin, retired when `/claude-meta-tools:mission` took over its job.
Archived rather than deleted so the prompt stays readable.

## Contents

```
skills/
  meta-prompt/SKILL.md   # wrote the prompt another Claude would act on, from a conversation
```

## Why archived

The user had to know which of two skills wrote which prompt: `meta-prompt` carried an intent with its
open questions, `mission` an assignment with its proof. A prompt worth handing over needs both.

## What replaces it

`/claude-meta-tools:mission`. It keeps what `meta-prompt` was for: the decisions with the reasons the
user gave, the options they ruled out, the points still open, none of them passed off as decided. It
settles the open points first, in Claude Code's plan mode, and does the work once the user approves.
`/claude-meta-tools:mission --prompt` gives the prompt to paste in another session.
