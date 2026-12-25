# Cloud environment

A cloud session of this repository, the factory's Worker among them, runs in the claude.ai cloud environment `claude-code-plugins`. The repository declares what that environment holds; claude.ai keeps its own copy, which only the owner changes.

| What a session gets | Declared in | Reaches a session |
|---|---|---|
| Hosts it may reach, variables | `.github/factory/environment.json` | once the owner applied it to the environment on claude.ai |
| System packages, mise | `.github/factory/setup.sh` | through the clone: claude.ai runs `.github/factory/bootstrap.sh`, which runs the clone's `setup.sh`, when it builds the environment's cache; until the cache is rebuilt, `.claude/hooks/cloud-tools.sh` runs the new `setup.sh` at each session start |
| Tools and their versions | `.github/factory/mise.toml`, locked by the `mise.lock` beside it | with the environment's cache, then at each session start but a project's thread's: `.claude/hooks/cloud-tools.sh` runs `mise install --locked` there and links their executables into `~/.local/bin` |
| Instructions, skills, hooks, MCP servers | `CLAUDE.md`, `.claude/`, `.mcp.json` | with the clone; a project's thread reads no hook, permission rule or `env` of `.claude/settings.json`, and no `.mcp.json` |
| The git `pre-push` hook of the clone, which holds to `verify` a session that runs no Claude Code hook: a project's thread, a session with several repositories | `write_pre_push` in `.github/factory/setup.sh`, which runs `.claude/hooks/pre-push.sh` | with the environment's cache: from git's templates for a clone made after it, by `git init` for the clone the setup runs from, unless that clone has a `pre-push` hook |

Nothing of the owner's machine reaches a session: no user `CLAUDE.md`, skill, plugin or MCP server. What a session needs is committed here.

- A secret's value never enters `environment.json`: the file is public. A secret lives on the environment on claude.ai, as a network secret or a variable, and a variable the file names like one holds `<redacted>`.
- A system package a session lacks goes in `PACKAGES` of `setup.sh`.
- `.github/factory/mise.toml` names the tools of the root `mise.toml` but Claude Code, which the cloud image ships; a test of `cloud-tools.integration.test.ts` holds the two lists together. A tool added to one is added to the other, then locked: from `.github/factory/`, `mise lock bun lefthook shellcheck shfmt --platform linux-x64`, with `--bump` to move the versions.
- The lockfile holds each tool's download URL and checksum, and the install is locked: the session's GitHub proxy refuses the API calls that would resolve a version. It stays out of the repository's root: the mise action of CI installs in locked mode once it finds a lockfile there, and fails on Claude Code, which CI pins by `MISE_CLAUDE_VERSION`. So the workstation and CI still resolve `latest` themselves, and a cloud session runs the locked versions until the lockfile moves.
- claude.ai keeps `bootstrap.sh`, loaded once under Setup script. claude.ai clones the repository into `/home/user/<repository>` before it runs it, so it runs the clone's `setup.sh` and never changes. claude.ai keeps the filesystem a setup leaves and skips the setup while that cache lasts, about two days or until the environment's script or hosts change.
- A project's thread runs no Claude Code hook: not those of `.claude/settings.json`, nor any written in its container's `~/.claude/settings.json`, whose `attribution` it does not read either. Claude Code 2.1.358 serves such a thread its tools from the container and runs the rest elsewhere. What a thread must be held to goes through git or a script it runs: the `pre-push` hook, and the last step of the `verify` skill, which records the trees the hook lets through. CI, the owner gate and the thread's own subscription to its pull request already do what the other hooks do.
- A thread whose cache ran an older `setup.sh` gets the new one once the cache is rebuilt: only a hook could run it sooner.
- `setup.sh` records its own digest in the environment. `cloud-tools.sh` compares it with the file in the clone and, when the cache ran another revision, runs the clone's `setup.sh` before the session goes on, and says so. Any edit of `setup.sh`, a comment included, changes that digest.
- `setup.sh` and `bootstrap.sh` always exit 0, since a failure there would keep every session from starting: read `~/.cloud-env-setup.log` in a session.
- A change to the hosts or the variables reaches a session once the owner edited the environment on claude.ai: nothing applies `environment.json` by itself.
