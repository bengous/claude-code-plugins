# Changelog

What each version of todos changed for the person using it, newest first.

## 1.5.0 - 2026-12-22

### Changed

- When there are TODOs to list, the count that `/todos` prints (for example `3 TODOs above the prompt.`) is now shown to you only. Claude does not read it, so it is no longer added to Claude's requests.
- When there is no band to show, Claude still reads why. The answers are `No TODOs in this repository.`, `Not inside a git repository.` and the message of a failed scan.
