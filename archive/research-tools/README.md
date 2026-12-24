# research-tools (archived)

Retired plugin, archived as it was at 1.2.5, its last release. Four commands and one skill: two sent a
documentation question to an agent that picked an MCP source, two checked claims against the web or
the code, one searched Claude Code's own documentation.

## Why archived

Its two agents reach their sources through Docker's MCP gateway (`mcp__MCP_DOCKER__*`) and find
nothing without it, and Claude Code now runs a research on its own.

## What replaces it

- `/research`, `/fact-check`: Claude Code's `/deep-research`, which cross-checks the sources it
  finds and drops the claims that do not survive
  ([Bundled workflows](https://code.claude.com/docs/en/workflows#bundled-workflows)).
- `search-claude-docs`: Claude Code's documentation server, asked directly
  ([Docs MCP](https://code.claude.com/docs/mcp)).
- `/how-to-research`, `/fact-check-code`: a plain question. No command does them.

## Installed copies

The marketplace maps `research-tools` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `research-tools@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall research-tools@bengous-plugins` does that.

## Original documentation

v1.2.1

Documentation research through optimal MCP sources and claim verification.

Extracted from claude-meta-tools 5.0.0.

### Skills

#### `search-claude-docs`

Search the official Claude Code documentation through the `claude-code-docs` MCP
server with progressive disclosure: semantic search to locate pages, `rg`/`head`/`sed`
over the docs filesystem to read only the needed lines, and the changelog to date a
behavior by version. User-invoked only: `/search-claude-docs <question>`.

Requires the MCP server from https://code.claude.com/docs/mcp; falls back to
`WebFetch` on `llms.txt` and the raw GitHub changelog without it.

### Commands

#### `/research`

Research documentation using optimal MCP sources. Delegates to the `research-agent`
subagent, which picks the best source (project MCP docs, Context7, exa, web search) and
returns synthesized results.

```bash
/research TanStack Query invalidation
```

#### `/how-to-research`

Learn which MCP tools to use for researching a topic. Delegates to the `research-teacher`
subagent, which discovers the tools and returns exact call syntax — it teaches, it does not
research.

#### `/fact-check`

Verify claims using web search and report findings with sources.

#### `/fact-check-code`

Verify claims about the codebase by searching code and optionally the web.

### Agents

- **research-agent** — executes research and returns synthesized results (Execute pattern)
- **research-teacher** — discovers tools and teaches invocation syntax (Teach pattern)

### License

MIT

### Author

Augustin BENGOLEA <bengous@protonmail.com>
