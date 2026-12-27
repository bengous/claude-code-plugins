# Code Quality Plugin

Turn a mistake that must not come back into a control that fails on it.

## Skill: `correct`

```bash
/code-quality:correct                 # the mistake the session just corrected
/code-quality:correct <mistake, commit or review finding>
```

The skill tries architecture, types, a lint whose error names the fix, a test, then a hook, and
writes an instruction only for a judgment call; each control is proven red on the past error and
keeps it as a fixture. It also starts on its own when you say a mistake must not happen again. The
idea comes from the `correct` skill of
[pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Lauren Tan), rewritten for oxlint,
strict TypeScript, Bun tests and Claude Code hooks.

## What left this plugin

- `clean-comments` is its own plugin since 2.0.0: [clean-comments](../clean-comments/).
- `clean-pr-comments`, `lint-audit` and `verify-no-regressions` are in
  [the archive](../archive/code-quality-legacy/), with what replaces each.

## Installation

This plugin is part of the `bengous-plugins` marketplace.

Add to `.claude/settings.json`:
```json
{
  "enabledPlugins": { "code-quality@bengous-plugins": true }
}
```

Or install via command:
```bash
/plugin install code-quality@bengous-plugins
```

## License

MIT
