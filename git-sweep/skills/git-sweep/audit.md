# Git Sweep Audit

Scan, classify, collect user choices, build manifest, hand off to apply.

Paths: this file lives in `<plugin>/skills/git-sweep/`; the backends live in
`<plugin>/scripts/` — two directories above this file.

Two standing rules:

- Keep every Bash call inside the command heads SKILL.md pre-approves. No
  `; echo $?` suffix, no ad-hoc `grep`/`head` — each extra head falls outside
  the approval and triggers a permission prompt. A failing command already
  reports its exit code in the tool result.
- STOP means stop: report the stated message and end the turn. Do not read the
  backend source, run substitute git commands, or reach a verdict by hand —
  "the audit could not run" is the honest outcome, not "nothing to clean".

## Phase 1: Run audit

Tell the user what is about to happen: if the repo has an `origin`, the audit
fetches it read-only ("Fetching origin…") to refresh remote-tracking refs — it
does **not** prune or delete anything. With no origin it stays fully local: no
network, no ref deletion. Proving containment runs `git merge-tree`, which
leaves unreachable tree objects behind; no ref moves, and `git gc` collects them.

With `gh` installed and the repo on GitHub, the audit also looks for a merged
pull request behind each still-unproven branch: by branch name, then by tip.
Git then checks that the pull request's landing commit is in the base (or in
`origin/<base>`, for a local branch whose base was not pulled yet) and that the
branch adds nothing to the pull request's head: every commit has its patch
there, or the tip is a head the pull request had before a force-push and each
of its commits has a twin among the pull request's own. A twin may differ, as a
conflict resolved at landing leaves it, or as the author trimmed it on the pull
request after that push: the pull request's final content is what counts. A
merge commit the head lacks keeps the branch unproven, since neither comparison
reads a merge. It may fetch a deleted
head from `refs/pull/<n>/head`, with no ref written. Read-only on GitHub, no
writes. Without `gh`, off GitHub, or without `--include-remote`, it makes no
GitHub call and the verdicts are the purely local ones.

Execute the audit script, capturing exit code, stdout, and stderr. Keep
stderr, since the failure reason must stay visible:

```
run `"<plugin>/scripts/git-clean-audit.ts" --include-remote`
  (one plain command, nothing appended;
   when the router's Inputs carry a non-empty `base`, add `--base {base}`)
capture: stdout, stderr

# The backend always emits JSON on failures it can catch. Empty or non-JSON
# stdout means it never started (bun missing, not executable, …) — a case the
# script itself cannot report. Guard before touching .ok:
if stdout is empty OR stdout is not valid JSON:
  STOP — report "audit backend failed" with the exit code from the tool
         result and stderr

audit_json = parse stdout as JSON

# The backend resolves the trunk itself when no base is given (git config
# sweep.base, then origin/HEAD, then main/master/trunk/dev/develop — each checked for
# existence, never HEAD) and reports its choice in audit_json.base. A named
# base that does not exist is its error too. Report backend errors verbatim;
# do not resolve, substitute, or retry a base here.
if audit_json.ok == false:
  STOP — report audit_json.error and audit_json.step
         (for "no trunk branch found": suggest re-running as
          `/git-sweep <branch>`, naming the trunk)

categories = audit_json.categories

# Branches held by a removable worktree are counted twice here (see 2a): this
# number gates "is there anything to do", it is not an operation count.
if every category is empty:
  if audit_json.kept_worktrees is non-empty:
    show the kept_worktrees table of 2a, with the way out of each reason
  STOP — tell user: nothing to clean
```

## Phase 2: Report the findings, then ask once

Initialize the manifest. `base` and the per-branch `oid` are what let apply
re-check, at execution time, that it is deleting the commit the audit judged:

```
manifest = {
  base: audit_json.base,
  worktrees: [],
  stale_worktrees: [],
  branches: [],
  remote_branches: [],
  prune_remotes: false
}
```

**Force flag — one rule for every branch category:**

```
force = (branch.d_refusal != null)
```

`d_refusal` is the audit's prediction that `git branch -d` refuses, measured
against the branch's upstream (or HEAD when there is none). Never derive the
flag from the category. When it is set, show why next to the branch:
"force — not contained in {d_refusal}".

