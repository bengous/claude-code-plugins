# Cloud environment

A cloud session of this repository, the factory's Worker among them, runs in the claude.ai cloud environment `claude-code-plugins`. The repository declares what that environment installs; its hosts and its variables are the owner's, kept out of this public repository.

| What a session gets | Declared in | Reaches a session |
|---|---|---|
| Hosts it may reach, variables | the owner's private configuration | once the owner applied it to the environment on claude.ai |
| System packages, mise | `.github/factory/setup.sh` | through the clone: claude.ai runs `.github/factory/bootstrap.sh`, which runs the clone's `setup.sh`, when it builds the environment's cache; until the cache is rebuilt, `.claude/hooks/cloud-tools.sh` runs the new `setup.sh` at each session start |
| Tools and their versions | `.github/factory/mise.toml`, locked by the `mise.lock` beside it | at each session start: `.claude/hooks/cloud-tools.sh` runs `mise install --locked` there and links their executables into `~/.local/bin` |
| Instructions, skills, hooks, MCP servers | `CLAUDE.md`, `.claude/`, `.mcp.json` | with the clone; a project's thread reads no hook, permission rule or `env` of `.claude/settings.json`, and no `.mcp.json` |
| The hooks a project's thread runs, no co-author line on commits, no "Generated with" on pull requests | `write_claude_settings` in `.github/factory/setup.sh` | through the user settings of the environment, `~/.claude/settings.json`, with the environment's cache |
| The git `pre-push` hook of the clone, in a project's thread: it runs `require-verify.sh stop` | `write_pre_push` in `.claude/hooks/thread-hook.sh` | with the clone: written when the thread starts, unless the clone has a `pre-push` hook |

Nothing of the owner's machine reaches a session: no user `CLAUDE.md`, skill, plugin or MCP server. What a session needs is committed here.

- The hosts and the variables of the environment stay out of this repository, which is public; the one host a session lacks is named in its comment on the issue. A secret enters neither the repository, an issue nor a pull request: it lives on the environment on claude.ai, as a network secret or a variable.
- A system package a session lacks goes in `PACKAGES` of `setup.sh`.
- `.github/factory/mise.toml` names the tools of the root `mise.toml` but Claude Code, which the cloud image ships; a test of `cloud-tools.integration.test.ts` holds the two lists together. A tool added to one is added to the other, then locked: from `.github/factory/`, `mise lock bun lefthook shellcheck shfmt --platform linux-x64`, with `--bump` to move the versions.
- The lockfile holds each tool's download URL and checksum, and the install is locked: the session's GitHub proxy refuses the API calls that would resolve a version. It stays out of the repository's root: the mise action of CI installs in locked mode once it finds a lockfile there, and fails on Claude Code, which CI pins by `MISE_CLAUDE_VERSION`. So the workstation and CI still resolve `latest` themselves, and a cloud session runs the locked versions until the lockfile moves.
- claude.ai keeps `bootstrap.sh`, loaded once under Setup script. claude.ai clones the repository into `/home/user/<repository>` before it runs it, so it runs the clone's `setup.sh` and never changes. claude.ai keeps the filesystem a setup leaves and skips the setup while that cache lasts, about two days or until the environment's script or hosts change.
- A project's thread gets `cloud-tools.sh` and `require-verify.sh` alone, through `.claude/hooks/thread-hook.sh`: CI, the owner gate and the thread's own subscription to its pull request already do what the other hooks do. A thread whose cache ran an older `setup.sh` has no hook to run the new one: it gets it once the cache is rebuilt.
- `setup.sh` records its own digest in the environment. `cloud-tools.sh` compares it with the file in the clone and, when the cache ran another revision, runs the clone's `setup.sh` before the session goes on, and says so. Any edit of `setup.sh`, a comment included, changes that digest.
- `setup.sh` and `bootstrap.sh` always exit 0, since a failure there would keep every session from starting: read `~/.cloud-env-setup.log` in a session.
- A change to the hosts or the variables reaches a session once the owner edited the environment on claude.ai. A session that lacks a host names it in its comment on the issue.
