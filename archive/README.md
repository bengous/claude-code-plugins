# Archive

What this repository retired, kept as it was: each entry shows a need the marketplace once covered
and what covers it now, most often Claude Code or the model itself. Nothing here is in the
marketplace, and the gates do not read it.

A directory's own README says why it was retired, what replaces it and what left the repository with
it. `git log --follow -- archive/<name>/<file>` reaches the commits made before the move.

## Plugins

| Retired | Plugin | What it did | What does it now |
|---|---|---|---|
| 2026-12-24 | [context-management](context-management/) | Audited the instruction files of a repository | Claude Code: `/doctor prompt-audit` |
| 2026-12-24 | [design-studio](design-studio/) | Drew five redesigns of a website | Claude Code: `/design` |
| 2026-12-24 | [goalify](goalify/) | Wrote the condition of a `/goal` line | Claude Code: the `/goal` documentation |
| 2026-12-24 | [mermaid-diagrams](mermaid-diagrams/) | Taught Claude the syntax of Mermaid | The model |
| 2026-12-24 | [plugin-cache-sync](plugin-cache-sync/) | Refreshed the cached copy of an edited plugin | Claude Code: a local marketplace loads in place |
| 2026-12-24 | [research-tools](research-tools/) | Researched a question, checked a claim | Claude Code: `/deep-research` |
| 2026-12-24 | [software-craft](software-craft/) | Pushed Claude away from generic design answers | The model, and Anthropic's `skill-creator` plugin |
| 2026-12-08 | [vellum](vellum/) | Wrote a plan and had it approved in a browser page | Claude Code: plan mode |
| 2026-12-05 | [claude-orchestration](orchestration/) | Ran a feature through parallel agents | Claude Code: subagents, worktrees, agent teams |
| 2026-11-23 | [git-worktree](git-worktree/) | Created and policed worktrees | Claude Code: `--worktree`, `EnterWorktree` |
| 2026-09-01 | [ship](ship/) | Merged a feature branch locally | Claude Code: `/ship` |
| 2026-08-22 | [plan-review](plan-review/) | Held a plan until several agents had reviewed it | Nothing: the repository never adopted it |

## Skills and commands, their plugin kept

| Retired | Skills | What they did | What does it now |
|---|---|---|---|
| 2026-12-27 | [claude-meta-tools-legacy](claude-meta-tools-legacy/) | Wrote the prompt another Claude would act on | `/claude-meta-tools:mission` |
| 2026-12-25 | [code-quality-legacy](code-quality-legacy/) | Sorted a pull request's comments, audited a lint rule, looked for regressions | [clean-comments](../clean-comments/); Claude Code: `/code-review`, `/verify` |
| 2026-12-25 | [github-flow-legacy](github-flow-legacy/) | Committed, pushed and opened the pull request | `/git:commit` then `/github-flow:pr`; Claude Code: `/ship` |
| 2026-12-24 | [agents-bridge-legacy](agents-bridge-legacy/) | Had Codex attack a change before it shipped | OpenAI's Codex plugin: `/codex:adversarial-review` |
| 2026-12-24 | [claude-settings-manager-legacy](claude-settings-manager-legacy/) | Listed the settings of a Claude Code version | Claude Code: the settings reference |
| 2026-12-24 | [understanding-legacy](understanding-legacy/) | Traced a command step by step | `/understanding:explain` |
| 2026-07-26 | [git-legacy](git-legacy/) | Listed and deleted stale branches, bisected CI runs | [git-sweep](../git-sweep/); nothing for the CI |
| 2026-12-24 | [repo-bootstrap-legacy](repo-bootstrap-legacy/) | Set up a linear history, moved branches into submodules | `/repo-bootstrap:setup`; GitHub's Dependabot |
| 2026-07-26 | [planning-legacy](planning-legacy/) | Drove a plan through a checklist | Claude Code: plan mode |
| 2026-04-23 | [effect-tooling](effect-tooling/) | Audited code written with Effect | Nothing: no project here uses Effect |
| 2026-03-04 | [skill-creation](skill-creation/ARCHIVED.md) | Scaffolded, validated and packaged a skill | Anthropic's `skill-creator` plugin |
