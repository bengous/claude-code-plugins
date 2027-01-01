# Changelog

What each version of git-sweep changed for the person using it, newest first.

## 3.7.1 - 2027-01-01

### Fixed

- When `/git-sweep` saves the cleanup for apply, the skill now puts the pipe at the end of the first line of the command: `printf '%s' '{...}' |`, with `"<plugin>/scripts/git-clean-audit.ts" --save-manifest` on the next line. Before, the first line ended with a backslash (`\`) and the next line started with `| "<plugin>/scripts/git-clean-audit.ts" --save-manifest`. With this change, saving the cleanup runs without asking you to approve the command.

## 3.7.0 - 2026-12-22

### Added

- New `sweep.autoAccept` git config key (boolean, default false). When it is true, `/git-sweep` takes the recommended option for these categories without asking:
  - merged branches
  - content-merged branches
  - leftover agent branches
  - worktrees whose directory is gone
  - finished worktrees with no ignored files

  It prints one line per category it answered, naming what that option leaves in place. These still get their question:
  - backup branches
  - remote branches
  - finished worktrees, when every one of them holds ignored files

  The final confirmation before anything runs is always asked. The key changes no verdict: a branch with no proof is still kept.
- The audit JSON has a new `ask` object. For each category the skill can ask about, it says whether the skill asks. It is `false` for an empty category and for a category that `sweep.autoAccept` answers.
- A README section, "Fewer questions", explains the key and lists which questions it removes.

### Changed

- The audit now fails at its validate step (exit 1) when `sweep.autoAccept` is set to a value that is not a boolean.
