# github-flow-legacy (archived)

A skill of the `github-flow` plugin, retired because it only ran two others in order. Archived rather
than deleted so the prompt stays readable.

## Contents

```
skills/
  commit-push-pr/SKILL.md   # ran git:commit, then github-flow:pr
```

## Why archived

It saved one command and cost a dependency: every user of `github-flow` got the `git` plugin
installed with it. The dependency left with the skill.

## What replaces it

- `/git:commit`, then `/github-flow:pr`. Asked to commit and open the pull request, Claude runs both.
- [`/ship`](https://code.claude.com/docs/en/ship-command), in Claude Code: it commits, pushes, opens the
  pull request, reviews it, then watches it.

A copy of the `git` plugin installed as that dependency stays installed and enabled.
`claude plugin prune` removes it when no other plugin needs it
([Plugin dependencies](https://code.claude.com/docs/en/plugin-dependencies)); to keep it,
`claude plugin install git@bengous-plugins`.
