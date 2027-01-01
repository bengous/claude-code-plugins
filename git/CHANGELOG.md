# Changelog

What each version of git changed for the person using it, newest first.

## 2.0.1 - 2027-01-01

### Fixed

- `/git:rebase` now applies the rebase without asking you to approve the command. In Phase 5 the skill split the apply command across two lines with the pipe at the start of the second line: `printf '%s' '{...}' \` followed by `| "${CLAUDE_PLUGIN_ROOT}/scripts/rebase.ts" apply [--dry-run]`. It now puts the pipe at the end of the first line, `printf '%s' '{...}' |`, and starts the second line with `"${CLAUDE_PLUGIN_ROOT}/scripts/rebase.ts" apply [--dry-run]`.

## 2.0.0 - 2026-12-27

### Removed

- **Breaking:** the `squash` skill and `/git:squash` are gone. Use `/git:rebase --range <N>`, `/git:rebase --hashes <h1,h2,...>` or `/git:rebase --pattern <regex>` instead, each optionally with `--dry-run`.

### Added

- `/git:rebase` now squashes commits:
  - `--range N` squashes the last N commits.
  - `--hashes h1,h2,...` squashes the listed commits.
  - `--pattern <regex>` squashes the commits whose subject matches the regex, ignoring case.
- Each of these folds the commits into the oldest one. It asks nothing about each commit: Claude writes one combined message from the commits' messages and prints it before running the rewrite.
- `--dry-run` works with any of the three squash options. It prints the plan and rewrites nothing.
- For `--hashes` and `--pattern`, the rebase looks back to `origin/dev` when that branch exists, otherwise to the remote's default branch. If there is no remote, or you are on that branch, Claude asks how far back to look.
- The squash stops with a message in these cases:
  - fewer than two commits match
  - a listed hash is outside the range
  - the commits to squash are not consecutive (Claude lists the commits in between)
- The rebase skill also invokes itself when you ask to squash, fold or combine commits, or to collapse fixup and WIP commits.
- The rebase skill may now run `git rev-parse` without asking for permission.

### Changed

- After a successful rebase, the report now says how many commits are on the branch since the base. It used to say how many commits were on the branch.

## 1.2.3 - 2026-12-22

Internal changes only: the process helper now handles Bun's exit codes as possibly null, so it builds against the newer Bun types.
