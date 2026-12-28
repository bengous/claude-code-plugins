# Claude Code Plugins

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A curated marketplace of Claude Code plugins for development workflow automation.

## Installation

```bash
# Add this marketplace to Claude Code
/plugin marketplace add bengous/claude-code-plugins#main

# Install a plugin
/plugin install <plugin-name>@bengous-plugins
```

`#main` is the release branch. Without it the marketplace follows `dev`, the repository's default branch, where plugins change between two releases. Each release has one page under
[Releases](https://github.com/bengous/claude-code-plugins/releases): the plugins it updates, adds and removes.

## Available Plugins

| Plugin | Version | Description |
|--------|---------|-------------|
| [git](git/) | 2.0.0 | Local history without an editor: commit with an optional issue-closing trailer, interactive rebase, squash by pattern or hash, GPG re-signing of past commits |
| [github-flow](github-flow/) | 5.0.0 | GitHub lifecycle through gh: agent-ready issues, review-ready PRs that show the change in diagrams, images and video, issue and PR triage, and stacked PRs with gh stack |
| [github-flow-hooks](github-flow-hooks/) | 0.1.0 | Hooks for the pull requests of a session: lint a plan before its approval, attach it to the pull request that lands it, and refuse to close a pull request without a comment saying what became of it |
| [repo-bootstrap](repo-bootstrap/) | 2.0.0 | One-shot setup of a GitHub repository for coding agents: one check on every pull request, a trunk no one pushes to, pull requests that merge themselves once green, and a proof that a red one stays out |
| [code-quality](code-quality/) | 3.0.0 | Turn a mistake that must not come back into a control that fails on it: architecture, types, a lint, a test, then a hook |
| [clean-comments](clean-comments/) | 1.1.7 | Audit and clean code comments: protects why/constraint comments, hunts comments that lie |
| [claude-meta-tools](claude-meta-tools/) | 11.0.0 | Agree on an outcome and its proof in plan mode, then have it done, with mission, go past what you would have asked for with ambition, write a product's /verify and prove it on its past bugs with verify-creator, or keep AI slop out of product UI with deslop-ui |
| [claude-settings-manager](claude-settings-manager/) | 3.0.0 | Manage Claude Code settings with JSONC support |
| [agents-bridge](agents-bridge/) | 2.0.0 | Bridge to the OpenAI Codex CLI for cross-model collaboration |
| [understanding](understanding/) | 2.0.0 | Understand a topic, a bug, a Claude Code workflow, or the last reply: minimal explanations, root-cause diagnosis, execution traces, layered recaps |
| [git-sweep](git-sweep/) | 3.7.0 | Git branch and worktree cleanup that proves a branch is contained before deleting it and reports what it kept and why: an interactive sweep that asks first, and an unattended one that frees finished agent worktrees and archives abandoned agent branches under refs/archive/ |
| [architecture-audit](architecture-audit/) | 1.0.1 | Architecture audit that grants the existing code no authority: derive the requirements, design the minimal from-scratch architecture, then classify every component KEEP / SIMPLIFY / REPLACE / DELETE |
| [todos](todos/) | 1.5.0 | Shows the repository's TODOs in a scrolling band above the prompt, newest first: TODO.md items, TODO/FIXME/HACK code comments dated with git blame, and the findings agents record with todos-finding for a batch review; a Mine filter, issue links, picks put in the prompt for Claude, and a toast when one is added |
| [secret-pane](secret-pane/) | 0.3.6 | Claude asks for a secret in a masked box and gets a placeholder: the value stays in the session's memory, becomes real only inside a Bash command, is hidden again in every Bash and Read result and in the prompt, and never reaches the transcript; the mod writes nothing to disk |
| [agent-hooks](agent-hooks/) | 3.2.1 | Quality hooks for Claude Code that a repository opts into with one config file at the top of its git checkout: fixers run on the text before each write, silent when one fails, and Stop lanes check only the files the session changed, with a green cache and a loop guard that lets a stuck turn end |
| [pinpoint](pinpoint/) | 0.5.9 | Point at your running app and talk to Claude: the session's address serves the app with an overlay that picks an element by a click or a zone by a drag, takes a quick label or a note, and keeps each selection in a batch you send at once; the batch reaches the session as a prompt, each element described by its selector, role, accessible name, box and styles, each zone with an image of it |
| [atlas](atlas/) | 0.2.6 | Interactive architecture maps in the browser: zones and bricks laid out by ELK, overview arrows routed by libavoid, typed data files checked by a script, and open points discussed in threads between you and the agent; /atlas:board serves a map's page beside your session and hands what you select there to the agent; /atlas:init draws a repository's first map, each claim citing its lines |
| [griller](griller/) | 0.1.5 | A grill where you answer before you see Claude's recommendation: Claude writes each round of questions in its reply, the chat hides every recommendation, and a pane beside it collects your answers and shows a recommendation only when you peek at it |
| [architecture-map](architecture-map/) | 0.1.3 | Interactive map of a codebase's architecture: every file drawn to scale, every dependency judged by the rules you state, proposed trees to compare, journeys played step by step on their lines of code |
| [factory](factory/) | 0.3.0 | A native software factory for a GitHub repository: the owner labels an issue ready, a claude.ai routine's cloud session ships the pull request, and a blocking review, a tier per change and an owner gate land it with no human in the loop, calling the owner only for a change a revert cannot undo, a sensitive path or a bound it reached (three failed rounds, a third conflict, a force-push, a trunk still red after two repairs); its install skill writes the workflows, the tier rules and the verify hook, and reports the GitHub setup still missing |

See each plugin's README for detailed documentation and usage.

## Development Setup

```bash
git clone https://github.com/bengous/claude-code-plugins.git
cd claude-code-plugins

# Install tools and hooks
mise install && lefthook install
```

Requires [mise](https://mise.jdx.dev) for tool management.

To run a plugin from the checkout, start Claude Code with `claude --plugin-dir <plugin>`: it reads the
source, with no install and no version bump.

## License

MIT License - See [LICENSE](LICENSE) for details.

## Author

**Augustin BENGOLEA** - [@bengous](https://github.com/bengous)
