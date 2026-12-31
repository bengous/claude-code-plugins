# Cloud environment

A cloud session of this repository, the factory's Worker among them, runs in the claude.ai cloud environment `claude-code-plugins`. The repository declares what that environment holds; claude.ai keeps its own copy, which only the owner changes.

| What a session gets | Declared in | Reaches a session |
|---|---|---|
| Hosts it may reach, variables | `.github/factory/environment.json` | once the owner applied it to the environment on claude.ai |
| System packages, mise, the packages of the root, of `atlas/` and of `pinpoint/` | `.github/factory/setup.sh` | through the clone: claude.ai runs `.github/factory/bootstrap.sh`, which runs the clone's `setup.sh`, when it builds the environment's cache; until the cache is rebuilt, `.claude/hooks/cloud-tools.sh` runs the new `setup.sh` at each session start |
| Tools and their versions | `.github/factory/mise.toml`, locked by the `mise.lock` beside it | with the environment's cache, then at each session start but a project's thread's: `.claude/hooks/cloud-tools.sh` runs `mise install --locked` there and links their executables into `~/.local/bin` |
| Instructions, skills, hooks, MCP servers | `CLAUDE.md`, `.claude/`, `.mcp.json` | with the clone; a project's thread reads no hook, permission rule or `env` of `.claude/settings.json`, and no `.mcp.json` |
| The git `pre-push` hook of the clone, which holds to `verify` a session that runs no Claude Code hook: a project's thread, a session with several repositories | `write_git_hooks` in `.github/factory/setup.sh`; the hook runs `.claude/hooks/pre-push.sh` | with the environment's cache: from git's templates for a clone made after it, by `git init` for the clone the setup runs from, unless that clone has the hook |
| The git `post-merge`, `post-rewrite` and `post-commit` hooks of the clone, which bring those packages back in step after a merge of `dev` | the jobs of `lefthook.yml`, run by the hooks `write_git_hooks` writes | as the `pre-push` hook |

Nothing of the owner's machine reaches a session: no user `CLAUDE.md`, skill, plugin or MCP server. What a session needs is committed here, but the `github-flow` plugin, which comes from the owner's claude.ai account (below).

