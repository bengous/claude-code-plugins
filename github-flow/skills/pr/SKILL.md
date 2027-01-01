---
name: pr
description: Open or update the pull request of the current branch, with a short body in a fixed shape (why, danger, where to start, one view, proof, decisions) that a bundled script checks before it is published, and images attached through gh. Use when the user asks to open, create, submit, update, or rewrite a PR, or to push and open one.
argument-hint: "[--dry-run] [image.png#alt ...] [what the reviewer should know]"
allowed-tools: Bash(git status:*), Bash(git log:*), Bash(git diff:*), Bash(git branch:*), Bash(git restore:*), Bash(git push:*), Bash(gh repo view:*), Bash(gh issue view:*), Bash(gh pr view:*), Bash(gh pr create:*), Bash(gh pr edit:*), Bash(mktemp:*), Bash(${CLAUDE_PLUGIN_ROOT}/scripts/tree-diff.ts *), Bash(bun ${CLAUDE_SKILL_DIR}/scripts/check-pr.ts *), Skill, Read, Grep, Glob
---

# PR

Agents review the pull request first. The body is for the reader who opens it afterwards, human or agent, and has to act on it. It leaves nothing open: every open point is something the next agent reads and loops on.

## Input

`$ARGUMENTS`

- `--dry-run`: no push, no publish; print the title, the base, the body and the attachments instead.
- Paths ending in `.png`, `.jpg`, `.gif`, `.mp4`, `.mov`, `.webm`: files to attach. Alt text may follow the path after `#`.
- The rest: what the reviewer should know, kept as facts in the body. Empty: everything comes from the branch.

## Protocol

`gh pr` or `gh issue` refused with `GitHub GraphQL is not available`, as in a Claude Code cloud session: run the REST form `${CLAUDE_PLUGIN_ROOT}/references/rest.md` gives of each command below, images included.

1. **Branch.** On `dev`, `main`, the repo's default branch, or no branch: stop, show `git status --short`, ask for a branch name; with no user to ask, report `no branch` and stop. Uncommitted changes: stop and say so; the commit comes first.
2. **Base.** The base of the pull request already open on the branch (`gh pr view --json baseRefName`), else `dev` when `origin/dev` exists, else `gh repo view --json defaultBranchRef`. `gh` takes that bare name; `git` and the scripts take `origin/<base>`, since a local branch may be missing or stale.
3. **Evidence.** Read before citing.
   - `git log --oneline origin/<base>..HEAD`, `git diff --stat origin/<base>...HEAD`, and the tests the branch adds.
   - The issue: `Closes #N` in a commit body, else the leading number of the branch name, else none. `gh issue view <n> --json title,body` gives its situations, a *Done when* table or list, which **Proof** answers, and what it rules out, under *Not this* or *Out of scope*.
   - `AGENTS.md` or `CLAUDE.md` for the validation commands and the verify recipe; `GLOSSARY.md` or `CONTEXT.md`, when one exists, for the words that name things.
