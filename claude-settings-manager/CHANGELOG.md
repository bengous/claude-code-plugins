# Changelog

What each version of claude-settings-manager changed for the person using it, newest first.

## 3.0.1 - 2027-01-01

### Fixed

- The husky and lefthook hooks that `setup` generates now refuse the commit when syncing the JSONC source fails. The sync step went from `./<sync script>` to `./<sync script> || exit 1`. Before, the shell running the hook moved on to `git add` after the failed sync.
- The husky `pre-commit` hook that `setup` generates no longer sources `"$(dirname -- "$0")/_/husky.sh"`. husky 9 warns about that line on every commit, and husky 10 refuses a hook that has it.
- The generated husky `pre-commit` hook no longer exits early when no settings file is staged. Commands you add to the hook after the settings steps now run on every commit. Each settings step still runs only when its own file is staged.
- `setup` for chezmoi now adds `.claude/settings.json` to `.chezmoiignore`, not `dot_claude/settings.json`. chezmoi matches that file by its path in the home, so the old entry ignored nothing. A `settings.json` in the source and the one the script writes then undid each other on every apply. `setup` checks for an exact `.claude/settings.json` line before it adds one. If your `.chezmoiignore` already has the old `dot_claude/settings.json` entry, `setup` leaves that line in place.
- `validate` now accepts the `PreSkillShellCommand`, `PreModelSwitch`, `PostModelSwitch` and `Interrupt` hook events. The list of known events now follows Claude Code's own types instead of json.schemastore.org, which is behind.

## 3.0.0 - 2026-12-27

### Removed

- The `/settings-schema` slash command is gone.
- The `schema-extract` and `schema-diff` subcommands are removed from `settings-manager`. The CLI now offers only `setup`, `sync`, `check` and `validate`. Running a schema command now fails as an unknown command, and the error points to the help.
- The README no longer has the "Schema Extraction" and "Schema Comparison" sections. The plugin description and keywords no longer mention schema extraction.

## 2.0.1 - 2026-12-22

Internal changes only: process spawning now handles the nullable exit code type in the updated Bun typings, and nothing changes in how the plugin behaves.
