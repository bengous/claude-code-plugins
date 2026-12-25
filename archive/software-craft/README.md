# software-craft (archived)

Retired plugin, archived as it was at 3.0.2, its last release. Four skills: `cli-design` and
`system-architecture` pushed Claude away from generic answers, `excellence-skill-creator` wrote skills
of that kind, `iaqi` improved an artifact in scored rounds.

## Why archived

The owner no longer uses them. The advice of the first two is what current models already apply, and
Anthropic publishes a tool for what the last two did.

## What replaces it

- `cli-design`, `system-architecture`: Claude itself. A principle worth keeping goes in the
  project's `CLAUDE.md`.
- `excellence-skill-creator`, `iaqi`: Anthropic's `skill-creator` plugin, which tests a skill against
  a baseline ([Run evals](https://code.claude.com/docs/en/skills#run-evals-with-skill-creator)).

## Installed copies

The marketplace maps `software-craft` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `software-craft@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall software-craft@bengous-plugins` does that.