4. **View.** Settle it before the proof: does a flow or a state move, or does the decision hang on a relation? Then it is drawn, as *The view* under [Body](#body) says.
5. **Proof.** Each situation is run on the base and on the branch, and the body shows the command and what it returned:
   - a new behaviour, or a bug fix from the input that reproduces it: its test red on the base and green on the branch;
   - code that reads an open input (Markdown, a command line): generated inputs, how many ran and how many failed;
   - an edited test: each assertion removed or changed, named, with why the new one is no weaker;
   - the change itself run as its user runs it, when it was: no test shows that, and the `Played:` line of [Body](#body) says it either way;
   - a behaviour the session cannot run: named as not played, with no regression claimed;
   - a change the reader sees (a page, a component, a stylesheet), when the input gave no image: two stills, Before then After, taken with the session's browser from the base (the live page, else the base branch served) and from the branch, in a directory from `mktemp -d`. No reachable base: After alone, and the caption says what it shows. A transition two stills cannot show adds a clip: `references/video.md`.
6. **Decisions.** A file of the diff that the issue rules out, a form the diff leaves open, or a behaviour read but not run whose answer would change the branch.
   - A user in the session: all of them in one `AskUserQuestion`, the option you would take first. An answer that changes the code is committed.
   - No user, a subagent, a `/loop` run or a scheduled task: decide, never ask. A file the issue rules out goes back to its base state in a commit (`git restore --source origin/<base> -- <file>`).
7. **Review.** Only a hot branch: past about 400 changed lines, or a change to authentication, permissions, secrets, input parsing or a hook that guards tools. Run `/code-review medium` against `origin/<base>`, and the agent `plugin-dev:skill-reviewer`, when it is installed and a `SKILL.md` or an `agents/*.md` changed; wait for their reports, then fix and commit each finding, or settle it under **Decided**. A commit made here or in step 6 makes the proofs it touches stale: run them again. The body recaps no review.
8. **Body.** Write it as [Body](#body) says, in a directory from `mktemp -d`, the title after the convention of `git log --oneline -10`, then check it:

   ```bash
   bun ${CLAUDE_SKILL_DIR}/scripts/check-pr.ts <tmp>/body.md
   ```

   Exit 1 lists the findings: fix each and run it again; never publish a body it refuses. Exit 2: a body it cannot read, or a `.github/github-flow.json` it refuses; the message says which. Its `reminder` that the body has no diagram refuses nothing: draw the one that is due, or go on.
9. **Publish.** The skill is the guard: ask nothing. `git push -u origin HEAD`; a rejected push is reported verbatim, never forced. A pull request already open on the branch (`gh pr view --json number,body`) is edited, else one is created:

   ```bash
   gh pr create --base <base> --title "<title>" --body-file <tmp>/body.md --attach '<capture dir>/before.png#<alt>'
   gh pr edit <n> --title "<title>" --body-file <tmp>/body.md --attach '<capture dir>/after.png#<alt>'
   ```

   `![alt](<path>)` in the body becomes the uploaded image when `<path>` is the string given to `--attach`: the absolute path of the capture in both. Images stay outside the repo; the one exception is a cloud session, where `--attach` is refused and `references/rest.md` passes them through two commits of the branch. `--attach` needs gh 2.99.0 or later.
10. **Render check.** A published body with a diagram: look at it as *Checking the render* of `references/mermaid.md` says.
11. **Report.** The title and the URL, and whether GitHub's drawing of a diagram was seen.

An HTML page beside the body: only when the user asks for one, as `references/html-page.md` says.

## Body

Each section is a bold lead-in at the start of its line, in this order, each once; no heading, no other section. Read the worked body nearest the change, for its shape: in `references/bodies/`, `fix.md`, `feature.md`, `ui.md` (stills and a clip), `flow.md` (Before and After diagrams) or `cross-module.md` (one diagram of a relation).

```markdown
Closes #N.
**Why** one sentence: why the change exists.
**Danger** one-way door or two-way door · reach: what breaks if the change is wrong.
**Start at** the test or the contract the reader opens first; for a change across modules, "read in this order:" then the files.
<the view>
**Proof** the situations, before → after, one table row each, one line per cell; the command of each run beside what it returned.
- Played: what ran as its user runs it, where, and what it showed; or "nothing", and why.
- Not played: what no one has seen run. Omitted when nothing is left.
**Decided** choices made that a reader would ask about, never a question. Omitted when empty.
<sub>Written by <the model that wrote the body></sub>
```

- **Danger**: a one-way door cannot be undone by reverting the commit (a migration, a published name, a deleted file someone reads); a two-way door can.
- **Proof** writes a still as `**Before**, <where>:` then `![<what the reader sees>](<capture dir>/before.png)`, the same for After. A changed output (an error message, a printed report) is shown before and after. It repeats no build, linter or whole suite: the checks of the pull request show them.
- **Played** claims no more than what someone saw: the command typed on a real input, the page opened in a browser, the hook or the skill in a live session, the workflow on its host. A test, a build, a hook fed its input by hand or a stand-in is none of these, and stays above the line. The label is written `Played:`, plain, in every language, and the check refuses a body without it.
- The check refuses a question outside code, more than 120 words of prose outside views, tables and code, more than three facts under **Decided** and more than three clips. A repository sets its own caps in `.github/github-flow.json`: `{ "pr": { "proseWords": 120, "decided": 3, "clips": 3 } }`.

**The view** is the smallest that makes the key point clear, always as text, so an agent reads the same facts. Two cases are drawn, whatever the size of the change, the diagram ahead of any other view:

- a flow (a state machine, a loop, a sequence of steps, a handoff between actors), a state or who acts at a step moves, a state added or removed included: two Mermaid diagrams, `**Before**` then `**After**`;
- no flow moves, but the decision hangs on a relation between parts (who calls or needs whom, in what order, where a piece of data goes, which state follows which, an architecture, a data model), a part removed with its links included: one Mermaid diagram, the delta coloured.

Three boxes side by side at most: a phone shrinks a wider diagram past reading. Read `references/mermaid.md` before drawing. A text, a value or a local fix hangs on no relation and gets no diagram. A still is proof, not a view. One other view, alone or under the diagram, never in its place:

| The change | The view |
|---|---|
| Logic, an algorithm | pseudocode as a `diff` |
| Runtime control flow | a call tree, as a `diff` when it changes |
| Moved, added or deleted directories | the tree diff `${CLAUDE_PLUGIN_ROOT}/scripts/tree-diff.ts origin/<base>` prints, or one written by hand from `git diff --name-status` where the script is missing; keep the lines the reader needs, each commented with what it owns now |
| UI structure | a component tree, with the state and module boundaries that matter |
| Contrasts that share no shape | a Before / After table, one line per cell |

Worked examples: `references/views.md`. Keep only the calls, files, props, states and boundaries that answer the reader's question.

**Session line.** Under the footer, rendered by GitHub as nothing:

```markdown
<!-- opened_by: ${CLAUDE_SESSION_ID} -->
```

On an update, keep the `opened_by` line of the current body and put `<!-- updated_by: ${CLAUDE_SESSION_ID} -->` under it, in place of an earlier one. A current body that has none, as `gh pr create --fill` leaves it, gets the `opened_by` line instead. The id names the session to resume (`claude --resume <id>`); in a subagent it is the parent's.

## Style of the body

- Skip all preambles and keep prose brief. A sentence that repeats a view goes.
- Facts read as facts, with their numbers. Uncertainty is settled before the body, never hidden behind "should".
- The reviewer has the diff: paste only the line a decision hangs on.
- Code is named by its file and a symbol in it (a function, a type, a test name), never by a line number, which later commits move.
- The body is in the language of the repository's recent PRs, or of the person it is written for.
- No branch history, no thanks, no summary at the end.

Borrowed text and its licences: `CREDITS.md`.
