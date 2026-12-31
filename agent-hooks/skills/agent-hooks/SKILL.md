---
name: agent-hooks
description: Set up or check the agent-hooks kit in a repository (fixers before each write and Stop lanes on the files a session changed, wired by this plugin). Use when the user asks to add quality hooks to a repo, to write or check `.claude/agent-hooks.jsonc`, to run the hooks doctor or verify, to measure what the hooks inject into the context (noise), when a Stop hook misbehaves (blocks on the wrong files, never blocks, a fixer seems to do nothing), or when a desktop session's worktree lacks the main checkout's `node_modules` or another dependency directory.
argument-hint: "[doctor|verify|noise]"
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/agent-hooks.ts *)
---

# agent-hooks

The plugin's `hooks/hooks.json` wires SessionStart, PreToolUse `Edit|Write`, PostToolUse `Bash`, Stop and SubagentStop to
`${CLAUDE_PLUGIN_ROOT}/agent-hooks.ts`. A git checkout opts in with one file at its top,
`.claude/agent-hooks.jsonc`; anywhere else every hook exits at once, silently. One config per checkout:
a config in a subdirectory or outside git is never read. The commands it names run in the repository the
session started in, its worktrees included, and in another one, a submodule or a repository under the
folder the session started in too, only when Claude Code records that the user trusts it; else the kit
runs none of them and says so once, with how to trust it. Never declare the kit's hooks in a settings
file as well: they would run twice. Everything runs on Bun: without `bun` on the `PATH`, each hook fails
and nothing is checked.

## Set-up

1. Read what the repository already runs (package scripts, formatter and linter configs, CI) and draft
   the config with the user: fixers for what may rewrite a file, lanes for what checks.
2. Save the draft outside the repository, run
   `${CLAUDE_PLUGIN_ROOT}/agent-hooks.ts doctor --config <draft>` from the repository and fix every
   `MISSING` and `FAIL` line; a `WARN` line (a wiring to correct, a fixer the probes had no time to try, a
   linter that leaves a finding in a tracked file) never fails it.
3. Write `.claude/agent-hooks.jsonc` once the user agrees; the kit never writes it. It takes effect at
   once: this session has no photo, so the Stop of this very turn runs the `stop` fixers and the lanes on
   the whole dirty tree. When that tree holds work of the user's, have them commit it or set it aside
   before you write the file.
4. See each lane fail: `doctor` finds a lane's program and never runs it. Put a defect the lane must catch
   in a scratch file it selects and its tool reads, run `${CLAUDE_PLUGIN_ROOT}/agent-hooks.ts verify <file>`, read `fail`,
   remove the defect, read `ok`, and delete the file.
5. When sessions run in worktrees, declare the directories a worktree shares with the main checkout in
   Claude Code's own setting `worktree.symlinkDirectories` (paths relative to the repository's top), in the
   main checkout's `.claude/settings.json` or `.claude/settings.local.json`: Claude Code reads it from
   `~/.claude/settings.json` too, the kit does not. Ignore each in the repository's `.gitignore` with a
   pattern without a trailing slash (`node_modules`, not `node_modules/`): to git a link is a file. The kit
   links them only in a worktree whose own files hold `.claude/agent-hooks.jsonc` and that pattern, so
   commit both on the branch worktrees start from: for `--worktree`, `origin/<default branch>` unless
   `worktree.baseRef` is `head`. Declare only a directory a session reads and runs from, never one the
   repository's own scripts install or build into in each checkout: a write into it (an install, a build)
   lands in the main checkout. `node_modules` is the usual one, except in a repository with workspace
   packages: its links to them are relative, so a worktree would run the main checkout's packages, not its
   own. Install in each worktree there.

## Config

```jsonc
{
  "exclude": ["**/node_modules/**"], // generated or vendored: no fixer touches them, no `files` lane is handed them
  "cap": 3, // blocks in a row, within one turn, before the Stop lets it end
  "fixers": {
    "oxlint": { "on": "**/*.{ts,tsx}", "file": "oxlint --fix --quiet {file}", "loop": true },
    "prettier": {
      "on": "**/*.{ts,md}",
      "exclude": ["plans/**"],
      "stdin": "prettier --stdin-filepath {path}",
      "at": "both",
    },
  },
  "lanes": {
    "lint": {
      "on": "**/*.ts",
      "takes": "files",
      "run": "oxlint --deny-warnings --format=unix {files}",
      "timeout": 60,
    },
    "clippy": {
      "on": "**/*.rs",
      "takes": "project",
      "cwd": "pkg",
      "run": "cargo clippy -- -D warnings",
      "verdict": "note",
    },
  },
}
```

