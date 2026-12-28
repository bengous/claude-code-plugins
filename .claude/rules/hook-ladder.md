---
paths:
  - ".claude/hooks/**"
  - ".claude/__settings.jsonc"
  - ".claude/agent-hooks.jsonc"
  - "lefthook.yml"
  - ".lefthook/**"
  - "scripts/gates/run-gates.ts"
  - "scripts/gates/check-lint-config.ts"
  - "scripts/releasing/check-plugin-bumps.ts"
---

# Hook ladder

The rungs run from each edit to CI: post-edit, Stop, pre-commit, pre-push,
CI. The post-edit hook applies the safe lint fixes of the edited file; the
agent meets any finding left once, at the end of its turn, not on each edit.

- The post-edit hook (`format-on-edit.ts`) fixes, formats and never blocks.
  A `.ts`, `.js`, `.mjs` or `.cjs` file goes through oxfmt, `oxlint --fix`,
  then oxfmt again: a line oxfmt wraps can need a blank line, and a fix can
  need formatting; the second oxfmt is skipped when oxlint fixed nothing.
  A `.sh` file goes through shfmt. A tool failure stops
  the chain. The hook hands the failure, then the diff of the passes that
  ran, back as PostToolUse `additionalContext`, and nothing about the
  findings left. Claude Code renders a Write or Edit result from the file
  path alone, so `updatedToolOutput` cannot carry code there.
- `--fix` applies the fixes oxlint rates safe, never suggestions or dangerous
  fixes. `bun run oxlint --rules -f json` gives the fix kind of each built-in
  rule and omits JS plugin rules; among the `anti-slop` rules, only
  `require-readable-spacing` has a fixer (`fixable: 'whitespace'` in its
  vendored padding rule). Enabling a rule with a safe fixer changes what
  every edit rewrites.
- The post-edit oxlint reads no types: the hook sets `LINT_WITHOUT_TYPES`,
  which `oxlint.config.ts` answers with `typeAware: false`. With types,
  oxlint loads the whole program to lint one file. A safe fix that needs
  them (`no-confusing-void-expression`, `return-await`) waits for the
  `lint-ts` gate, which reads them; `bun run oxlint --fix <file>` applies it.
  One edit of a clean 124-line file, on the 4 cores of a cloud container
  (`hyperfine`, 12 runs): 451 ms, against 1,267 ms with types.
- The tools run from the checkout of the project's repository that holds the
  edited file: the project or one of its worktrees, told apart from another
  repository by their shared git common dir (`placeOf` in `checkout.ts`).
  Run from the project on a file under `.claude/worktrees/<agent>/`, oxlint
  loads that worktree's `oxlint.config.ts` as a nested config and fails on
  the second `anti-slop` registration. A file of another repository,
  the private `.private/` nested in the project or one a symlink in it points
  to, is not rewritten.
- The Stop hook (`stop-gates.ts`) runs `scripts/gates/run-gates.ts` in the
  checkout of the project's repository around the session's `cwd`, when that
  checkout holds a dirty tree or a commit `origin/dev` lacks, and blocks the
  end of the turn while a gate is red. A repository nested in the checkout,
  an agent worktree under `.claude/worktrees/` among them, is no work of that
  checkout. It blocks once per turn: the Stop that
  follows a block carries `stop_hook_active` and ends the turn. It skips plan
  mode, a main session whose subagent, workflow or teammate still runs, and a
  cloud session, which the verify hooks hold. No subagent is gated on its own:
  the main session's Stop answers for the checkout. The agent-hooks kit runs
  no lane here: `.claude/agent-hooks.jsonc` is empty, and stays for the kit's
  SessionStart, which links `worktree.symlinkDirectories` only into a
  worktree that holds the file.
- A new gate is one `EXPECTED_COMMANDS` entry in
  `scripts/gates/check-lint-config.ts`. `lint-config` then demands its pre-commit job
  and its CI step; Stop and pre-push run it through `run-gates.ts`. A hooks
  module's `validate-<plugin>` and `test-<plugin>` are no entries:
  `expectedCommands` derives them from each catalog plugin whose
  `hooks/hooks.json` names `modules`. `run-gates.ts` runs a module's two only
  when the change reaches its directory (`kitsOf` in `scripts/gates/affected.ts`),
  every module's with `--all`; parity still demands them all.
  The exception is a check of what a push moves: the release guard,
  `scripts/releasing/check-plugin-bumps.ts --pre-push`, on a push to `main`, is one
  line of `.lefthook/pre-push/gates-and-tests.sh`, fed git's pushed-ref
  lines. As an entry it would run at every Stop and on every
  push, red from each plugin change to its release-time bump.
  `checkCommandParity` reads only the pre-commit `run` lines and CI's
  `validate` steps, so that line needs nothing there.
- Tests stay out of Stop: the suites of both tiers take far longer than
  the gates, which run in seconds without a kit (`docs/repo-ops/checks.md`,
  Test tiers).
  pre-push and CI run them, pre-push only the suites HEAD's commits reach
  (`scripts/gates/affected.ts test --committed`).

Known ceilings:

- Claude Code still adds its own "likely a formatter" note to each rewrite,
  right after the diff.
- The rewrite is two formatting passes around one fix pass, not a fixed
  point. `oxlint --fix` skips a fix that overlaps another
  (`no-negated-condition`, then `no-else-return` on one `if`), and the last
  oxfmt pass can create a finding: both wait for Stop.
- A diff over 10,000 characters reaches the agent as a file path and a
  preview: Claude Code caps hook output there.
- The Stop hook caches no result: the gates run again at each Stop of a
  checkout that holds work, after a turn that changed nothing too.
- A red the agent leaves after its one block ends the turn with nothing said
  to the user; the next turn's Stop blocks on it again, once.
- The gates run in one checkout, the one around the session's `cwd`: a main
  session's edits inside an agent worktree are not checked at its Stop.
  pre-commit and pre-push still check them.
- The gates run repo-wide, the kits as far as the checkout's change since
  its merge-base with `origin/dev` reaches, whoever made it: red work of
  another session in the same checkout blocks this one too.
- `claude-code-types.ts` keeps its state in the checkout of the project's
  repository around the SessionStart `cwd`, climbing out of any other
  repository nested in it, else the project: `CLAUDE_PROJECT_DIR` stays the
  launching checkout by design, and `cwd` is the one field that follows
  EnterWorktree. It reads no ref: each installed version starts one run,
  whose fetch decides, and a version the trunk already carries ends as
  `skipped`.
- A subagent ends on a red it made: nothing gates it until the main
  session's Stop, and pre-commit and pre-push still catch it.
- pre-push's gates and tests run on the working tree, not the pushed commits;
  their scope is HEAD's commits since the merge-base (`--committed`), so an
  untracked or uncommitted file widens none. Only the release guard, on a push
  to `main`, reads the pushed commits.
