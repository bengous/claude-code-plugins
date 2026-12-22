# Changelog

What each version of github-flow changed for the person using it, newest first.

## 4.0.2 - 2026-12-22

### Changed

- The `stacked-prs` skill now checks for the factory gate with `git ls-files :/.github/factory` instead of `test -d "$(git rev-parse --show-toplevel)/.github/factory" && echo gated`. The repository counts as gated when the command lists at least one file, and it works from any directory of the repository. Only files tracked by git count now, so a `.github/factory/` directory with no tracked files no longer marks the repository as gated.
