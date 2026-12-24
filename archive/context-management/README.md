# context-management (archived)

Retired plugin, archived as it was at 2.0.7, its last release. Three skills for `CLAUDE.md`, `AGENTS.md`
and `.claude/rules/`: an audit of their size and quality, the lessons of a session, the drift against
the commits.

## Why archived

Claude Code audits these files itself, and the skill for the lessons of a session was an edited copy
of Anthropic's.

## What replaces it

- `context-audit`: `/doctor prompt-audit`, for outdated, dead or contradicting instructions
  ([Memory](https://code.claude.com/docs/en/memory)). It does not count the directives.
- `revise-claude-md`: the command of the same name in Anthropic's
  [`claude-md-management`](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-md-management)
  plugin.
- `agent-docs-drift`: `/doctor prompt-audit` finds a path or a command that no longer exists. Nothing
  native reads the commits since the last change of a doc; the script still runs from here:
  `bun archive/context-management/scripts/agent-docs-drift.ts`.

## Installed copies

The marketplace maps `context-management` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `context-management@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall context-management@bengous-plugins` does that.

## What left with it

- Its copy of `tools/platform` in `tools/platform/consumers.ts`.
- `openssh-client` in `.github/factory/setup.sh`: its tests alone signed a commit with `ssh-keygen`.

## Original documentation

Lifecycle of Claude Code instruction files: audit the instruction budget of
CLAUDE.md / AGENTS.md / `.claude/rules/`, capture session learnings, and resync docs with
codebase evolution.

Extracted from claude-meta-tools 5.0.0.

### Skills

All three are user-invocable only (`disable-model-invocation: true`). Claude never triggers
them on its own, so their descriptions stay out of your always-on context. Type the slash
command when you want one.

Each one edits the same files, so pick by what drives the change:

| Skill | What it reads | What it changes |
|-------|---------------|-----------------|
| `context-audit` | the context files themselves | quality: budget, anti-patterns, dead references |
| `revise-claude-md` | the current session | adds what this session showed was missing |
| `agent-docs-drift` | `git log` since any agent doc last changed | claims the commits have outgrown |

#### `/context-audit`

Audit and improve CLAUDE.md, AGENTS.md and `.claude/rules/` files.

- **Instruction budget**: counts directives across the always-on surface, judges the project's
  own part (root + `@`-imports + always-on rules) against the ~100-directive comfortable band, and
  reports the user scope (`~/.claude/`) apart
- **Deterministic checks**: stale paths and commands verified against git and `package.json`,
  symlink and import resolution, linter overlap, architecture claims, undocumented env vars (it reads
  `.env.example`, never your `.env`)
- **Six anti-patterns**: linter overlap, generic advice, verbosity, non-universal scope,
  dead-end negatives, content decay
- **Financed additions**: `ADD` proposals must cite a concrete artefact and are budgeted
  against what the pruning frees
- **No grades**: a directive count is a measurement and is reported; a letter grade is not

```bash
/context-audit                        # every context file in the repo
/context-audit path/to/CLAUDE.md      # one file
```

#### `/revise-claude-md`

Capture the current session's learnings (commands, gotchas, patterns) into CLAUDE.md or
`.claude/rules/`, with smart placement and a user approval gate.

#### `/agent-docs-drift`

Audit CLAUDE.md, AGENTS.md and `.claude/rules/` against the commits since the newest change to any
of them, then propose commit-motivated updates (`Motivated by: <sha>`). Never auto-commits.

- **Window**: starts at the newest commit touching `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`,
  `AGENTS.override.md` or `.claude/rules/`, so a `CLAUDE.md` that only imports `@AGENTS.md` does not
  stretch it
- **Zones**: changed paths grouped by area; above 30 commits the audit splits by zone before any
  file is read
- **Verdicts**: every doc file gets YES / MINOR / NO backed by a `path:line`; changed zones that no
  rule covers and references to removed code are flagged

The report and its protocol come from a standalone script, so another agent harness can run the
same audit from the repository to check:

```bash
bun <this-checkout>/context-management/scripts/agent-docs-drift.ts
```

### License

MIT

### Author

Augustin BENGOLEA <bengous@protonmail.com>
