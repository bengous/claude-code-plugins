# Changelog

What each version of context-management changed for the person using it, newest first.

## 2.0.7 - 2026-12-22

### Changed

- `context-audit` skill: the single pre-approved Bash rule `Bash(ls:*, test:*, git:*, cat:*, wc:*, head:*, readlink:*, realpath:*, find:*, md5sum:*, grep:*)` is replaced by four separate rules: `Bash(test *)`, `Bash(readlink *)`, `Bash(realpath *)` and `Bash(md5sum *)`. The new rules no longer list `ls`, `git`, `cat`, `wc`, `head`, `find` or `grep`. The skill still has the Read, Glob and Grep tools for reading and searching files.
- `agent-docs-drift` skill: the pre-approved rule for its script changes from `Bash("${CLAUDE_PLUGIN_ROOT}/scripts/agent-docs-drift.ts":*)` to `Bash(${CLAUDE_PLUGIN_ROOT}/scripts/agent-docs-drift.ts *)`.
