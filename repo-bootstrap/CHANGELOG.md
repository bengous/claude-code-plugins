# Changelog

What each version of repo-bootstrap changed for the person using it, newest first.

## 2.0.0 - 2026-12-27

### Added

- New `/repo-bootstrap:setup` skill that prepares a GitHub repository for coding agents. It runs only when you call it.
  - It asks two questions first: who merges pull requests (by default no one, and a green pull request merges itself), and whether anyone installs or deploys from a branch that should lag behind the trunk.
  - It sets up one CI check that runs on every pull request and on every push to the trunk. It reuses the repository's own tests, and adds a test when the repository has none.
  - It writes the merge rules into `CLAUDE.md`/`AGENTS.md`, running `/init` when the repository has neither file.
  - It locks the trunk with a `trunk` ruleset with no bypass actors, made of these rules: no deletion, no force-push, changes only through pull requests with squash merges, open review threads hold the merge, and the check must pass. It also turns on auto-merge and branch deletion after merge, and makes squash commits use the pull request's title and description. When a ruleset already targets the trunk, it completes that ruleset instead of adding a second one. It shows you each change and waits for your yes before it touches GitHub.
  - It then proves the lock holds on the open pull request: it breaks a test on purpose, checks that GitHub blocks the merge and that `current_user_can_bypass` is `never`, then reverts the break and checks that the pull request merges.
  - When you answer yes to the second question, it also sets up a release branch (for example `main` behind `dev`). This adds a CI guard that keeps the release branch on the trunk's history, a `release` ruleset, and a release command that moves the branch by fast-forward only.
  - It warns you when the repository is private on GitHub Free, where rulesets and auto-merge are not available.
  - It sends you to the `factory` plugin instead when the repository is meant for that plugin.

### Changed

- The plugin description and keywords now describe agent-ready repository setup.
- Requirements: you need a public repository or a paid GitHub plan, plus `gh` signed in with admin rights on the repository.

### Removed

- The `linear-flow` skill (the dev-trunk/main-release fast-forward model).
- The `submodule-setup` skill, with its scripts, GitHub Actions workflow templates and reference documents.
- According to the README, a repository already set up with `linear-flow` keeps working, and you can run `setup` on it so that changes go through pull requests instead of pushes to `dev`. The workflows that `submodule-setup` deployed keep running. For keeping submodules up to date, the README points to Dependabot's `gitsubmodule` ecosystem.
