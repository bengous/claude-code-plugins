# Changelog

What each version of secret-pane changed for the person using it, newest first.

## 0.3.5 - 2026-12-22

### Added

- A kept value is now hidden in every request Claude Code sends to the model, wherever it got in: the system prompt, a tool's description or any message. The API's own words (`type`, `role`, a tool's name) are never rewritten. A request with no kept value is sent unchanged, byte for byte. The first time a value is hidden, a toast names it and says how many places it was found in. A large count means the value is an ordinary word. This needs Claude Code 2.1.321 or later. In an organization that manages Claude Code (Team or Enterprise login, managed settings), this check runs only if the organization installs the plugin itself.
- When a value is hidden in a conversation that already held it, every thinking block after the first place the value stood is left out, because the API would refuse that thinking's signature once the text changed. Claude keeps the messages but loses that reasoning. The prompt cache misses once, from that place on.
- Some requests holding a kept value cannot be rewritten, so they are not sent: a request signed for AWS (Bedrock with AWS keys), a body that is not JSON, or one that is not UTF-8. The message says to use `/rewind` to go back to before the value came in, or `/clear` to start over. If the request check itself breaks, the request is not sent either.
- A kept value in a slash command's arguments is replaced by its placeholder before the command runs, and a toast names the command. If this check breaks, the command is not run.
- A kept value in a file Claude Code attaches (an `@` mention, including a notebook with a picture) is hidden before its row is stored. If this check breaks, the text is withheld.
- On Windows, the check before a commit or publish asks Git for Windows' `cygpath` where a Git Bash path such as `/c/x` leads (here `C:/x`). If `cygpath` gives no answer, the command is refused; write the path from its drive instead.

### Changed

- In plan mode, a restored command that is not a read is now refused without asking. The message says to approve the plan or press shift+tab to leave plan mode, then run the command again. A read is still asked about, and a command a settings rule allows still runs. When a subagent is in plan mode of its own, or the mode changes while the question is waiting, hooks on `tool.judge` and `classic.PermissionRequest` refuse the restored command before the classifier or the permission dialog sees it.
- The "hid a kept value from the prompt" toast no longer appears for a slash command's line (its arguments are handled before the command runs) or for a prompt you did not type.

### Fixed

- On Windows, the check before a commit or publish now treats a path that starts with a drive (`C:/x`, `C:\x`) as absolute. Before, it was joined onto the current directory.
- On Windows with no `HOME` set, `~` in a command's paths now resolves to the `USERPROFILE` folder.
