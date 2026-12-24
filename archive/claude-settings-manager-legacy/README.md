# claude-settings-manager-legacy (archived)

A command of the `claude-settings-manager` plugin and the two commands of its script, retired
because what they read no longer exists. Archived rather than deleted so the code stays readable; it
imports the plugin's `lib/` and does not run from here.

## Contents

```
commands/
  settings-schema.md   # /settings-schema: listed Claude Code's settings, or compared two versions
lib/
  schema.ts            # settings-manager schema-extract and schema-diff
```

## Why archived

Both read the `.describe()` strings of `cli.js`, the bundle of Claude Code's npm package. The package
has shipped a native binary and no `cli.js` since Claude Code 2.1.113, so `schema-extract` answers
`Error: Failed to download package` for every later version, and `schema-diff` compares nothing.

## What replaces it

- The settings and what each one does:
  [Settings reference](https://code.claude.com/docs/en/settings-reference).
- Completion and checks in an editor: the `$schema` line that `/settings-setup` writes, which points
  at [schemastore.org](https://json.schemastore.org/claude-code-settings.json).
- What a new version changed: the
  [changelog](https://code.claude.com/docs/en/changelog).

`~/.cache/claude-settings-manager/`, where the script kept each extraction, can be deleted.
