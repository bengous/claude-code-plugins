# Changelog

What each version of github-flow changed for the person using it, newest first.

## 5.0.0 - 2026-12-27

### Removed

- The `commit-push-pr` skill (`/github-flow:commit-push-pr`) has been archived. Commit first, then run `/github-flow:pr`.
- `github-flow` no longer depends on the `git` plugin, so installing it no longer installs `git`. The `pr` skill no longer points to `/git:commit`, and `stacked-prs` no longer points to `/git:squash`.

### Added

- `pr`: a change in which no flow moves, but whose decision hangs on a relation between parts, now gets one Mermaid diagram with the change coloured. Examples of such a relation: who calls whom, in what order, where a piece of data goes, an architecture or a data model. A text, a value or a local fix gets no diagram. `references/bodies/cross-module.md` shows an example.
- `pr`: `check-pr.ts` now prints `<file>: reminder: no Mermaid diagram. …` on stderr when a body has no diagram. The reminder is not a finding: stdout and the exit code are unchanged. A diagram quoted inside another code fence does not count as a diagram.
- `pr`: when the user asks for one, the skill can publish an HTML page as a GitHub pull request artifact with `gh pr-artifact publish` and then post a comment that says where to find it. The steps are in `references/html-page.md`. This needs the `gh pr-artifact` extension.
- `pr`: `references/mermaid.md` now has rules for readability on a phone:
  - at most three boxes side by side;
  - short labels on the arrows;
  - an `init` line that every `sequenceDiagram` starts with, and at most four participants;
  - the branch the decision hangs on declared first.
- `pr`: the render check now looks at a 390 px wide view. When no browser in the session can open the PR, the skill draws the diagrams on a local HTML page instead. The final report says whether GitHub's drawing of the diagrams was seen.
- `pr`: `.webm` files are accepted as attachments.

### Changed

- `pr`: the base now comes from the pull request already open on the branch, when there is one, before falling back to `dev` or the default branch.
- `pr`: `plugin-dev:skill-reviewer` runs on a hot branch only when it is installed. A commit made during the decisions or review steps now means re-running the proofs it touches.
- `pr`: the worked bodies now show the test command that was run and its output on the base and on the branch.
- `pr`: a video recording now uses a 393×727 size, matching the device's viewport. The doc no longer says that `reducedMotion` in `use` is not forwarded.
- `stacked-prs` now targets `gh stack` v0.3.0, and the command table now describes v0.3.0:
  - `push` pushes all branches or none;
  - `merge` asks for no confirmation outside an interactive terminal, so the skill runs it only when the user asked for the landing;
  - `modify` runs only in an interactive terminal, and the skill gives steps that do without it;
  - `sync` exits 0 even when it pushes nothing;
  - `add` can adopt an existing branch.

  Exit code 9 means stacked PRs are not enabled on the repository.
- `stacked-prs` under the factory gate: the layers are no longer grouped as a stack on GitHub. Each layer is opened with `git push -u origin <layer>` and `gh pr create --head <layer> --base <layer-below> --fill`, replacing `gh stack submit --auto`. `gh stack submit` and `gh stack link` are now on the "never" list along with the rewriting commands. Steps now say `<trunk>` (the repository's default branch) instead of `dev`. The bottom layer is marked ready with `gh pr ready` before it lands. Each later layer arms auto-merge with `gh pr merge <n> --auto --squash`, unless a repository workflow does this.
- `stacked-prs`: in the worktree flow, the first layer is attached with `gh stack init --base <trunk> <branch>`, replacing `gh stack init <branch>`. Each next layer uses `gh stack add <branch>`, replacing `gh stack link <n> <branch>` and the re-import that followed it. The worktree is removed only once the session is over, with `git worktree remove <path>` and no `--force`.
- `stacked-prs`: the merge method is passed on every `merge`. To squash one layer, the skill uses `git reset --soft` and `gh stack rebase --upstack --no-trunk`. The repair table has new moves for "Needs rebase", an empty PR, a stuck commit, a branch rewritten by another session (save local work before `reset --hard`) and branches held by a worktree. On `worktree-handoff.ts` errors, the skill now acts on its own when no choice of the user's is needed.
- `worktree-handoff.ts` creates the branch with `--no-track`, so a plain `git push` no longer suggests pushing onto the base. The `cleanup` command it prints is now `git worktree remove <path>`, without `--force`, so it refuses to remove a worktree that holds uncommitted work.
- Handoff template: sessions push with `git push -u origin <branch>` and run no `gh stack` command. They no longer tick the local epic; they report their state in the final message. Files a session creates in the orchestration folder are deleted with the worktree.
- Requirements now list `gh` 2.99.0 or later (for `pr` image attachments) and `gh stack` v0.3.0 or later.

## 4.0.2 - 2026-12-22

### Changed

- The `stacked-prs` skill now checks for the factory gate with `git ls-files :/.github/factory` instead of `test -d "$(git rev-parse --show-toplevel)/.github/factory" && echo gated`. The repository counts as gated when the command lists at least one file, and it works from any directory of the repository. Only files tracked by git count now, so a `.github/factory/` directory with no tracked files no longer marks the repository as gated.
