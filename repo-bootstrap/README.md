# Repo Bootstrap Plugin

Prepares a GitHub repository for coding agents, once. Claude writes, GitHub decides what lands: a change reaches the trunk through a pull request whose check is green, and nothing goes around it.

| Skill | Invocation | What it does |
|-------|------------|--------------|
| `setup` | `/repo-bootstrap:setup` | Sets one check on every pull request, locks the trunk with a ruleset, turns on auto-merge, then plays a red change to show it stays out |

```mermaid
flowchart LR
  A["An agent's branch"] --> P["Pull request"]
  P --> C{"The check"}
  C -->|"green: merges itself"| T["The trunk"]
  C -->|"red: stays open"| P
  A -.->|"direct push: refused"| T
```

It runs only on an explicit call and costs no context in the other sessions. It asks before it changes a setting on GitHub. On a repository already set up, it completes what is there.

Where a repository's users install or deploy from a branch, it also sets a release branch, an earlier commit of the trunk that moves by fast-forward.

## What it leaves to others

| To | Use |
|----|-----|
| Write the instructions agents read | `/init`, which the skill runs when the repository has none |
| Record how to build and run the app | `/run-skill-generator` |
| Have Claude review and follow a pull request | `/ship` |
| Turn labelled issues into merged pull requests, with a review and a gate for risky changes | the [`factory`](../factory/) plugin, whose install sets its own rules: use one or the other |
| Keep submodules up to date | Dependabot, [`gitsubmodule`](https://docs.github.com/en/code-security/dependabot/ecosystems-supported-by-dependabot/supported-ecosystems-and-repositories) |

## Requirements

- GitHub CLI (`gh`), signed in with admin rights on the repository
- A public repository, or a paid GitHub plan: on GitHub Free, a private one has [no rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) and no auto-merge

## Coming from `linear-flow` or `submodule-setup`

Both left the plugin and stay readable in [`archive/repo-bootstrap-legacy`](../archive/repo-bootstrap-legacy/). A repository set up with `linear-flow` works as before; run `setup` on it to have changes go through pull requests instead of pushes to `dev`. The workflows `submodule-setup` deployed keep running.

## License

MIT

## Author

Augustin BENGOLEA (bengous@protonmail.com)
