---
name: stacked-prs
description: >-
  Run a stack of pull requests on GitHub with `gh stack`: create, grow, submit,
  sync, land, repair, and cut a per-layer worktree with its handoff. Use when
  the user talks about stacked PRs, a stack or pile of PRs, `gh stack`, wants to
  split a large change into reviewable PRs that land together, or debugs a stack
  (empty PR "No commits between X and Y", "Needs rebase", local/GitHub
  divergence, a commit stuck under someone else's).
argument-hint: "[gh stack subcommand | symptom | worktree <branch> --base origin/<top>]"
allowed-tools: Bash(gh stack view:*), Bash(git worktree list:*)
---

# Stacked PRs with `gh stack`

A stack is a chain of branches above the trunk, one PR per branch, each PR based on the branch below it. Each PR shows only its own diff. Nothing merges before the end: the stack lands in one operation, bottom to top, except in a repository with the factory gate, where it lands one layer at a time (*Under the factory gate*). Local tracking lives in `.git/gh-stack` (never versioned); the stack object lives on GitHub.

Written against `gh stack` v0.3.0 (`gh stack --version`; `gh extension install github/gh-stack` when it is missing, `gh extension upgrade gh-stack` when it is older, once the user agrees). Where `gh stack <command> --help` disagrees with this page, the help is right. Exit code 9: stacked PRs are not enabled on the repository.

`gh pr` refused with `GitHub GraphQL is not available`, as in a Claude Code cloud session: `gh stack` cannot be installed there. Chain the layers as *Under the factory gate* says, in any repository, with the REST forms of `${CLAUDE_PLUGIN_ROOT}/references/rest.md`.

```
trunk
 └── layer-1      PR → trunk
      └── layer-2 PR → layer-1
           └── …  PR → previous layer
```

## The cycle

| Command | Effect |
|---|---|
| `gh stack init [branches…] [--base <trunk>]` | Creates the stack. Adopts existing branches, bottom to top. |
| `gh stack add <branch> [-m "msg" [-A\|-u]]` | Branches from the top layer, or adopts `<branch>` when it exists. `-m` commits what is staged on it, `-A` everything, untracked included, `-u` tracked files only. While the top layer has no commit, as right after `init`, `-m` commits there and creates no branch: commit the first layer with `git commit`. |
| `gh stack submit [--auto] [--open]` | Pushes everything, creates the missing PRs with the right base, updates existing bases, creates or updates the GitHub stack. |
| `gh stack push` | Pushes active branches at once with `--force-with-lease`, all or none: one rejected branch cancels the others. Skips merged and queued branches. Opens no PR. |
| `gh stack view [--short\|--json]` | State: `✓` merged, `◎` queued, `○` open, `⚠` needs rebase. |
| `gh stack sync [--prune]` | Fetches, reconciles with GitHub, fast-forwards the trunk, cascade-rebases what needs it, pushes atomically. It forces the push only after a rebase of its own: run after `gh stack rebase`, it pushes nothing and still exits 0. Creates no PR. |
| `gh stack rebase [--downstack\|--upstack\|--no-trunk]` | Cascade rebase: each layer receives the tip of the previous one, after a trunk fetch unless `--no-trunk`. `--continue` after conflicts, `--abort` restores everything. Local: `gh stack push` publishes it. |
| `gh stack merge [<pr>\|<n>] --merge\|--squash\|--rebase` | Lands on the trunk, with no confirmation outside an interactive terminal: run it only when the user asked for the landing. `<pr>` lands that PR and those below it; stack number `n`, or no argument, the whole stack. Atomic, all or nothing; a draft refuses it. One method for the whole operation, never per PR. `--squash` squashes each PR into one commit, not the stack into one: three layers land as three commits, each suffixed `(#N)`. `--rebase` keeps every commit of every layer, in order. With a merge queue, the stack joins the queue, which picks the method itself, and a PR it ejects takes out those above it while those below still land. |
| `gh stack checkout <n\|PR\|URL\|branch>` | Fetches a stack from GitHub, even one never tracked locally. |
| `gh stack modify` | Interactive terminal only, so for the user to run: drop, fold, insert, reorder, rename whole layers. Without it: `gh stack unstack`, move the branches with git, `gh stack init --base <trunk> <branches…>`, `gh stack submit --auto`. |
| `gh stack link <n\|branch> <branch…>` | Stacks without local tracking; pushes the branches and opens the missing PRs. `n` first appends to the top of stack `n`. Without `n`, `--base <trunk>` when the trunk is not the default branch: the bottom PR's base moves to the default branch otherwise. Two arguments minimum: it cannot create a one-PR stack. |
| `gh stack unstack [--local]` | Removes the stack object on GitHub and the local tracking; `--local`, the local tracking alone. PRs and branches stay. |
| `up`, `down`, `top`, `bottom`, `trunk` | Navigation inside the stack. |

## The rules

1. One PR per layer, base = the layer below. The CLI sets it; never fix a base by hand with `gh pr edit`, but to move a layer onto the trunk under the factory gate.
2. Branch from the top, never from the trunk nor from the stack base. Two layers cut side by side from the same base conflict on additive files (lockfile, changelog, docs index).
3. One checkout = one session. `add` changes the current branch; `sync` and `rebase` rewrite the SHAs of the whole stack; `sync --prune` moves the checkout when the current branch is merged. Two sessions on one checkout step on each other; parallel sessions take a worktree. A worktree isolates the files, not the branches: `sync` and `rebase`, run anywhere in the clone, also rewrite the layers checked out in other worktrees, and refuse when one of them has uncommitted changes. Run them while no other session works on the stack.
4. After every rebase (`sync`, `rebase`, `modify`): green verification gate, then a check of the produced content, not only of the absence of conflicts: a rebase that reports no conflict can still leave a wrong file behind, and nothing warns about it. A proof written in a PR before the rebase is stale: run it again.
5. No code of the stack reaches the trunk before the landing. Otherwise the PR turns empty ("No commits between X and Y"): a PR shows the gap between its base and its head, and the code is on both sides.
6. `Closes #N` fires only on merge into the default branch. After `merge`, check that the issues closed; otherwise close them by hand.

## Under the factory gate

A repository the factory set up has a `.github/factory/` directory at its root: each pull request there merges alone, under its own checks, by GitHub's auto-merge, and a force-push of its branch stops it as `needs-human`. Look before any step that opens, pushes or lands a layer; this lists its files, from any directory of the repository:

```bash
git ls-files :/.github/factory
```

With no file listed, the cycle above holds. With one, this section replaces the opening of the PRs, every update of a pushed layer and every landing; `init`, `add`, `view`, `unstack` and the navigation stay, for the local tracking. `<trunk>` is the repository's default branch.

The layers are chained by their bases alone, never grouped in a stack on GitHub, which `gh stack submit`, `link` and `sync` do: once the bottom PR of a GitHub stack lands, GitHub rebases and force-pushes every layer above it, and the gate stops them. Layers already grouped: `gh stack unstack` before the first one lands.

```
<trunk> ◀── layer 1   lands under the gate like any pull request
             ◀── layer 2   base moves to <trunk> ─▶ <trunk> comes in by merge ─▶ plain push ─▶ checks run ─▶ lands
                  ◀── layer 3   the same, once layer 2 is in
```

1. Open each layer, bottom to top: `git push -u origin <layer>`, then `gh pr create --head <layer> --base <layer-below> --fill`, `--base <trunk>` for the first. This plugin's `pr` skill comes after, for the title and the body: on a branch with no PR yet it takes the trunk as base. From then on a layer takes new commits only, pushed with `git push`.
2. The bottom layer, based on `<trunk>`, lands like any pull request: ready, not a draft (`gh pr ready <n>`), then its checks, its review, its auto-merge.
3. A layer above stays red on `owner-gate` and `review` while its base is the layer below: expected, push nothing for it and arm no auto-merge on it, which would merge it into the layer below.
4. Once the layer below is merged, read the layer's base: `gh api repos/<owner>/<repo>/pulls/<n> --jq .base.ref`. When it still names the merged branch, move it: `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -f base=<trunk>`.
5. Bring in the last state of the layer below, then `<trunk>`, both by merge: `git switch <layer>`, `git fetch origin pull/<n-below>/head` and `git merge FETCH_HEAD`, which carries every commit the layer below took up to its merge, review fixes included (GitHub keeps that ref after it deletes the branch); a conflict there is resolved so that both hold. Then `git fetch origin <trunk>` and `git merge origin/<trunk>`. The layer below landed squashed, as one commit under another SHA, and this second merge takes its changes on both sides as one; it conflicts where this layer changed the lines of the layer below or the lines beside them: in a hunk where `<trunk>` brings nothing but the layer below, keep this layer's version, which now carries all of it; a hunk where another change of `<trunk>` meets this layer is resolved so that both hold. Then the verification gate and a check of the merged content, as rule 4.
6. `git push`, plain, which only adds commits. The change of base runs no check; the push runs them against `<trunk>`. Then the layer lands as in step 2; arm its auto-merge with `gh pr merge <n> --auto --squash`, unless a workflow of the repository does (`.github/workflows/auto-merge.yml`).
7. The next layer: steps 4 to 6, once this one is in.

When `<trunk>` or a layer takes a commit while the stack is open, the layers above bring it in by merge, never by a rebase: the bottom layer takes `<trunk>` with `git merge origin/<trunk>`; each layer above merges the layer below (`git merge <layer-below>`) as soon as that one takes a commit, a review fix included, then `git push`, so it always carries the whole layer below; a layer above takes `<trunk>` at its own step 5.

Never, on a pushed layer under the gate: `gh stack submit`, `gh stack link`, `gh stack sync`, `gh stack rebase`, `gh stack push`, `gh stack modify`, `gh stack merge`, `git rebase`, `git push --force` or `--force-with-lease`. `submit`, `link` and `sync` group the layers; `rebase`, `sync` and `modify` rewrite every layer above the trunk; `push` and `submit` send a rewritten layer up as a force-push; `merge` lands the layers at once, outside the gate, which judges each alone against `<trunk>`. In the repair table below, `⚠ Needs rebase` there means a merge of the layer below, or of `<trunk>` for the bottom layer, and a rewrite row has no gated form: open a new layer instead.

## What the CLI does not decide

- Draft or ready. `submit --auto` (and every non-interactive terminal) creates new PRs as drafts, and so does `link`. A draft cannot land: once its layer can be reviewed, `gh pr ready <pr>`. `--open` switches every existing PR to ready, not only the new ones: do not add it by reflex.
- Title and body. Without an editor, `submit` takes them from the commit only for a layer of a single commit in a repository with no PR template; otherwise, and always from `link`, the title is the branch name and the body is the template or empty. Write them after, on each layer: `gh pr edit <pr> --title … --body-file …`, or this plugin's `pr` skill.
- Merge method. Pass it each time, the one the trunk's history shows: without a flag, `merge` takes the last one this user used on GitHub, its web page included. It applies to the whole operation: a stack cannot squash one layer and replay another in a single `merge`. Two ways out, and they are not equivalent:
  - Shape the layer before landing, then land once. Squash the commits of that one branch: with no `⚠` in `gh stack view`, `git switch <layer>`, `git reset --soft <layer-below>` and `git commit -m …` (`git rebase -i` has no editor here, and keeps every commit). Then `gh stack rebase --upstack --no-trunk`, without which the layers above keep the old commits, rule 4, `gh stack push`, and `gh stack merge --rebase`. The landing stays atomic.
  - Land in steps, one method each: `gh stack merge <pr> --rebase`, then `gh stack merge <next-pr> --squash`, then the rest. After each step GitHub moves the next PR to the trunk, then rebases and force-pushes the layers above: `gh stack sync` before any commit on them. The price is atomicity, which is the whole point of a stack: a step that fails leaves the layers below it already on the trunk.
- Local/GitHub divergence. `sync` resolves it only in an interactive terminal (remote as source of truth, or delete the GitHub stack then `submit`). Non-interactive, it prints `Sync aborted`, pushes nothing and exits 0: read its output, not its code, and do not force. To keep GitHub's version, `gh stack unstack --local`, then `gh stack checkout <n>`; to keep the local one, `gh stack unstack`, `gh stack init --base <trunk> <branches…>`, then `gh stack submit --auto`.

## Repair

| Symptom | Move |
|---|---|
| `⚠ Needs rebase` | `gh stack rebase`; on a conflict, resolve, `git add`, `--continue` (`--abort` puts everything back). Then rule 4 and `gh stack push`. |
| Empty PR, "No commits between" | The layer has no commit yet: commit, then `submit` again. Or its code is already on the trunk, and there is nothing left to review: take the layer out of the stack. Never rewrite the trunk to bring the PR back; a revert on it leaves the PR empty. |
| Commit stuck under someone else's | `git rebase --onto <base> <excluded-commit> <branch>`, then `gh stack rebase --upstack --no-trunk` from that branch, since the layers above still carry the commit, rule 4 and `gh stack push`. |
| Stack created elsewhere (other machine, colleague) | `gh stack checkout <PR>`. |
| `local stack composition differs from remote` after a `link` | `gh stack link` writes GitHub only. `gh stack unstack --local`, then `gh stack checkout <n>` to re-import. |
| `Branch "<b>" is already checked out in another worktree` | `checkout` and the navigation do not take a branch a worktree holds: work in the path they print. `init` and `add` adopt it from where you are. |
| `branch "<b>" already exists in a stack` | An earlier command already tracked it. Read `gh stack view` before retrying; clear with `gh stack unstack --local`. |
| Merged branches lying around | `gh stack sync --prune`. It deletes the local branches and drops their `origin/…` tracking refs, so `git branch -r` looks clean while the branches are still on GitHub. Delete those on the forge, or turn on the repository's delete-branch-on-merge, which is off by default. |
| Branch rewritten by another session | On that branch, `git fetch origin`, then `git status --short` and `git log origin/<that-branch>..HEAD`: work found there and nowhere else is committed and its ref saved, as in the next row. Then `git reset --hard origin/<that-branch>`. Never `origin/<trunk>`: the stack would vanish. |
| Any manual history rewrite | Save the ref first (`backup/<branch>-<sha>`), `--force-with-lease` only. |

## Parallel sessions: worktrees and handoffs

A handoff is one agent session dedicated to one layer, holding only what that session cannot read in the code, in six fixed sections (template: `assets/handoff-template.md`): required reading, input required from the user, pre-flight, file scope, traps, deliverables. Handoffs live in a gitignored orchestration folder (convention `.gh/`), one per layer at `.gh/handoffs/<branch>.md`, the slashes of the branch kept as folders, with a `README.md` that carries the session order and says which source wins on contradiction. That `README.md` is orchestrator-owned, like a local epic beside it: each is one file symlinked into every worktree, so sessions report their state and the orchestrator writes the line. Two sessions ticking it at once race on the same file.

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/worktree-handoff.ts" <branch> --base origin/<top> [--link .env.local] [--install '<cmd>']
```

`<top>` is the last pushed layer, the trunk for the first one. The script creates the branch and the worktree from the given base, symlinks the orchestration files that exist (an edit to one comes back to the main checkout; a file the session creates there stays in the worktree and is deleted with it), installs the dependencies with the lockfile's package manager (a change that makes to the lockfile is not the layer's), and refuses to run without `--base`, from a worktree, without a handoff, or on a branch already taken. Options: `--dir`, `--path`, `--handoff`, `--link` (repeatable), `--install`. The skill does not pre-approve the call: `--install` runs its value through the shell, so the permission rules of the session decide whether it prompts.

Pass `--install ''` only when the verification gate needs no dependencies. A worktree never shares the main checkout's `node_modules`, and the failure is misleading: a gate run in a dependency-less worktree can die on a registry error, such as a 404 for a tool it tries to fetch, rather than on a missing dependency.

It prints one JSON object. On `ok: true`, report `worktree`, `linked`, `links_missing` when not empty, then print `launch` and `cleanup` verbatim. On `ok: false`, make the move below when it needs no choice of the user's; otherwise, or on any other `error`, report `error` and `detail` and stop:

| `error` | Move |
|---|---|
| `inside-a-worktree` | Run it from the main checkout. |
| `orchestration-dir-missing` | No `<dir>` folder; create it or pass `--dir`. |
| `handoff-missing` | `detail` lists the handoffs available under `<dir>/handoffs/`. |
| `base-not-found` | `detail` lists the ten most recent remote branches. |
| `branch-exists` | Reuse the existing worktree (`git worktree list`) or pick another name. |
| `worktree-path-exists` | `detail` is the path: pass another with `--path`. Removing it is the user's choice. |
| `install-failed` | The branch and the worktree exist: do not run the script again. The install command's own output is above; install by hand inside the worktree. |
| `handoff-not-visible` | The branch and the worktree exist, the symlink did not land; `detail` is the expected path inside the worktree. |

Inside the worktree, the session commits and pushes its branch (`git push -u origin <branch>`), without `gh stack add`. Then, from the main checkout, attach the layer, its worktree still there or not:

| Layer | Move |
|---|---|
| The first one | `gh stack init --base <trunk> <branch>` |
| Every next one | `gh stack add <branch>`, from the top layer, or from the trunk when it carries this one stack |

Each adopts the branch as it is. Then open its PR: `gh stack submit --auto`, or step 1 of *Under the factory gate*. Check `gh stack view` before cutting the next worktree.

Once the session is over, `git worktree remove <path>`: the branch survives. A refusal means files not committed there: they go on the layer or to the user, never away with `--force`.