**Proof wording — never claim more than the audit proved:**

| `proof` | Say | Meaning |
|---------|-----|---------|
| `ancestry` | contained by ancestry | nothing is lost, history included |
| `no-merge-delta` | no merge delta | the content is on the base; the intermediate commits are not |
| `merged-pr` | merged by GitHub PR | a merged pull request whose landing commit is in the base holds every commit of the branch, whatever its landing (fast-forward, squash, stack); a commit the pull request changed after the branch was pushed to it counts as held; it does not exclude a revert whose message lacks `This reverts commit` |
| `unproven` | unproven | the test did not conclude — this is **not** proof of absence |

### 2a. Show every non-empty category

Print one table per non-empty category, all of them, before asking anything.
Skip empty categories silently.

`Last commit` is `last_commit_date`; `Subject` is `last_commit_subject`.
Every branch table carries a `Deletion` column: "safe", or
"force — not contained in {d_refusal}".

```
removable_worktrees  | Worktree | Branch | Proof | Untracked files lost |
  Live worktree, no uncommitted changes, branch already contained in the base.
  Removing it is what frees the branch for deletion.
  Last column: `ignored.files` and `ignored.dirs` both named in full, with "…"
  when `ignored.truncated`. Say "none" when both are empty. These are files git
  never tracked — `git worktree remove` deletes them and nothing can bring them
  back. A per-worktree `.env` lives here. Name the directories rather than
  counting them: git collapses a whole ignored tree to one entry, so a
  disposable `node_modules/` and a `data/` holding a local database look
  identical until you read the name.

stale_worktrees      | Path | Branch |
  Registered worktrees whose directory is gone. Removing one drops its
  registration, and with it the worktree's index and HEAD under .git. A
  directory moved by hand is re-attached with `git worktree repair <new path>`
  instead; apply refuses an entry whose directory is back.

merged_local         | Branch | Last commit | Subject | Deletion |

orphaned_worktree    | Branch | Ahead | Last commit | Subject | Proof | Deletion |
  Branches carrying the agent prefix (`sweep.agentPrefix`, default
  `worktree-agent-`) with no worktree. Leftover from parallel agents,
  normally empty — an `unproven` one with `ahead` > 0 was worked on directly
  and holds the only copy of that work.

content_merged       | Branch | Ahead | Behind | Subject | Deletion |
  Say plainly: their content is on {base} (no merge delta), but their commits
  are not — squash, rebase or cherry-pick. A `merged-pr` row says something
  narrower: a pull request carrying all of that branch's work landed in the
  base, and the base may have edited the content since.

stale_remote         | Remote branch | Last commit | Subject | Proof |
  Remote refs carry no `d_refusal` and no force flag — deletion is by lease.
```

**The two worktree categories overlap the branch categories, on purpose.** A
branch whose worktree is removable appears twice: once as the worktree to free,
once in `merged_local` (or `content_merged`) as the branch to delete. Removing
the worktree is a precondition, not a separate outcome. Say so when you show
the tables, and honour the coupling in 2c — `git branch -d` fails with
"used by worktree" if the branch is deleted while its worktree stands.

For `backup` (`categories.backup`), analyze before listing — this is the one
category where a verdict is worth more than a row:

```
for each branch in backup:
  # Full refs: a tag named like the base or the branch would stand in for it.
  log       = run `git log --oneline refs/heads/{audit_json.base}..refs/heads/{branch.name} -5`
  diff_stat = run `git diff --shortstat refs/heads/{audit_json.base}...refs/heads/{branch.name}`

  Recommend DELETE when the work is visibly superseded on the base, or the
  name under the backup prefix (`sweep.backupPrefix`, default `backup/`)
  marks a temporary save — e.g. ship-* or pre-* suffixes — with no recent
  activity. Recommend KEEP when it carries files or work you cannot find on
  the base, or it was touched in the last days.

Show: | Branch | Ahead | Subject | Verdict + one-line reason |
```

Then show what was not touched, with the reason on each line, since a name
without its reason does not tell the user why the branch stayed:

```
kept (local)   | Branch | Reason |
  base | current | protected | worktree:{detail} | dirty-worktree:{detail}
  | unproven:{detail} | too-old:{detail}
  When a merged pull request was found but did not prove the branch, the
  unproven detail ends with a report against its head, the same on kept_remote:
    "…; PR #151: 8/9 commits match its head, 1 modified (3432efd feat: x), 0 missing"
  modified: a commit whose patch differs from its twin in the head, as a
  conflict resolved at landing leaves it. missing: a commit the head does not
  carry, added after the merge or dropped from the pull request. Start any
  look at that branch with those commits, `git show <sha>` against the pull
  request's head; the matching ones are already in it.

kept_worktrees | Worktree | Branch | Reason |   (only if non-empty)
  Display only — it is not carried into the hand-off. Say what each reason
  means, and the way out when there is one:
  locked:{detail}  a lock asks to leave it alone, and git refuses to remove
                   it. With "directory missing", the lock outlived its
                   checkout: `git worktree unlock` then `git worktree remove`.
  prunable:{detail}  the directory is on disk but git lost its link to it
                   (its `.git` file is gone). `git worktree prune` drops the
                   registration, of every prunable worktree at once, and
                   leaves the directory: look inside first.
  unborn:{detail}  its branch has no commit: deleted under it, or an orphan
                   not committed yet. Look before removing it by hand.
  detached:{detail}  on no branch. "clean, HEAD in {base}": nothing at HEAD
                   is lost by `git worktree remove <path>`, but its HEAD
                   reflog goes with it, and a rebase or a bisect in progress
                   looks the same: `git -C <path> status` and
                   `git -C <path> reflog` first. Any other detail: commits or
                   changes on no ref; `git -C <path> switch -c <name>` names
                   the commits.

kept_remote    | Remote branch | Reason |   (only if non-empty)
  Display only — it is not carried into the hand-off.

if --include-remote was passed and audit_json.remote_base is null:
  Say: "No remote deletion proposed: origin/{base} was not found."
```

### 2b. Ask, grouped

`audit_json.ask` says which categories to ask about: every non-empty one, or
fewer when the repository sets `sweep.autoAccept`. Build one question per
category whose `ask` is `true`, then send them **in a single `AskUserQuestion`
call** (the tool takes up to 4 questions). With more than 4 categories, send
successive calls of 4. Do not ask one category at a time. `stale_tracking` is
never asked about — see 2c.

A non-empty category whose `ask` is `false` is one `sweep.autoAccept` answers
for the user: ask nothing, take its Recommended option from the table below, and
say so, one line per category, naming what that option leaves in place. The key
answers these categories only: the others still get their question, and apply.md
still asks before anything runs. When no `ask` is `true`, go to 2c.

A reply that picks no option (the question card dismissed, a message typed
instead) answers only the questions of the call it replies to: map it onto
them, "your recommendations" meaning each one's Recommended option. Ask every
other question, whatever that reply said: consent covers what the user saw.

Each question, with its `header` (12 chars max) and its options:

| Category | header | Question | Options |
|----------|--------|----------|---------|
| `removable_worktrees` | Worktrees | Remove these N finished worktrees and delete the branches they hold? | Remove all (Recommended) / Select individually / Skip |
| `removable_worktrees`, K of N hold ignored files | Worktrees | Remove these N finished worktrees? K hold untracked files that removal destroys for good. | Remove only the safe ones (Recommended) / Remove all / Select individually / Skip |
| `removable_worktrees`, all N hold ignored files | Worktrees | Remove these N finished worktrees? All hold untracked files that removal destroys for good — listed above. | Select individually (Recommended) / Remove all / Skip |
| `stale_worktrees` | Stale wt | Clean up these N broken worktrees? | Clean up all (Recommended) / Select individually / Skip |
| `merged_local` | Merged | Delete these N branches already contained in {base}? | Delete all (Recommended) / Select individually / Skip |
| `orphaned_worktree` | Agent br | Delete these N leftover agent branches? | Delete all (Recommended) / Select individually / Skip |
| `content_merged` | Content | Delete these N branches whose content is on {base}? | Delete all (Recommended) / Select individually / Skip |
| `backup` | Backups | What should happen to these N backup branches? | Accept verdicts (Recommended) / Delete all / Select individually / Skip |
| `stale_remote` | Remote | Delete these N remote branches on origin? | Delete all (Recommended) / Select individually / Skip |