- A secret's value never enters `environment.json`: the file is public. A secret lives on the environment on claude.ai, as a network secret or a variable, and a variable the file names like one holds `<redacted>`.
- A system package a session lacks goes in `PACKAGES` of `setup.sh`.
- The `github-flow` plugin comes from the owner's claude.ai account, where he added it at [claude.ai/customize/plugins](https://claude.ai/customize/plugins): `claude plugin list` shows it as `github-flow@synced`. `setup.sh` installs no copy: it would take the account's place, and a project's thread would launch none of its skills.
- `.github/factory/mise.toml` names the tools of the root `mise.toml` but Claude Code, which the cloud image ships; a test of `cloud-tools.integration.test.ts` holds the two lists together. A tool added to one is added to the other, then locked: from `.github/factory/`, `mise lock bun lefthook shellcheck shfmt --platform linux-x64`, with `--bump` to move the versions.
- The lockfile holds each tool's download URL and checksum, and the install is locked: the session's GitHub proxy refuses the API calls that would resolve a version. It stays out of the repository's root: the mise action of CI installs in locked mode once it finds a lockfile there, and fails on Claude Code, which CI pins by `MISE_CLAUDE_VERSION`. So the workstation and CI still resolve `latest` themselves, and a cloud session runs the locked versions until the lockfile moves.
- claude.ai keeps `bootstrap.sh`, loaded once under Setup script. claude.ai clones the repository into `/home/user/<repository>` before it runs it, so it runs the clone's `setup.sh` and never changes. claude.ai keeps the filesystem a setup leaves and skips the setup while that cache lasts, about two days or until the environment's script or hosts change.
- A project's thread runs no Claude Code hook of the repository or of its container: not those of `.claude/settings.json`, nor any written in its container's `~/.claude/settings.json`, whose `attribution` it does not read either. Claude Code 2.1.358 serves such a thread its tools from the container and runs the rest elsewhere. What a thread must be held to goes through git or a script it runs: the `pre-push` hook, and the last step of the `verify` skill, which records the trees the hook lets through. CI, the owner gate and the thread's own subscription to its pull request already do what the other hooks do.
- One kind of plugin keeps its hooks in a thread: a plugin enabled on the claude.ai account, at [claude.ai/customize/plugins](https://claude.ai/customize/plugins). Its skills launch too. A plugin with a hook that is installed in the container, by `setup.sh` or by hand, has each of its skills refused, "this plugin entry is off here" ([anthropics/claude-code#114226](https://github.com/anthropics/claude-code/issues/114226)), and it takes the place of the account's plugin of the same name. Seen with `github-flow` on 2.1.358. A thread sees a plugin added, changed or removed one or two turns later.
- A thread whose cache ran an older `setup.sh` gets the new one once the cache is rebuilt: only a hook could run it sooner.
- `setup.sh` records its own digest in the environment. `cloud-tools.sh` compares it with the file in the clone and, when the cache ran another revision, runs the clone's `setup.sh` before the session goes on, and says so. Any edit of `setup.sh`, a comment included, changes that digest.
- `setup.sh` and `bootstrap.sh` always exit 0, since a failure there would keep every session from starting: read `~/.cloud-env-setup.log` in a session.
- A change to the hosts or the variables reaches a session once the owner edited the environment on claude.ai: nothing applies `environment.json` by itself.

## What a cloud session cannot do

None of this is to repair: claude.ai or its GitHub proxy runs a session so. *Thread* marks what a project's thread alone meets.

| What you see | Why | What to do |
|---|---|---|
| Thread: nothing opens the pull request, sends you back to `verify` or wakes you on a review comment, a command `.claude/settings.json` denies runs, and the `claude-code-docs` server is absent | Claude Code runs outside the container and reads no hook, permission rule or MCP server of the repository | Open the pull request yourself, subscribe to its activity, run `verify` to its last step. Keep to the deny rules. Read the docs at code.claude.com |
| Thread: `claude plugin test <plugin>` answers "hooks modules are turned off here" | The session sets `CLAUDE_CODE_MCP_SERVE_CHILD` | `bun ./scripts/gates/run-gates.ts` runs the kits the change reaches without that variable, every kit with `--all` |
| `gh pr`, `gh issue` or `gh secret` ends on HTTP 403 | The proxy serves GitHub's REST API, and neither GraphQL nor the secrets | `gh api repos/<owner>/<repo>/...` |
| `factory/scripts/check.ts` prints `not visible` | The proxy refuses the secrets, the environments and the Actions settings | Nothing: the item may be in place, though the script exits 1. Only a `missing` line asks for a repair. The owner's terminal reads the rest |
| The history stops after 50 commits, with no tag | The clone is shallow | `git fetch --unshallow origin`, before the release tests or any read of the history |
| A few tests fail on a file mode, on IPv6 or on a process left behind | The container runs as root, has no IPv6, and its PID 1 reaps no orphan | Section 5 of the `verify` skill names them; the pull request's `test` job runs them |
| `claude` started from a command is not logged in | A session hands its login to no child | A hook, a permission rule or a plugin's loading: [a real session with no login](../plugin-testing/sessions.md#a-real-session-with-no-login), the model's answers scripted. The rest: the owner's machine plays the `field-test` skill |
| An artifact of a CI run does not download | Its host is not among the environment's | Read the job's log: `gh api repos/<owner>/<repo>/actions/jobs/<id>/logs` |

Never run `lefthook install` in a cloud clone, nor `lefthook run` without `--no-auto-install`, which installs too. It replaces the `pre-push` hook that holds a push to `verify`, and adds a `commit-msg` hook that refuses the signature Claude's commits carry there.
