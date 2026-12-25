# agents-bridge-legacy (archived)

A skill of the `agents-bridge` plugin, retired. Archived rather than deleted so its prompt stays
readable.

## Contents

```
skills/adversarial-review/
  SKILL.md    # ran Codex read-only on the uncommitted work or on a branch, and relayed its verdict
  prompt.md   # what Codex was told to look for, and the SHIP or NO-SHIP format it answered in
```

## Why archived

OpenAI publishes a Claude Code plugin with the same command, kept in step with Codex.

## What replaces it

- `/codex:adversarial-review`, from OpenAI's
  [`codex-plugin-cc`](https://github.com/openai/codex-plugin-cc): `--base <ref>`, focus text, and a
  run in the background.
- Without that plugin, `/agents-bridge:codex` with its `audit` role and the diff named in the prompt.
- Claude Code's own `/code-review`, when the reviewer need not be another model.
