---
name: setup
description: "Prepare a GitHub repository for coding agents: one check on every pull request, a trunk no one pushes to, pull requests that merge themselves once the check is green, then a proof on a real pull request that a red change stays out. One-shot; the rules it leaves live in the repository."
disable-model-invocation: true
---

# Set up a repository for agents

An agent's change reaches the trunk through a pull request whose check is green, and GitHub holds that rule, not the agent. Claude Code's docs ask for [a branch rule the run can't bypass](https://code.claude.com/docs/en/best-practices#let-claude-run-without-you) before anything runs unattended, and leave setting it to you. The trunk is the repository's default branch, `<trunk>` below.

## Before you start

- **A private repository on GitHub Free**: no ruleset holds its trunk, and it has no auto-merge. When `gh repo view --json visibility --jq .visibility` says `PRIVATE`, ask which plan its owner has. On Free, say so before any other step: the repository goes public, its owner takes a paid plan, or you stop after step 2 and the user merges each pull request, with nothing on GitHub to keep a red one out.
- **A repository meant for the `factory` plugin**, issues that become merged pull requests with no one in the loop: its install sets its own check and rules. Stop here and use it.

Ask the user both questions at once:

1. **Who merges?** By default no one: a green pull request merges itself. Or the user merges each by hand, or teammates approve, and how many. Agents open pull requests under the account they are signed in with, and GitHub lets no one approve their own: a user who works alone and requires one approval blocks every pull request.
2. **Does anyone install or deploy from a branch** that should lag behind the trunk? Only on a yes, ask who moves that branch, and read [references/release-branch.md](references/release-branch.md) now: its first section says which branch is the trunk.

## 1. The check

On a new branch. The check is one command that runs what the repository has, its tests first: reuse its own, and add no tool it lacks. A repository with no test gets one, on what the program must never break, since a check that tests nothing is always green. Where it is red on the trunk today, repair that on this branch first.

A CI workflow runs that command on `pull_request` and on `push` to `<trunk>`. The job the lock will require:

- runs on every pull request: a workflow skipped by a `paths` filter leaves its check pending, and the pull request waits for ever;
- has one name: a matrix reports one check per cell. A last job that gathers them takes `if: always()` and fails unless each result it `needs` is `success`: skipped after a failure, it would count as passed.

## 2. The instructions

No `CLAUDE.md` and no `AGENTS.md`: run `/init`. In the file, replace whatever says how a change reaches `<trunk>`, such as a rule to push to it or never to use the merge button, by these facts, in the repository's words, and nothing more:

- the check's command, run before each push;
- a change reaches `<trunk>` through a pull request, and GitHub refuses a push to it;
- how it merges: `gh pr merge --auto --squash` right after `gh pr create`, or who merges it.

Commit, push, open the pull request.

## 3. The lock

Lock only once the check is green on that pull request. `gh run list --branch <branch>` gives the id of its run. Red, `gh run view <run id> --log-failed` says what to repair. With no log, GitHub never started the job, and `gh run view <run id>` says why, such as a payment to settle, which only the user can clear.

Read the check's name and the App that reports it. Copy them, never guess: a required name that nothing reports blocks every pull request.

```bash
gh api "repos/{owner}/{repo}/commits/{branch}/check-runs" --jq '.check_runs[] | [.name, .app.id] | @tsv'
```

Read what already holds the trunk, rulesets then the older branch protection, which answers 404 when there is none:

```bash
gh api "repos/{owner}/{repo}/rules/branches/<trunk>"
gh api "repos/{owner}/{repo}/branches/<trunk>/protection"
```

GitHub applies all of them together, the strictest winning. When a ruleset of the repository already targets the trunk, complete that one (`PUT` on `rulesets/<id>`, the whole body, its other rules kept) instead of adding a second.

Show the user the settings and the ruleset, say that it binds them too, and wait for a yes:

```bash
gh repo edit --enable-auto-merge --delete-branch-on-merge \
  --enable-squash-merge --squash-merge-commit-message pr-title-description
gh api -X POST "repos/{owner}/{repo}/rulesets" --input - <<'EOF'
{
  "name": "trunk",
  "target": "branch",
  "enforcement": "active",
  "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
  "bypass_actors": [],
  "rules": [
    {"type": "deletion"},
    {"type": "non_fast_forward"},
    {"type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "required_review_thread_resolution": true,
      "allowed_merge_methods": ["squash"],
      "dismiss_stale_reviews_on_push": true,
      "require_code_owner_review": false,
      "require_last_push_approval": false
    }},
    {"type": "required_status_checks", "parameters": {
      "required_status_checks": [{"context": "<name>", "integration_id": <app id>}],
      "strict_required_status_checks_policy": false
    }}
  ]
}
EOF
```

- `pr-title-description`: each pull request is one commit of the trunk, with its title and its body. GitHub's default lists every commit of the branch instead, the break of step 4 among them.
- `bypass_actors` stays empty: an agent acts with the user's account, so an exception for the user is one for every agent.
- `required_review_thread_resolution`: a comment left open on a line holds the merge, which is how the user stops a pull request.
- `strict_required_status_checks_policy` stays false: true wants each branch up to date with the trunk, and an auto-merge waits for someone to update it. The run on `push` shows two changes that break only together.

## 4. The proof

A lock that reads right can still let a red change in, so play one on the open pull request:

1. Break a test on purpose, commit, push, and wait until the check is red. `gh run view <run id> --log-failed` must show that test failing: a job that never started is red too, and proves nothing. Green means the check tests nothing: back to step 1.
2. `gh pr merge --auto --squash`. `gh pr view --json state,mergeStateStatus` must say `OPEN` and `BLOCKED`. When the user or a teammate merges, run `gh pr merge --squash` instead, which GitHub must refuse.
3. `gh api "repos/{owner}/{repo}/rulesets/<id>" --jq .current_user_can_bypass` must say `never`.
4. Revert the break and push. The check turns green and the pull request merges with no other gesture, or waits for the merge or the approval the user chose. Its commit on the trunk does not mention the break.

Report what each of the four showed. Where one showed something else, the lock does not hold: name it, fix it, play the four again.
