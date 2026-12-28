# Changelog

What each version of griller changed for the person using it, newest first.

## 0.1.5 - 2026-12-28

### Changed

- While a grill round waits for your answers, the prompt box no longer shows Claude Code's own suggestion for your next prompt. Claude Code builds that guess from the whole reply, including the recommendations the chat hides, so it could offer them back to you as your answer. The suggestion is also hidden when it arrives before Claude's turn has ended and opened the round, and whenever the check fails. Suggestions show again once the round is closed.

## 0.1.4 - 2026-12-22

Internal changes only: the hook tests now strip the Windows drive letter and use forward slashes in the paths their fake file system receives, so the suite passes on every platform.
