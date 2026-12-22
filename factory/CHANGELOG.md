# Changelog

What each version of factory changed for the person using it, newest first.

## 0.2.2 - 2026-12-22

### Added

- The settings that `install.ts repo` merges into `.claude/settings.json` now include `permissions.deny` rules. They block the usual `gh` and `gh api` spellings that add the owner-only labels `human-approved`, `floor-lifted` and `ready`, whether through `--add-label`, `create … --label` or `labels[]=`. The merge keeps the file's own permissions and adds the factory's rules after the existing deny rules. It refuses a file whose `permissions` is not an object or whose `permissions.deny` is not a list.
- On a public repository, `github.ts plan`/`apply` now set GitHub's interaction limit to collaborators only, for six months. With the limit, only collaborators can comment, open issues and open pull requests. `apply` sets the limit again when none is set, when it is wider than collaborators, or when it ends within 30 days. If GitHub accepts the call but the limit still falls short, `apply` reports `failed` and gives the `gh api -X DELETE` command to run before retrying.
  - When a limit set on the account or organization overrides the repository's, `plan` prints `not yet` with the `gh api` call that sets that limit. That call affects every public repository of the account.
  - When the token cannot read the limit, `plan` prints `not visible`.
  - Private repositories are skipped, and their limit is not read.
- `check.ts` has a new item for the interaction limit on public repositories. It reports `ok` with the end date, or `missing` when no limit is set, when the limit is wider than collaborators, or from 30 days before it ends. The automatic count goes from 19 to 20.
- In the `tier.ts` template, `tier.json` accepts a new optional key, `released`: globs of manifests that mark root directories shipped by a release the owner approves (for example `*/package.json`).
  - A change that stays entirely inside those directories, with no `CLAUDE.md`/`AGENTS.md`, no longer waits on the line cap or on a `human` verdict from the classifier. Instead it is `tier:low` by `release`, and the classifier's verdict stays recorded on the commit.
  - The floor's paths and any failure still hold the change as before.
  - Once two such changes have been reverted (`MAX_UNDONE`), not counting those the owner labelled `floor-lifted`, the old hold comes back.
  - A `released` glob that is not a list or is anchored makes `tier.json` unreadable.
- The install skill now explains when to set `released`, what the interaction limit does, and how to handle its renewal and an account-level limit.

### Changed

- `check.ts` now counts the settings item as installed only when `.claude/settings.json` holds both the factory's hooks and its deny rules. The item is renamed "runs the factory's hooks and holds its deny rules". Existing installs report it missing until `install.ts repo` is run again.
