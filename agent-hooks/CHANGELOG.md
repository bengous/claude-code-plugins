# Changelog

What each version of agent-hooks changed for the person using it, newest first.

## 3.2.0 - 2026-12-22

### Added

- A PostToolUse `Bash` hook, run as `agent-hooks post-bash`, records the files Claude Code says a Bash command changed as the session's own. It runs in the background with a 5-second timeout. Where no directory above the cwd holds `.claude/agent-hooks.jsonc`, a shell test ends it before Bun starts. Claude Code gives this list only in auto and bypass permissions modes, when it has Claude edit through Bash, or in any mode with `"bashEditDiffEnabled": true` in the user's settings. It never gives one for a failed command, a background command or PowerShell.
- Each session now keeps a log of its writes for each checkout, in the state directory. Like the state files, a log is pruned once it is 7 days old.
- `agent-hooks doctor` now also detects a `post-bash` hook declared in a settings file. When the plugin is enabled as well, it warns that each hook runs twice.

### Changed

- When two sessions work in one checkout, Stop and SubagentStop now leave out a file that still holds exactly what another session left there, unless this session also wrote it. A write through Edit or Write counts as stronger evidence than a Bash command's list of changed files. When the evidence is unclear (no log, a log that cannot be read, content changed since, or equal evidence), the file is still checked. A file that no session is known to have written still blocks every session in the checkout.
- PreToolUse `Edit|Write` records each write as the session's, with the content it leaves (after the fixers, when they rewrite it).
- When a session's Stop fixers rewrite a file the session wrote, the file still counts as that session's.
- `agent-hooks verify` without `--all` or file arguments also leaves out files another session answers for.
- `project` lanes, such as a type check, still read the whole tree. They can still block a session on an error in a file another session wrote. Using one worktree per session avoids this.
