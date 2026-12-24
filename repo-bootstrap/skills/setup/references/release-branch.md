# A release branch behind the trunk

For a repository whose users install or deploy from a branch, such as a plugin marketplace or a host that follows one. Where a tag or a GitHub Release is what they take, skip this.

```
dev   ──●──●──●──●──●──►   the trunk, pull requests alone
              ↑
main ─────────┘            the release branch, an earlier commit of the same line
```

The names below are `dev` for the trunk and `main` for the release branch: use the repository's own.

## Before step 1: the branches

The trunk is the default branch. When `main` is still the default, create `dev` from it, push it, then, on the user's yes, `gh repo edit --default-branch dev`. Where both exist, this must exit 0:

```bash
git fetch origin && git merge-base --is-ancestor origin/main origin/dev
```

Otherwise `main` holds commits `dev` lacks: merge `main` into `dev` with a merge commit, before the lock. A squash would copy those commits and leave `main` off the line.

## After step 4: the rules

Same call as the trunk's ruleset, on the user's yes, with the name `release`, `"include": ["refs/heads/main"]` and three rules: `deletion`, `non_fast_forward` and the same `required_status_checks`. No `pull_request` rule: a release is a push of commits the trunk already checked.

GitHub accepts there any green commit that follows `main`, one of an unmerged branch included. So a step of CI, with `fetch-depth: 0` and `main` added to the workflow's `push` branches, turns red when `main` leaves the line:

```yaml
- name: Guard main as a prefix of dev
  if: github.event_name == 'push'
  run: |
    git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main +refs/heads/dev:refs/remotes/origin/dev
    git merge-base --is-ancestor origin/main origin/dev
```

## The release

```bash
git fetch origin && git push origin origin/dev:refs/heads/main
```

Add to the instruction file that `main` moves by that command alone, and who runs it. Refused as non-fast-forward, it means someone moved `main` off the line. Never force it: ask the user which side holds the commits to keep.