- A fixer has `on` (a glob on the checkout-relative path), exactly one of `file` (rewrites the file it is
  given) and `stdin` (reads the content, prints the fixed one), and optional `exclude`, `loop` and `at`:
  `edit` (default, before each write), `stop` (on the session's files at the Stop) or `both`. Fixers run
  in declaration order, the `loop` ones first until the content settles (5 passes at most), then the
  others once. Placeholders: `{file}` (the path the fixer must rewrite, a scratch copy at an edit),
  `{path}` (the real checkout-relative path), `{root}`, `{pkg}`. A `file` command must hold `{file}`
  and no `{path}`, a `stdin` command no `{file}`: a fixer never touches the real file at an edit.
- A lane has `on`, `takes` (`files`: the changed files it matches, on disk; `project`: runs once when any
  matches, deletions included), `run`, and optional `exclude`, `cwd` (`root`, or `pkg`: once per package,
  from it), `verdict` (`block` default, or `note`: shown to the user, never blocks; the agent reads it only
  beside another lane's block) and `timeout` in seconds (default 60; the fixers and lanes of one Stop share
  about 198, which cut a longer one). Placeholders: `{files}` (a word of its own, never inside one),
  `{root}`, `{pkg}`. The exit status alone decides: on 0 the lane passes and its output is dropped, so give
  a linter the flag that makes a warning fail.
- `pkg` is the nearest directory above the file holding a `package.json` or a `Cargo.toml`, else the
  top of the checkout. A program resolves from `<pkg>/node_modules/.bin`, then the top's, then `PATH`;
  one named with a `/` resolves against the top. A fixer always runs from the top, a lane from the top
  unless its `cwd` is `pkg`. No shell runs: quotes group words, nothing expands.
- An unknown key, an unknown placeholder or a wrong type fails with the file and the key path: at an
  edit as a note to the user, at the Stop as a block.

## What each hook does

- SessionStart: in a linked worktree, first links each directory the main checkout's
  `.claude/settings.json` and `.claude/settings.local.json` declare in `worktree.symlinkDirectories`,
  which Claude Code applies at `--worktree` and `EnterWorktree` but the desktop app's Code tab does not
  apply to the worktree it creates. The link step has its own second from the start of the hook, so a
  slow photo never leaves the worktree unlinked, and it delays the photo by that second at most. Then it
  photographs the checkout around the cwd (its dirty tree), once per session, and removes the scratch
  directories a killed pre-edit left. A declared
  directory the main checkout holds becomes a link to it at the same path in the worktree, unless the
  worktree already holds that path or lacks its parent directory. One git would not ignore as a link (a
  pattern with a trailing slash ignores only a directory) is not linked, and a note tells the user which
  pattern to write. A settings file that is not valid JSONC, a `worktree` that is not an object, a
  `worktree.symlinkDirectories` that is not an array of paths, or a declared path outside the
  repository stops the linking and is a note too; an absent settings file declares nothing. A session
  in the main checkout links nothing.
- PreToolUse: photographs the edited file's checkout at the agent's first edit there, then runs the
  `edit` fixers on a copy of the new content in `.agent-hooks-XXXXXX/` beside the file, so a tool finds
  its config and ignore files as for the real file, and hands Claude Code the result as `updatedInput`
  (`agent-hooks: fixed and formatted <path> before writing`). A fixer that fails or is missing says
  nothing, and the others still run: a `stdin` fixer's output counts only on exit 0, a `file` fixer's
  rewrite counts whatever its exit, since a linter that fixed what it could exits non-zero on the rest.
  An Edit the fix would undo is left alone. The write is recorded as the session's, with the content it leaves.
- PostToolUse `Bash`: records as the session's the files Claude Code says the command changed. It runs in
  the background, so no command waits on it, and where no directory above the cwd holds the config, a shell
  test ends it before Bun starts.
- Stop and SubagentStop: in each checkout the agent photographed, and for the main session the one
  around its cwd, the changed files are the uncommitted ones that differ from the photo, or the whole dirty
  tree without one. A file that still holds exactly what another session left there is left out, unless this
  session wrote it too. Edit and Write prove a write. So does a Bash command's list, unless a session that
  had already edited the file is recorded leaving the same content: that one alone answers. In doubt the
  file stays in. The `stop` fixers run on them, then the lanes. It blocks while the agent makes progress on its failing set (a changed set, or fewer
  diagnostic lines), at most `cap` times in a row within a turn; then it lets the turn end with a note. A set left red is remembered across turns: the next
  turn's Stop only notes it until the set changes or loses lines. When a Stop "never blocks", read the
  `last stop` line of `doctor`: `fail` is such a set, `skipped` a lane handed no file (committed, excluded
  or another session's), and `ok` or `green` over a known error a command that exits 0 on it. A lane green
  for the same HEAD and dirty tree is not run again. It says nothing in plan mode, or while the main session
  waits on a subagent, workflow or teammate. A
  subagent keeps its own state, `<session>.<agent_id>`, and is measured only where its own edits
  photographed. A git call or lane that runs out of the hook's time is reported as a failure. A Stop
  whose state cannot be saved never blocks: it tells the user, report included.
- State: `$XDG_STATE_HOME/agent-hooks/`, `~/.local/state/agent-hooks/` without that variable, or the
  directory `AGENT_HOOKS_STATE_DIR` names; one file per agent and checkout, and one log of writes per
  session and checkout, pruned after 7 days.

## Commands

Each is an argument of `${CLAUDE_PLUGIN_ROOT}/agent-hooks.ts`, run from the repository.

- `doctor [--config <file>]`: the checkout, the config's validity (`--config` checks a file from
  elsewhere against the cwd's checkout), each fixer's and lane's program or `MISSING`, each fixer tried
  on a copy of one tracked file per extension it selects (five at most), the Claude Code wiring, a photo's
  timing and the last Stop. `FAIL fixer <name> fails on <path>: <first line> (exit <n>)` is a fixer the
  hooks keep silent on: a formatter handed a file its own ignore file excludes, a missing parser, or a
  linter that leaves a finding and lacks `"loop": true`, the one to add. A `loop` fixer that exits non-zero
  is a `WARN`. `MISSING` also names a `bun run <script>` whose package has no such script. The wiring line
  reads the user's and the project's settings files alone: a plugin enabled by managed settings or
  `--plugin-dir` shows as not enabled, with nothing to correct. Exit 1 on a config that does not read
  and on any `MISSING` or `FAIL`.
- `verify [--all] [files...]`: the Stop fixers and lanes now, without the green cache or the deadline,
  on the uncommitted files the Stop of the session that runs it would check. From a terminal, outside any
  session, on those changed since the last main session saved in the checkout started, whoever changed them.
  `--all` takes the whole dirty tree, named files run as named. A `scope: (empty)` or a lane `skipped`
  checked nothing, and still exits 0. Its fixers rewrite the real files, as at a Stop. Exit 1 when a
  blocking lane fails.
- `noise [--days N]`: from the Claude Code transcripts of the last N days (default 7) whose cwd lies in an
  opted-in checkout, the count and characters of what the kit's hooks put in front of the agent
  (block reasons, and the `additionalContext` of older versions) and the user (`systemMessage`), the Stops
  by outcome, and each lane's share of the reports. Aggregates only.

## Ceilings

- A file the session committed is out of the scope: neither the Stop nor a bare `verify` checks it. Run
  `verify <files>` before the commit.
- Two sessions in one checkout: a `project` lane (a type check, `cargo clippy`) reads the whole tree, so it
  still blocks a session on an error in the other's file; nothing tells whether that error comes from this
  session's own change. A worktree per session avoids it.
- Claude Code lists the files a Bash command changed in auto and bypass permissions modes, when it has
  Claude edit through Bash, or in every mode with `"bashEditDiffEnabled": true` in the user's settings;
  never for a command that failed or ran in the background, for a git command that moves the working tree
  (`git checkout`, `git stash`), nor for PowerShell. A file a session writes without a list blocks every
  session of the checkout, but in two cases. Another session edits it next: that one alone answers for it.
  Or another session's listed command was running: the file passes for that session's, which alone is
  blocked, and still answers for it, with the writer, once the writer edits it. A file listed for one
  command of each of two sessions passes for the one's that had edited it before.
- A session that ended leaves its errors behind: no `files` lane blocks another session on a file it wrote,
  a `project` lane still does.
- Agents of one session, its subagents included, see each other's changes since their own photo.
- A subagent that writes through Bash alone has no photo, so its SubagentStop checks nothing.
- A session without a photo of its cwd's checkout is measured over the whole dirty tree there, and
  blocks at most once per failing set: it cannot tell its work from what it found.
- `.claude/worktrees/` and nested repositories are out of the scope: each is a checkout of its own.
- After an update that changes the format of the state, a saved one reads as absent: the session loses its
  photo and is measured over the whole dirty tree.
