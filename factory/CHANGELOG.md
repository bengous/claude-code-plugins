# Changelog

What each version of factory changed for the person using it, newest first.

## 0.3.1 - 2027-01-01

### Added

- `check.ts` now also accepts a `.github/factory/setup.sh` that names `github-flow@synced`, the copy of the plugin on the owner's claude.ai account. It still accepts the template's `install_plugin` step (`claude plugin install` with `github-flow@bengous-plugins`). The item is now called "installs the github-flow plugin, which a cloud session does not install from the settings, or names the claude.ai account's copy, github-flow@synced". Its fix now also offers this: when the owner added the plugin at https://claude.ai/customize/plugins, add a comment to `setup.sh` that says so and names `github-flow@synced`.

### Changed

- In the `owner-gate.yml` template:
  - The job now has `timeout-minutes: 15`.
  - The "Install Claude Code" step installs a named version, `@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION` with `CLAUDE_CODE_VERSION: 2.1.358`, instead of `npm install -g @anthropic-ai/claude-code`. A Renovate comment (`datasource=npm depName=@anthropic-ai/claude-code`) marks the version, so a new release reaches the gate through a pull request.
- `check.ts` now gives an item it cannot read its own line, with the reason, instead of a `missing` line with a fix:
  - Before: `missing  <item> (not visible: <reason>): <fix>`. Now: `not visible  <item>: <reason>; run check.ts from a terminal whose gh may read it`.
  - Such a line gives no fix, because the setting may already be in place. One fix it no longer prints is `gh secret delete AGENTS_APP_KEY`, for a repository secret it could not look for.
  - The auto-merge and squash merge items now give "GitHub does not show this setting to this token" as their reason.
  - When any item is not visible, the last line adds `; N not visible` after the counts by kind.
  - The exit code stays 1 while an item is missing or not visible. The usage text now says so.
- The install skill now tells Claude to change nothing for a `not visible` item, since it may be in place, and to have the owner run `check.ts` in his own terminal. Its report now lists each line still `missing` or `not visible`.
- The README now describes the `not visible` lines of `check.ts`.

## 0.3.0 - 2026-12-27

### Changed

- **Breaking:** the factory no longer uses the labels `blocked`, `blocked-by-trunk` and `floor-lifted`, and `github.ts plan`/`apply` no longer create them.
  - When something outside the issue stops a Worker, `worker.md` now has it replace `in-progress` with `needs-human` instead of `blocked`.
  - `dispatch.yml` now has `issues: write`. When the owner labels an issue `ready` and the issue carries `needs-human`, it takes that label off before firing the routine. If the removal fails, it logs a warning and fires anyway.
  - `trunk-red.yml` no longer restarts issues labelled `blocked-by-trunk` when the default branch turns green. It no longer has the `OWNER` variable.
- **Breaking:** in the `tier.ts` template, `LIFT_LABEL` is now `human-approved`, no longer `floor-lifted`.
  - A reverted `tier:low` pull request's kind gets past the floor again only when the owner adds `human-approved` to it, by his own hand and with no app, after its revert merged. A `human-approved` given before the revert lifts nothing.
  - The floor's reason now says "until the owner puts human-approved on #N itself".
  - The search for reverts now fails with "the revert #N shows no merge" when a result has no merge date.
- The deny rules that `install.ts repo` merges into `.claude/settings.json` no longer cover `floor-lifted`.
- In the `CLAUDE.md` sections template:
  - Claude now asks the owner only about a choice that is hard to undo, or that changes what the program does for its users beyond what the issue asks. This replaces "changes what the tool measures".
  - The rule against adding owner labels now names `human-approved` alone.
- `require-verify.sh` now copies the git index with `cp -p`. It now catches an edit that keeps the file's size and lands in the same second git last read the file, as in a cloud session's git settings. A new test shows that this edit was missed before.
- `install.ts` now says, for a refused file: "to take the template's, remove it and run again: --force overwrites every file that differs".
- `check.ts`:
  - It looks for `review-relaunch.ts` and `signed-check.ts` at the path their workflow runs them from, and suggests writing that script when it is missing.
  - It counts a factory hook as installed when a script that `.claude/settings.json` runs on the same event runs that hook, as when two Stop hooks are joined in one.
  - Its fixes now tell you to remove the file and run `install.ts repo` again, and no longer suggest `--force`. This includes the `trunk-red.yml` CI fixes.
  - It no longer checks that the CI workflow runs on `merge_group`.
- `github.ts`:
  - The ruleset step in `plan` now spells out what the ruleset enforces: every change through a pull request, no force-push, no deletion, squash alone, a code owner's review on the paths of `CODEOWNERS`, the checks, resolved threads, and no bypass actor, so the owner is held too.
  - `apply` now prints, after its steps, what still waits for the owner or what the token cannot read.
  - The guide's gestures changed:
    - Decline the GitHub Actions workflows that `/install-github-app` offers.
    - Add each API key as a network secret of the cloud environment.
    - The routine's Edit is in the menu next to its name.
- The install skill:
  - Allowed tools: only `github.ts plan` and `guide` run without asking, so `apply` now asks first. `claude -p` runs without asking only for `/verify` and `--cloud` calls. The `~/dotfiles` routines check is gone.
  - It stops before writing anything on a private repository under GitHub Free, or on a default branch with a merge queue, and asks the owner.
  - It never passes `--force`: remove a refused file and run again to take the template's.
  - It runs `/verify` with `--permission-mode auto`.
  - It handles three cases for an existing routine: none, a short prompt, or an old prompt to update after the merge. It gives detailed `RemoteTrigger` create values, then a `get` to confirm them.
  - Other new guidance:
    - Use network secrets for API keys.
    - The tier floor follows only relative JavaScript and TypeScript imports.
    - What to do when a repository has no merged pull requests.
    - The exit codes of `tier.ts replay --record`.
    - A new prompt for reading the first run's session-start hook output.
- `ARCHITECTURE.md` and `LIFECYCLE.md` now describe the labels and rounds this release uses.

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
