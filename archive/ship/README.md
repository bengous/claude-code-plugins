# ship (archived)

Retired plugin. It merged a feature branch into `main` locally with GPG signing,
after stripping working files and opening a PR. Archived rather than deleted so the
scripts and their tests stay readable.

## Why archived

The workflow it encoded is no longer the owner's: work lands either directly on the
trunk or through a PR merged on GitHub with linear history (`/git-tools:await-merge`).
The local merge, the `-pr` branch, the `.shiprc.json` config, and the working-file
strip had no remaining user at archival time.

Claude Code also ships a built-in `/ship` skill: it commits and pushes the work, opens
a pull request, reviews the change, and watches the pull request until it is merged or
closed. A user command or skill named `ship` takes the same name, so Claude Code does
not load it and warns `Not loaded: your /ship` at startup.

## What replaces it

Claude Code's built-in `/ship`. Remove any local `ship` command or skill
(`~/.claude/commands/ship.md`, a `ship` skill directory) and uninstall an earlier
install of this plugin (`claude plugin uninstall ship@bengous-plugins`), then restart.

## Consumers updated at archival

- `.claude-plugin/marketplace.json` and the root `README.md`: the `ship` entry and row
  were removed.