The question templates are written for N > 1; put them in the singular when a
category holds one item.

**No bulk recommendation ever covers a branch that is not proven contained, or
a worktree holding ignored files.** The audit already keeps unproven branches
out of every deletable category, so this bites in one place: a
`removable_worktrees` entry whose `ignored.files` is non-empty. Narrow the
recommended option to the entries with none; removing the rest stays available,
never suggested. When every entry holds ignored files the narrowed option would
do nothing, so recommend choosing one by one instead — never offer a
recommendation that is a no-op.

`backup` is the exception, and only because its recommendation is not bulk: the
verdict is reached per branch by reading its log and diff (2a). Unproven is the
normal state for a backup branch, so weigh `proof` and `ahead` as evidence
there rather than as a veto.

"Select individually" means: send one follow-up `AskUserQuestion`, batching the
items 4 at a time, each a yes/no on one item ("Delete {name}?" — "Delete" /
"Keep", `header` = a short form of the item name). Keep the items answered
"Delete"; the rest are dropped from that category.

### 2c. Map the answers onto the manifest

```
removable_worktrees:
  chosen paths → manifest.worktrees
stale_worktrees:
  chosen paths → manifest.stale_worktrees
  // `git worktree remove` drops each registration: no repo-wide prune, which
  // would also drop the stale worktrees the user chose to keep.

merged_local / orphaned_worktree / content_merged / backup:
  chosen branches → manifest.branches += { name, force: (d_refusal != null), oid }

stale_remote:
  chosen → manifest.remote_branches += { remote: "origin", ref: name without "origin/", oid }
  manifest.prune_remotes = true if any chosen

stale_tracking (categories.stale_tracking):
  if non-empty: manifest.prune_remotes = true
  // Pruning tracking refs deletes no work, so it carries no question of its
  // own — this is the one exception to "one question per non-empty category".
```

Then enforce the worktree coupling, both ways:

```
for each branch in manifest.branches held by a worktree listed in
removable_worktrees OR stale_worktrees:
  if that worktree path is in neither manifest.worktrees nor manifest.stale_worktrees:
    drop the branch from manifest.branches

if any branch was dropped:
  Tell the user, naming them:
    from removable_worktrees — "Kept with their worktree: {names}. Deleting
      them needs the worktree removed first — `git branch -d` refuses while
      it stands."
    from stale_worktrees — "Kept: {names}. Their worktree directory is gone
      but its registration still holds the branch; `git worktree remove
      <path>` releases it."
```

Say it in that turn: these branches are in neither the manifest nor `kept`
(which the audit computed before any answer), so nothing downstream will
mention them again.

Never add a branch to `manifest.branches` from the `removable_worktrees` rows —
those rows contribute the path only. The branch reaches the manifest through
its own category, which is where its `oid` and `d_refusal` live.

Carry `oid` through verbatim from the audit output. A manifest entry without
it is rejected by the backend, on purpose: without the audited commit there is
nothing to re-check at apply time.

## Phase 3: Check manifest

```
total_ops = len(manifest.worktrees)
           + len(manifest.stale_worktrees)
           + len(manifest.branches)
           + len(manifest.remote_branches)
           + (1 if manifest.prune_remotes)

if total_ops == 0:
  STOP — tell user: no operations selected, nothing to do

kept = audit_json.kept
```

## Phase 4: Hand off

Persist the manifest durably so the hand-off survives context compaction, then
move to apply (which reads the saved file — no in-session state required):

```
# Write {manifest, kept} to the fixed repo-scoped path via the audit backend's
# save mode. It validates the shape and writes atomically (tmp + rename).
save = run `printf '%s' '{"manifest": {manifest_json}, "kept": {kept_json}}' \
  | "<plugin>/scripts/git-clean-audit.ts" --save-manifest`
parse save as JSON

if save.ok == false:
  STOP — report save.error (manifest was not persisted)
```

Then Read `apply.md` — same directory as this file — and follow it.
