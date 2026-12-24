# goalify (archived)

Retired plugin, archived as it was at 2.0.3, its last release. It turned a rough task into the completion
condition of a `/goal` line: end state, proof, constraints, blocker, cap.

## Why archived

The documentation of `/goal` now gives the same rules, and the owner writes a brief with
`claude-meta-tools:mission` instead.

## What replaces it

- The condition: [Write an effective condition](https://code.claude.com/docs/en/goal#write-an-effective-condition).
- A brief judged on its outcomes: `/claude-meta-tools:mission`. It does not write a `/goal` line.

## Installed copies

The marketplace maps `goalify` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `goalify@bengous-plugins` from the user, project and local settings
that enable it
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall goalify@bengous-plugins` does that.

## What left with it

- `hillclimb/`: the runs that tuned the skill on Opus and Sonnet, which were under
  `.claude/hillclimb/goalify/`.
- `goalify/evals/run-eval.mjs` in the ignore lists of `oxlint.config.ts`,
  `scripts/gates/check-lint-config.ts` and `tools/oxlint/lint-contract.json`.
- Its copy of `tools/platform` in `tools/platform/consumers.ts`.

## Original documentation

Turn a rough task into the completion condition a `/goal` evaluator can judge.

goalify produces the `/goal` line; it never does the work.

### Invoke

```
/goalify:goalify <task or draft condition>
```

(The short `/goalify` usually resolves too.)

### Modes

- **Draft-first (default)** — `/goalify <task>`. Infers each clause and asks
  only when two readings of the task give two different end states.
- **Interactive** — `/goalify interactive <task>`. Settles each clause with
  AskUserQuestion, one at a time, recommended answer first.

### Output

One `/goal` line, under 4000 characters, built from five clauses:

```text
/goal <end state>, shown by <proof>. <constraints>. <blocker>. <cap>.
```

- **End state**: one measurable fact that holds when the work is done
- **Proof**: the command Claude runs and the output line that shows it
- **Constraints**: what must not change, and what closes the shortcuts
- **Blocker**: reporting a blocker is an end state of its own
- **Cap**: a turn or time bound

Context the worker needs but the evaluator does not goes in a separate message
to send before `/goal`; goalify says so when there is one.

### Why this shape

The `/goal` evaluator judges the condition against the conversation alone. See
[`skills/goalify/references/design-notes.md`](skills/goalify/references/design-notes.md).

### Install

Registered in this repo's `marketplace.json` as `goalify` (`source: ./goalify`).
After syncing, restart Claude Code.
