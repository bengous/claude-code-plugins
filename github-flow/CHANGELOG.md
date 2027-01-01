# Changelog

What each version of github-flow changed for the person using it, newest first.

## 5.1.0 - 2027-01-01

### Added

- New `references/rest.md` for Claude Code cloud sessions, where the GitHub proxy refuses GraphQL, so `gh pr`, `gh issue`, `gh label` and `gh repo view` stop with `HTTP 403: GitHub GraphQL is not available from Claude Code sessions`. It gives the `gh api` form of each command the skills name, including `gh pr ready` and `gh pr merge --auto` through the proxy's `ccr/` routes. Lists stop at 100 items, and the next page is fetched with `-f page=2`.
- `issue`, `pr` and `triage`: when `gh pr` or `gh issue` is refused with `GitHub GraphQL is not available`, the skill runs the REST form that `references/rest.md` gives for each command.
- `pr`: in a cloud session, where `--attach` is refused, images reach the pull request through the branch. They go in one commit that the next commit removes, and the body links them by the first commit's SHA. `references/rest.md` warns that these images stay readable for good (by anyone, on a public repository) and that a capture showing a secret or personal data must be left out. It also says to leave the images out when the repository does not squash-merge, and to attach a still instead of a clip.
- `stacked-prs`: in a cloud session, `gh stack` cannot be installed. The skill chains the layers by their bases, as *Under the factory gate* describes, using the REST forms.
- `pr`: `check-pr.ts` has a new `played` check. It refuses a body whose **Proof** section has no `Played:` line, with the message ``no `Played:` line under **Proof**: `Played: <what ran as its user runs it, where>`, or `Played: nothing, <why>`. A test is no such run.`` The line may be a list item. It does not count inside a code block or under another section, and `Replayed:` or "were played:" inside a sentence do not count either. A body with no **Proof** section gets only the `missing` finding.
- README: a new *In a cloud session* section. Enable the plugin on your claude.ai account (claude.ai/customize/plugins, **Add marketplace** `bengous/claude-code-plugins`, then add `github-flow`) rather than in the environment's setup script. A plugin installed in the container and having a hook makes a claude.ai project thread refuse its skills (anthropics/claude-code#114226), and it takes the place of the account's plugin of the same name.

### Changed

- `pr`: the **Proof** section of the body shape now ends with `- Played: what ran as its user runs it, where, and what it showed; or "nothing", and why` and `- Not played: what no one has seen run`, which is omitted when nothing is left. It no longer ends with "what was not played". `Played:` covers only what someone saw run: a command typed on a real input, a page opened in a browser, a hook or skill in a live session, a workflow on its host. A test, a build, a hook fed its input by hand or a stand-in does not count. The label is always written `Played:`, in every language.
- `pr`: the evidence step now includes the change itself run as its user runs it.
- `pr`: the worked bodies in `references/bodies/` now include `Played:` and `Not played:` lines.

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
