# code-quality-legacy (archived)

Two commands and a skill of the `code-quality` plugin, retired because each now has a better
equivalent. Archived rather than deleted so the prompts stay readable.

## Contents

```
commands/
  clean-pr-comments.md            # sorted the comments of a pull request: rename, keep or remove
  lint-audit.md                   # researched a Biome or ESLint rule, then planned the fixes
skills/
  verify-no-regressions/SKILL.md  # reviewed a change with parallel agents while the tests ran
```

## Why archived

- **`clean-pr-comments`** did part of what the [clean-comments](../../clean-comments/) plugin does. That
  plugin came out of this one in 2.0.0, and also finds the comments that lie.
- **`lint-audit`** ran Biome, trying one rule group after the other. This repository lints with
  oxlint, for which it had no step.
- **`verify-no-regressions`** had a prompt of its own for what Claude Code now ships.

## What replaces it

| Retired | Use |
|---|---|
| `/code-quality:clean-pr-comments <pr>` | check the pull request out, then `/clean-comments:clean-comments` |
| `/code-quality:lint-audit <rule>` | nothing here: ask Claude about the rule, with `biome explain <rule>` for its documentation |
| `/verify-no-regressions` | [`/code-review`](https://code.claude.com/docs/en/code-review-local) for the diff, `/verify` for the app itself ([Commands](https://code.claude.com/docs/en/commands)) |
