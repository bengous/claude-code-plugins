# Changelog

What each version of clean-comments changed for the person using it, newest first.

## 1.1.6 - 2026-12-22

### Changed

- When `/clean-comments` gets neither `--diff` nor any other scope option, it falls back to the branch diff. It now lists the changed files with `git diff --name-only <target>...HEAD` instead of `git diff --name-only $(git merge-base HEAD <target>)..HEAD`. Both compare against the merge base with the target branch, but the new command needs no `$(...)` command substitution.
