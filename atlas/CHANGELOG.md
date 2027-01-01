# Changelog

What each version of atlas changed for the person using it, newest first.

## 0.2.7 - 2027-01-01

### Changed

- Updated the map checkers: oxlint from 1.99.0 to 1.100.0 and oxfmt from 0.84.0 to 0.85.0.

## 0.2.6 - 2026-12-28

### Fixed

- When atlas waits for a lock that another holder has, the timeout now counts the 50 ms polls it has made, not time on the clock. Before, the wait ended once the clock passed the timeout. If the machine froze or slept during the wait, that time counted too, and atlas could give up on the lock and throw as soon as it woke. Now a poll that slept through a freeze counts as a single 50 ms poll, because the holder was frozen as well.

## 0.2.5 - 2026-12-27

### Changed

- Updated the map checkers: oxlint from 1.98.0 to 1.99.0 and oxfmt from 0.83.0 to 0.84.0.

## 0.2.4 - 2026-12-22

### Fixed

- atlas now passes a map folder's path to Claude Code's file system as given and lets it resolve the path. Before, atlas resolved the path itself: any path that did not start with `/` was joined to the session's folder with `/`, including a Windows path such as `C:\work\repo\docs\map`.
- On Windows, a map folder is now checked against the session's folder using `\`, the separator Windows paths use. A map under the session's folder named as `docs/map`, `C:\work\repo\docs\map` or `C:/work/repo/docs/map` now counts as the project's own map. `atlas_check` runs it without asking, and `/atlas:board` shows it, including when no folder is given.

### Changed

- Updated the map checkers: oxlint from 1.97.0 to 1.98.0 and oxfmt from 0.82.0 to 0.83.0.
