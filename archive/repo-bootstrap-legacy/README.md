# repo-bootstrap-legacy (archived)

The two skills `repo-bootstrap` shipped before `setup`, archived on 2026-12-24 as they were at version 1.0.6. Kept readable for what they show of how the work changed: from a person who curates and pushes each commit to agents whose changes land on their own once a check is green.

| Skill | What it did | What replaces it |
|-------|-------------|------------------|
| `linear-flow` | A `dev` trunk that people and agents pushed to directly, and a `main` release branch that follows it by fast-forward | `/repo-bootstrap:setup`; the release branch is its `references/release-branch.md` |
| `submodule-setup` | Moved branches into submodules, kept in step by four GitHub Actions workflows, a token, a state file and five scripts, over eleven phases | `git submodule add`, and Dependabot's `gitsubmodule` ecosystem, which opens the pull request that moves each pin |

## Why archived

**`linear-flow`** had small changes pushed straight to `dev` and larger ones landed by pushing the branch onto it, "never the merge button". Its rulesets required no check, so a red commit reached the trunk like a green one, and CI reported it afterwards. That suits one person who runs the tests before each push. With several agents pushing at once, the check has to come before the merge, and GitHub has to hold it.

It also kept GitHub from merging because a server-side merge would leave unsigned commits. GitHub signs the commit of a squash merge.

**`submodule-setup`** automated a layout this repository tried and left. Dependabot now does the synchronisation it was built around, with a few lines of configuration and no token to create for a public submodule:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: gitsubmodule
    directory: /
    schedule:
      interval: daily
```

Its hand-made state file, checkpoints and audit events date from models that lost their place in a long procedure.

## What left with them

- The ruleset that requires signed commits, an option of `linear-flow`: one checkbox in the repository's *Settings > Rules*, and a trap for agents whose commits are not signed.
- The migration of a branch's content into a new repository, phase 4 of `submodule-setup`.

## Installed copies

Nothing to undo. A repository set up with `linear-flow` keeps its rulesets, and the workflows and scripts `submodule-setup` copied into a repository belong to it.
