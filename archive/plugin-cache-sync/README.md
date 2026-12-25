# plugin-cache-sync (archived)

Retired plugin, archived as it was at 2.2.6, its last release. Its CLI copied a plugin's source over
the copy Claude Code had cached, so that an edit went live without a version bump; its two hooks
validated each plugin a session edited.

## Why archived

Claude Code no longer caches a plugin that comes from a local marketplace: it loads it in place, and
an edit takes effect at the next session or at `/reload-plugins`.

## What replaces it

- The sync: a marketplace added from a local path, or `claude --plugin-dir <plugin>` for one session
  ([In-place and copied plugins](https://code.claude.com/docs/en/plugins/loading#in-place-and-copied-plugins)).
- The two hooks: `claude plugin validate <plugin>`, run by hand or by the repository's own gates.

## Installed copies

The marketplace maps `plugin-cache-sync` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `plugin-cache-sync@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall plugin-cache-sync@bengous-plugins` does that.

`/plugin-cache-sync:install` put the CLI in `~/.local/bin/plugin-cache-sync`, a link into the plugin
on Linux and macOS, a copy on Windows. Nothing removes it: delete it by hand. A script that calls it
stops working once it is gone.

## Original documentation

Sync Claude Code plugin cache from local sources.

**Version:** 2.2.1

### Why

Claude Code copies a directory-source plugin into `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`. The cache path is keyed by version. Edit a source file without bumping the version and nothing refreshes the cache: not `/reload-plugins`, not `/reload-plugins --force`, not a full restart.

This tool force-copies the source over the cache so the next session loads your edits.

### When not to use it

To test a plugin you are editing, use the flag Anthropic documents instead:

```bash
claude --plugin-dir /path/to/my-plugin
```

That reads the source directly, ignores the cache, and needs no version bump. Use `plugin-cache-sync` only when you want an edit live in your ordinary sessions, without launching with flags.

### Install

```
/plugin-cache-sync:install
```

This symlinks (Linux/macOS) or copies (Windows) the `plugin-cache-sync` CLI to `~/.local/bin/`.

### Usage

```bash
plugin-cache-sync status                   # Show cache vs source comparison (incl. enabled state)
plugin-cache-sync sync <name>              # Sync a plugin (partial name match)
plugin-cache-sync sync --all               # Sync all installed plugins
plugin-cache-sync version                  # Print version
```

`status` compares the cached files with the plugin source. The recorded Git SHA
is provenance only, so unrelated repository commits do not mark plugins stale.

#### Enabling plugins

`sync` writes the plugin cache and registry but does **not** touch
`~/.claude/settings.json`. Claude Code only loads a plugin listed in
`enabledPlugins`, so a brand-new plugin that has never been enabled syncs
successfully yet never loads. Enable it with the official CLI:

```bash
claude plugin enable <name>@<marketplace>
```

`status` shows the current enabled state, and `sync` warns when a synced plugin is not enabled.

#### Standalone Mode

Works without a registered directory-source marketplace:

```bash
# Auto-detect: run from a repo with .claude-plugin/marketplace.json
cd ~/my-plugins && plugin-cache-sync sync --all

# Explicit source
plugin-cache-sync --source ~/my-plugins sync --all
```

### Automatic checks

Two hooks check what you edit. Both read the source directory on disk, so they see an
edit the moment it lands — no sync, no restart, no cache involved.

| Event | Scope | Check | Cost |
|-------|-------|-------|------|
| `PostToolUse` on `Edit\|Write` | the plugin holding the written file | `claude plugin validate` | ~0.4 s |
| `Stop` | every plugin with uncommitted changes | `validate --strict`, then `claude --plugin-dir <dir> plugin details <name>` | ~1 s cold, ~20 ms warm |

A failure exits 2, so the reason reaches Claude, which fixes it and keeps working. The
turn never ends on a plugin that fails to validate or to load. `Stop` results are keyed
by a content hash, so an unchanged plugin is never re-checked.

The two levels use different strictness on purpose. Mid-edit a plugin is legitimately
incomplete, and `--strict` fails a manifest that merely lacks a description — so the
per-edit check runs plain `validate`, which stays silent on a half-built plugin and still
fails on malformed JSON or malformed frontmatter. `--strict` belongs at `Stop`, where the
work is meant to be finished. A file outside any plugin directory exits immediately.

These hooks never write. They do not sync, and they do not make an edit live in the
running session — nothing can, short of a restart. They answer one question: is what you
just wrote valid and loadable?

Neither check proves the plugin *behaves*. For that, write eval cases and run
`claude plugin eval <dir>`.

### Important

After syncing, **restart Claude Code**. `/reload-plugins` reports success and keeps serving the definitions it loaded at startup, so a synced change stays invisible until you restart.
