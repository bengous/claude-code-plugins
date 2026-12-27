# Changelog

What each version of claude-settings-manager changed for the person using it, newest first.

## 3.0.0 - 2026-12-27

### Removed

- The `/settings-schema` slash command is gone.
- The `schema-extract` and `schema-diff` subcommands are removed from `settings-manager`. The CLI now offers only `setup`, `sync`, `check` and `validate`. Running a schema command now fails as an unknown command, and the error points to the help.
- The README no longer has the "Schema Extraction" and "Schema Comparison" sections. The plugin description and keywords no longer mention schema extraction.

## 2.0.1 - 2026-12-22

Internal changes only: process spawning now handles the nullable exit code type in the updated Bun typings, and nothing changes in how the plugin behaves.
