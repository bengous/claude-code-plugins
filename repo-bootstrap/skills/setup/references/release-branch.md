# A release branch behind the trunk

For a repository whose users install or deploy from a branch, such as a plugin marketplace or a host that follows one. Where a tag or a GitHub Release is what they take, skip this.

```
dev   ──●──●──●──●──●──►   the trunk, pull requests alone
              ↑
main ─────────┘            the release branch, an earlier commit of the same line
```

The names below are `dev` for the trunk and `main` for the release branch: use the repository's own.

## Before step 1: the branches

The trunk is the default branch, `dev` here. Where there is no `dev`, create it from `main` and push it. Where there was one, this must exit 0:

```bash
git fetch origin && git merge-base --is-ancestor origin/main origin/dev
```

Otherwise `main` holds commits `dev` lacks: merge `main` into `dev` with a merge commit, before the lock. A squash would copy those commits and leave `main` off the line.

Then, when `main` is still the default branch, and on the user's yes: `gh repo edit --default-branch dev`.

## In steps 1 and 2: the guard and the rule

GitHub will accept on `main` any green commit that follows it, one of an unmerged branch included. So the workflow of step 1 also runs on `push` to `main`, and a step of it, with `fetch-depth: 0`, turns red when `main` leaves the line:

```yaml
- name: Guard main as a prefix of dev
  if: github.event_name == 'push'
  run: |
    git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main +refs/heads/dev:refs/remotes/origin/dev
    git merge-base --is-ancestor origin/main origin/dev
```

Add to the instruction file that `main` moves by the command of *The release* alone, and who runs it, as the user answered.

## After step 4: the lock of the release branch

Read what already holds `main`, as step 3 does for the trunk. When a ruleset targets it, complete that one; else make a new one, with the name `release` and `"include": ["refs/heads/main"]`. It takes three rules: `deletion`, `non_fast_forward` and the same `required_status_checks`. It takes no `pull_request` rule, and one found there goes: a release is a push of commits the trunk already checked.

Show the user the ruleset, and each rule that goes, and wait for a yes before either call.

## The release

Once the check is green on `dev`'s last commit, which GitHub asks of it:

```bash
git fetch origin && git push origin origin/dev:refs/heads/main
```

Refused as non-fast-forward, it means someone moved `main` off the line. Never force it: ask the user which side holds the commits to keep.
