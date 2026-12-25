# design-studio (archived)

Retired plugin, archived as it was at 1.1.5, its last release. `/design-studio <url>` scaffolded a
project, then had one agent draw five redesigns of a website in a row, each aware of the ones before.

## Why archived

Claude Code drafts mockups on one canvas natively. The plugin had no remaining user.

## What replaces it

Claude Code's `/design`
([Draft a design canvas](https://code.claude.com/docs/en/artifacts#draft-a-design-canvas)): ask it
for several directions in the brief. Anthropic's `frontend-design` plugin carries the visual advice.
Nothing scaffolds the Vite project the plugin started from.

## Installed copies

The marketplace maps `design-studio` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `design-studio@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall design-studio@bengous-plugins` does that.

## What left with it

Its copy of `tools/platform` in `tools/platform/consumers.ts`.

## Original documentation

Generate 5 unique website redesigns.

### Usage

```bash
/design-studio https://example.com
```

### How It Works

1. Main agent scaffolds project, analyzes original site
2. Main agent spawns ONE designer with all context
3. Designer creates 5 designs SEQUENTIALLY (same context = natural differentiation)
4. User picks favorite
5. Optional: promote to main route

### Key Insight (Theo)

> "When the model within its context is doing multiple different designs with the instruction of making them unique, you're more likely to get unique designs than if you just roll five times because it knows the other four designs."

One agent creating 5 designs in sequence naturally differentiates because it sees its previous work. This beats 5 parallel agents that can't see each other.

### Files

```
design-studio/
├── .claude-plugin/plugin.json
├── commands/design-studio.md    # EXPLICIT orchestration
├── agents/designer.md           # Designer agent template
└── README.md
```

### Future (v2)

- Add iteration loop (user picks favorites -> new designs inspired by them)
- Add `--existing` flag to use current project instead of scaffolding
