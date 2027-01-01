# Changelog

What each version of clean-comments changed for the person using it, newest first.

## 1.1.8 - 2027-01-01

### Fixed

- `check-cited-paths.ts` now reads a block comment whose `/*` comes right after a name, a closing brace or bracket, a quote or an operator, as in `}/* see src/gone.ts */` or `foo/* ... */`. Before, a `/*` opened a comment only after a space or punctuation such as `(`, `{`, `,`, `;`, `:`, `=` or `>`. Paths cited in these comments are now checked, and their lines count toward `--count`. A glued `/*` counts as a comment only if a `*/` comes before any other `/*` and before any `**/` that starts a glob such as `**/*.ts`. This keeps a glob or regex like `src/*.ts` or `/^\/*$/` from turning the rest of the file into comment lines.
- The README and the probe's header list a new blind spot: the probe skips a glued block comment whose text contains another `/*` or a path that starts with `**/`.

## 1.1.7 - 2026-12-27

### Changed

- With no scope option, `/clean-comments` now audits everything the branch changed, committed or not, plus new untracked files. It runs `git diff --name-only --diff-filter=d --merge-base <target>` together with `git ls-files --others --exclude-standard --full-name :/`. Before, it ran `git diff --name-only <target>...HEAD`. When `origin/HEAD` does not resolve, the target is the first of `origin/main`, `origin/master`, `main` and `master` that exists. If none exists, the skill asks you. On the target branch with nothing changed, it falls back to `HEAD~5`, or to every file when the history is shorter. The report says which target it used.
- `--diff` now judges the comments in `git diff HEAD -U20`, which covers staged and unstaged changes, plus new files. Before, it used `git diff -U20`.
- `--apply` with no audit in the conversation now runs the audit first and waits for you to choose. Before each edit, it finds the approved comment by its exact text near the reported line, so earlier edits that shift line numbers no longer cause a skip. It skips an item only when the text is gone.
- The report quotes each item to apply. For a block, it gives the first and last lines.
- Renames and extractions now update every use and then run the project's checks.
- Commented-out code with no comment saying why it stays is now classified REMOVE.
- A comment that only says what a better name, a named constant or an extracted function would say is now its own category, REFACTOR (`compensates` in hunter reports). It is always marked `[replaceable-by-code]`.
- The truth test (FIX-VERIFY) now runs on every comment, including ones kept as a why or a trap. A trap that cites a dead path is flagged, so it can be corrected rather than dropped.
- Hunter reports now list every comment to remove or refactor under `to apply:`, quoting its exact text, so you can approve from the full list. Kept comments are shown as examples. `removable` now counts paraphrases only, and `VERIFIED-OK` is always present (it can be `none`).
- A path the probe reports as "not found" is no longer treated as stale on its own. Hunters and the skill first check whether it is an import alias, a `.js` import of a `.ts` file, an example, a file created at run time or another package's path.
- Guarantees ("only", "never", "strictly identical") are now level-S claims, checked by looking for a counter-example. Recounting by importing a module with `bun -e` is reserved for modules whose top level does nothing else.
- The confirmation guard before a large fan-out now triggers past ~800k tokens instead of ~1M.
- The skill now launches `clean-comments:comment-hunter`, or the repo's own `comment-hunter` when it is listed. If an override created during the session fails with "Agent type 'comment-hunter' not found", restart the session or launch `clean-comments:comment-hunter` and tell it to read the override first.

### Fixed

- `check-cited-paths.ts --root` now accepts a path that is absolute or relative to the repo root. Before, the path was always joined onto the repo root.
- `check-cited-paths.ts` now opens a block comment only when `/*` follows a space or punctuation. Before, a glob or regex such as `src/*.ts` or `/^\/*$/` could turn the rest of a file into comment lines and inflate `--count`.
- `check-cited-paths.ts` no longer follows symlinks that point into the repo or to one of its parent directories. It follows a symlink to a directory outside the repo once, however many links point to it.
- `check-cited-paths.ts` now refuses a root that is not a directory, printing `Error: <path> is not a directory: pass the repository's root` and exiting with code 2.
- The README now gives the installation commands (`/plugin marketplace add bengous/claude-code-plugins#main`) and an `enabledPlugins` settings entry written as an object. It notes that the probe needs Bun and lists the probe's blind spots: paths with no extension or with `[`, `$` or `~` in them, excluded directories, Python docstrings, SQL `--` comments, and shell, SQL, CSS, HTML and YAML files, which are read only when `--ext` names them.

## 1.1.6 - 2026-12-22

### Changed

- When `/clean-comments` gets neither `--diff` nor any other scope option, it falls back to the branch diff. It now lists the changed files with `git diff --name-only <target>...HEAD` instead of `git diff --name-only $(git merge-base HEAD <target>)..HEAD`. Both compare against the merge base with the target branch, but the new command needs no `$(...)` command substitution.
