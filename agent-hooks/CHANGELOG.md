# Changelog

What each version of agent-hooks changed for the person using it, newest first.

## 3.2.2 - 2027-01-01

### Fixed

- The commands in a checkout's `.claude/agent-hooks.jsonc` now run only under the trust Claude Code applies to a repository's own hooks. This covers fixers at PreToolUse `Edit|Write` and fixers and lanes at Stop and SubagentStop. The commands run in:
  - the repository the session started in (`CLAUDE_PROJECT_DIR`), including every worktree it lists
  - any other repository, such as a submodule or a repository under the starting folder, only if its entry in Claude Code's `.claude.json` has `hasTrustDialogAccepted: true`, or it is a worktree of such a repository

  `.claude.json` is read from `$CLAUDE_CONFIG_DIR` when that variable is set, and from the home directory otherwise. Trusting a parent directory does not count. In any other checkout the kit runs none of the commands. It tells the user once per agent, and the message says how to trust the repository. The writes a session makes there are still recorded, so a session that does run the checks there leaves those files out of its Stop.
- In a linked worktree, the kit called `git worktree list --porcelain -z`, which git before 2.36 (for example 2.34 on Ubuntu 22.04) rejects. It now calls it without `-z`. This affects linking the `worktree.symlinkDirectories` directories at session start, the Stop and `doctor`.
- `agent-hooks verify` without `--all` or file arguments, when run by Claude inside a session, now checks the files that session's own Stop would check. It finds the session through `CLAUDE_CODE_SESSION_ID`. Before, it took the files of the last main session saved in the checkout, which could be another session's. Run from a terminal outside any session, it checks the files changed since the last main session's photo, whoever changed them, and no longer leaves out files another session answers for.
- When two sessions share a checkout, a Bash command's list of changed files now proves a write. The one exception is when another session that had already edited the file through Edit or Write is recorded leaving the same content: that session alone answers for it. For example:
  - A file one session wrote with a listed Bash command still blocks that session after the other session edits it.
  - A file a session wrote with Edit or Write and then reformatted with a Bash command stays that session's, even when the other session's command lists it too.
- When a session's Stop fixers rewrite a file, they now compare it with the last content the session recorded for that file.

### Changed

- The skill now documents the trust rule, the new scope of `verify`, and the new rules for which session answers for a file written through Bash.

## 3.2.1 - 2026-12-27

### Fixed

- `agent-hooks doctor` now resolves a lane with `"cwd": "pkg"` the way the Stop runs it: in each package of the tracked files the lane selects, not only from the top of the checkout. It prints one `ok` line when every package has the program. Otherwise it prints one `MISSING lane <name> [<package>]` line for each package that lacks it, for example a `bun run <script>` whose script only the top `package.json` holds. Each of these lines makes `doctor` exit 1.
- The `claude wiring` check in `agent-hooks doctor` now reads the user's settings from `$CLAUDE_CONFIG_DIR/settings.json` when that variable is set, as Claude Code does, and otherwise from `~/.claude/settings.json`. In a linked worktree it also reads the main checkout's `.claude/settings.json` and `.claude/settings.local.json`.
- The warning when no settings file enables the plugin now reads `the agent-hooks plugin is not enabled in the user's or the project's settings`.

### Changed

- The skill's set-up steps now have Claude:
  - save the draft config outside the repository and check it with `doctor --config <draft>` before writing `.claude/agent-hooks.jsonc`
  - warn that the file takes effect at once: the Stop of the same turn checks the whole dirty tree, so the user should commit their work or set it aside first
  - make each lane fail once on a scratch file using `verify <file>`, because `doctor` only finds a lane's program and never runs it
- The skill's worktree guidance now says:
  - Claude Code also reads `worktree.symlinkDirectories` from `~/.claude/settings.json`, but the kit does not
  - commit both the config and the `.gitignore` pattern on the branch that worktrees start from
  - do not link `node_modules` in a repository with workspace packages
- The skill's example config now runs `oxlint --deny-warnings --format=unix {files}` and `cargo clippy -- -D warnings`. The skill now explains that only the exit status decides a lane, so a linter needs the flag that makes a warning fail.
- The skill now also documents:
  - who reads a `note` verdict
  - that the fixers and lanes of one Stop share about 198 seconds
  - that `{files}` must be a word of its own
  - how to read `doctor`'s `last stop` line when a Stop never blocks
  - that a bare `verify` checks the last main session's uncommitted files, which may not be yours
  - that `doctor`'s wiring line does not see plugins enabled by managed settings or `--plugin-dir`
- New ceilings in the skill:
  - committed files fall out of the scope
  - git commands that move the working tree give no list of changed files
  - a `project` lane still blocks on files that an ended session wrote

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
