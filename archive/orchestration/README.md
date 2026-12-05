# claude-orchestration (archived)

Retired plugin. Its `/orc` command split a feature into chunks, had 2-3 architect agents agree
on a design, implemented the chunks in parallel in a `git-wt --stack` of worktrees, then merged
them and opened a pull request. It also carried the `layer-testing` skill and the
`/parallel-task`, `/handover`, `/rewind-summary`, `/setup-testing-strategy` and `/test-layer`
commands. Archived rather than deleted so the prose stays readable.

## Why archived

The plugin is prose only: commands, agents and a skill, no code of its own. Its parallel work
runs on `git-wt --stack`, `--stack-status` and `--stack-cleanup`, a binary that came from the
`git-worktree` plugin, itself archived ([`../git-worktree/`](../git-worktree/)). Claude Code
covers parallel isolated work natively, and the owner's Claude settings no longer enabled the
plugin at archival time.

## What replaces it

Claude Code's own parallel work ([worktrees](https://code.claude.com/docs/en/worktrees),
[subagents](https://code.claude.com/docs/en/sub-agents)):

- parallel agents, each in its own worktree: `isolation: "worktree"` on a subagent; Claude Code
  creates it under `.claude/worktrees/` and its sweep removes it once it holds no work and is
  older than `cleanupPeriodDays`;
- a session in its own worktree: `claude --worktree`;
- several sessions that coordinate on one task: agent teams.

## Installed files

Nothing outside the plugin. A machine that copied `git-wt` onto its `PATH` for this plugin
removes `~/.local/bin/git-wt` by hand. An earlier install of the plugin itself is removed with
`claude plugin uninstall claude-orchestration@bengous-plugins`.

## Consumers updated at archival

- `.claude-plugin/marketplace.json` and the root `README.md`: the `claude-orchestration` entry
  and row were removed.
- `scripts/lib/plugin-sources.ts`: the comment on `Manifest` no longer names this plugin as its
  example of a name that differs from its directory.
- `understanding/commands/explain-workflow.md`: the same example was dropped from its
  `plugin:component` rule.

## Original documentation

Parallel multi-agent orchestration for complex features with git worktree isolation.

### Features

Multi-agent task orchestration with a streamlined 3-phase workflow:

#### Orchestration (`/orc`)

Comprehensive task delegation and coordination for **complex, parallelizable work**:

- `/orc <task>` - Orchestrate complex features with parallel execution
- 2-3 Opus architect agents for design consensus
- Parallel implementation using git worktrees
- Coordinated merge process with conflict resolution
- Built-in quality review
- Automated PR creation

> **Note**: For simple tasks (single-module, bug fixes), don't use /orc - just ask Opus directly.

### Installation

#### Local Installation

1. Navigate to your project root
2. Ensure `.claude-plugin/` directory exists with `plugin.json`
3. The plugin will be automatically detected by Claude Code

#### Usage

After installation, use the `/orc` command to orchestrate complex features:

```bash
# Orchestrate a complex feature with parallel execution
/orc "Add user authentication with OAuth, database migrations, and frontend UI"

# The orchestrator will:
# Phase 1: Understand & Plan - Explore, define chunks, architect consensus
# Phase 2: Execute - Parallel implementation in git worktrees
# Phase 3: Review & Ship - Quality review, create PR
```

### Workflow Overview

#### Phase 1: Understand & Plan
- Inline exploration using Glob/Grep/Read
- Ask clarifying questions if needed
- Define 2-4 independent chunks
- Spawn 2-3 Opus architect agents, form consensus
- Create base branch
- Single checkpoint: Approve before execution

#### Phase 2: Execute
- Planning coordinator creates git worktrees
- Parallel implementation agents (one per chunk)
- Merge coordinator merges sequentially, resolves conflicts

#### Phase 3: Review & Ship
- Quality review with 1-2 reviewer agents
- Address high severity issues
- Create PR and summary

### When to Use /orc

- Multi-module features (backend + frontend + database)
- Large refactorings with independent pieces
- Cross-cutting changes across subsystems
- When you want multiple architect perspectives

### When NOT to Use /orc

- Single-file changes
- Bug fixes with clear scope
- Features contained in one module
- Anything a single agent can handle

### Architecture

- **3-Phase Workflow**: Understand & Plan → Execute → Review & Ship
- **Inline Exploration**: Direct codebase exploration without agent overhead
- **Multi-Architect Consensus**: 2-3 Opus agents design from different angles
- **Git Worktree Isolation**: Separate worktrees for parallel development
- **Quality Review**: Automated code review before PR creation

### Requirements

- Claude Code CLI
- Git with worktree support
- `gh` CLI for GitHub operations
- `jq` for JSON parsing
- `git-wt` helper with stack support, from the archived `git-worktree` plugin

#### Installing git-wt

`git-wt` is a standalone script of the archived `git-worktree` plugin, which the marketplace
does not publish: [`archive/git-worktree/scripts/git-wt`](../git-worktree/scripts/git-wt).
From a clone of the repository, copy it to a directory on your `PATH`:

```bash
mkdir -p ~/.local/bin
install -m 755 archive/git-worktree/scripts/git-wt ~/.local/bin/git-wt
```

#### Why git-wt --stack?

The orchestration plugin uses `git-wt --stack` to create all worktrees in a single command:

```bash
# Single command creates root + all children
git-wt --stack '{"issue":42,"base":"dev","root":"auth","children":["db","api","ui"]}'
```

Benefits over manual `git worktree add`:
- **Single command**: Creates entire stack atomically
- **JSON output**: Exact paths and branch names for agents
- **Idempotent**: Retry-safe (returns existing info on collision)
- **PR targets**: Explicit merge relationships in output
- **Easy cleanup**: `git-wt --stack-cleanup` removes everything

## License

MIT
