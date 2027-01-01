# Changelog

What each version of claude-settings-manager changed for the person using it, newest first.

## 3.0.1 - 2027-01-01

### Fixed

- `validate` now accepts the hook events `PreSkillShellCommand`, `PreModelSwitch`, `PostModelSwitch` and `Interrupt`. Before, it reported them as unknown hook events.
- The pre-commit steps that `setup` generates for husky and lefthook now run `./<sync script> || exit 1`, where they ran `./<sync script>`. A settings source that fails to sync, such as one with broken JSONC, now stops the commit. Before, `git add` of the target still ran.
- The husky pre-commit hook that `setup` generates no longer loads `_/husky.sh`, which husky 9 warns about on every commit and husky 10 refuses.
- The husky pre-commit hook no longer exits early when no settings file is staged, so commands you add after the settings steps still run on every commit.
- `setup` for chezmoi now adds `.claude/settings.json` to `.chezmoiignore`, where it added `dot_claude/settings.json`. chezmoi matches paths in the home directory, so the old entry ignored nothing. A `settings.json` in the source and the one the `run_onchange_` script writes then undid each other on every apply. `setup` now checks for an existing entry by exact line, not by substring.

## 3.0.0 - 2026-12-27

### Removed

- The `/settings-schema` slash command is gone.
- The `schema-extract` and `schema-diff` subcommands are removed from `settings-manager`. The CLI now offers only `setup`, `sync`, `check` and `validate`. Running a schema command now fails as an unknown command, and the error points to the help.
- The README no longer has the "Schema Extraction" and "Schema Comparison" sections. The plugin description and keywords no longer mention schema extraction.

## 2.0.1 - 2026-12-22

Internal changes only: process spawning now handles the nullable exit code type in the updated Bun typings, and nothing changes in how the plugin behaves.
