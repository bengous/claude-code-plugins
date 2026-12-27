# Changelog

What each version of code-quality changed for the person using it, newest first.

## 3.0.0 - 2026-12-27

### Removed

- Removed the `/code-quality:clean-pr-comments` command. It was moved to the repository archive (`archive/code-quality-legacy/`), which says what replaces it.
- Removed the `/code-quality:lint-audit` command. It was also moved to the archive, which says what replaces it.
- Removed the `verify-no-regressions` skill. It was also moved to the archive, which says what replaces it.

### Changed

- The plugin is now built around the `correct` skill. Its description now reads "Turn a mistake that must not come back into a control that fails on it: architecture, types, a lint, a test, then a hook". Its keywords are now `code-quality`, `lint`, `tests` and `hooks`.
- The README now documents how to call `/code-quality:correct`, with or without a mistake, commit or review finding as the argument. It also has a section that lists which commands and skills have left the plugin.
- In the README's installation example, `enabledPlugins` was `["code-quality@bengous-plugins"]` and is now `{ "code-quality@bengous-plugins": true }`.
