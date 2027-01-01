---
name: verify
description: "Verify a change to this repository by running it: the suites and the gates the change reaches, then the changed thing itself, a hook fed its input, a script run on a case, a hooks module's kit, a server answering a request. Use when a change is about to be pushed or reported done, before a pull request is opened, and again after any later edit."
---

# Verify a change

A passing suite says the tests pass. Verifying means the changed thing ran and did what the change says. Do both, in this order, from the repository's root.

## 1. Install

In a fresh clone:

```bash
bun install --frozen-lockfile
```

Before a change under `pinpoint/` or `atlas/`, that plugin's own dependencies too, `<plugin>` being its directory:

```bash
bun install --cwd <plugin> --frozen-lockfile --ignore-scripts
```

An install the network refuses is a blocker to name, not a step to skip: the suites below need it.

A cloud session clones shallow, and the release tests read the history. When this prints `true`:

```bash
git rev-parse --is-shallow-repository
```

complete the clone before the suites:

```bash
git fetch --unshallow origin
```

## 2. The suites and the gates the change reaches

```bash
bun ./scripts/gates/run-gates.ts
```

```bash
bun ./scripts/gates/affected.ts test
```

`run-gates.ts` prints nothing when every gate passes. `bun ./scripts/gates/affected.ts print` shows which units the change reaches. Both measure from `origin/dev`: fetch it first when the clone is old.

## 3. Run the changed thing

Scratch files go in a directory `mktemp -d` prints, never in the repository.

| What changed | Run it | A good result |
|---|---|---|
| A hook script, a plugin's or one under `.claude/hooks/` | Write the JSON Claude Code would send it to a scratch file (its tests hold examples), then `bun <hook> < <scratch file>`, or `bash <hook> <arguments> < <scratch file>` | The exit code and the output the change means: 0 and no output when it lets the call through, 2 and its message on stderr when it blocks. A change to when Claude Code runs it, or to what it is handed, is played in [a real session with no login](../../../docs/plugin-testing/sessions.md#a-real-session-with-no-login) |
| A script or a CLI, under `scripts/` or in a plugin | Run it on a case the change is about, in a scratch git repository when it reads or writes one, with its `--dry-run` when it has one | The output the change means. Never run it against GitHub or against `origin`: a script that pushes, tags, labels or comments is verified by its tests and its dry run, and one a workflow runs in the trial repository too, below |
| A hooks module: `todos`, `secret-pane`, `pinpoint`, `atlas`, `griller` | `claude plugin validate <plugin>`, then `claude plugin test <plugin>`. In a project's thread the second answers "hooks modules are turned off here": `run-gates.ts`, in section 2, ran both for each module the change reaches | Both exit 0 |
| A server or its page: `pinpoint`, `atlas` | Start it as the plugin's `AGENTS.md` or `README.md` says, request the changed route with `curl` | The response the change means |
| The text of a skill, a command, an agent or a rule | `bun ./scripts/gates/validate-frontmatter.ts --all`, then run once, as written, each command the text tells the model to run that writes nothing outside the clone | The gate exits 0 and each command runs as the text says |
| A workflow under `.github/workflows/`, or a script one runs against GitHub | Play it on GitHub, in the trial repository, below; of `ci.yml`, only what a green pull request does not run, such as its step for a red `test` | What GitHub shows there is what the change means |
| Documentation alone | Nothing to run | `none` |

### On GitHub, in the trial repository

The tests of a workflow answer it with a fake `gh`. Unless it is played before, in `bengous-labs/factory-native-trial`, GitHub first runs it on `dev`, after the merge.

1. A cloud session attaches the repository with `add_repo`, `access` set to `push`. Clone it beside this one and branch from its `main`.
2. Copy there, under the same paths, the changed workflow and the scripts it runs. Remove the trial's other workflows but `ci.yml`: its `review.yml` calls a model. Edit only what the trial lacks:

   | Here | In the trial |
   |---|---|
   | `pull_request_target` | `pull_request`: GitHub runs the first from the default branch alone, and refuses it to this public repository |
   | `dev` | `main`, whose ruleset wants every review thread resolved, and `test`, `review` and `owner-gate` green; in a checkout's `ref`, the branch of the pull request |
   | `schedule`, `workflow_run`, `issue_comment` and any other event GitHub starts from the default branch alone; a pull request in conflict, on which `pull_request` never runs | `push`, with the fields of the event the job reads written in as values |
   | The App's token, `environment: factory` | the job's own `github.token`, with the permissions the step needs, also in a script that mints the App's itself |
   | A model's answer; a login the code compares, such as Renovate's | a fixed answer, in the shape the next step reads; your own login |

3. Open a pull request there to `main`, with `trial, do not merge` in its title, for each situation the change meets. Count among them the pull requests this repository really gets: a session's, a release's (`release/…`), Renovate's (`renovate/…`), a draft, one with a review thread open, with `test` red, in conflict, pushed to again. For each, read first who merges it here and who hears of it: the change must leave that so.
4. Read what a person would see: the comments, the recap, the labels, the threads, `draft`, `mergeable_state` and `auto_merge`, and what the job printed (`gh api repos/<owner>/<repo>/actions/jobs/<id>/logs`). A green run shows only that no step failed. A bug fix is played twice: the version of `dev` shows the bug, the change does not.
5. Close the pull requests: the runs stay, and the `Played:` line links the one that shows the change. Nothing merges meanwhile, since the trial's own `owner-gate` never reports.

The trial is as public as this repository: what a pull request may not say here, a trial does not show there. What a stand-in hid, such as the App's rights or the real event, is a `Not played:` line, read on `dev` after the merge.

## 4. Prove it

What the pull request's **Proof** shows: for each situation the change meets, the command run and what it returned, as a fenced block of the command and its output, or a table row per input. Run each one before the pull request; the review costs a round for every finding a run would have shown.

| The change | Run | **Proof** shows |
|---|---|---|
| Code that reads an open input: Markdown, a command line, a JSON a hook receives, a file a user writes | A scratch script, in the `mktemp -d` directory, that feeds the parser generated inputs, a few hundred from a fixed seed, the edge cases among them: empty, one character, unclosed, nested, repeated, non-ASCII, CRLF, the longest the format allows. It asserts what holds for every input (no throw, a round trip, an invariant the change states) | The generator's command and what it returned: inputs run, failures, each failing input and its fix |
| A new behaviour | `bun ./scripts/verify/proof.ts red-green <test file>... [-t <test name>]`, with any new helper or fixture the test reads, or their directory, among the paths | Its output: the test red on the base, green on the change. Exit 1 when the base passes it: the test proves nothing, rewrite it |
| An edit of an existing test | `bun ./scripts/verify/proof.ts assertions` | Each assertion among the lines it lists, every hunk of an existing test that removes or changes a line, named, with why the new one is no weaker. One that is weaker is put back |
| A bug fix | A test whose input reproduces the bug, written before the fix, then `proof.ts red-green` on it | The input, and the output: red on the base, green on the change |
| A behaviour section 5 names, which this container cannot play | Nothing here | Named as not played, by its cause: no regression is claimed for it |

`proof.ts` measures from the merge-base with `origin/dev`; `--base <ref>` names another. It copies the given paths into the base's tree and runs `bun test` there and in the working tree: it prints each failure line under its run. A red base whose only failure is an import error, `Cannot find module` or `Export named … not found`, proves no bug: it names a path the copy lacks, or a function the base has under another name. Pass that path too, or name the test whose code the base has with `-t`. A new script or module is red on the base that way alone, and **Proof** says so.

### A reader who did not write it

Its author reads past what it left out. Once the change stands as you would push it:

```bash
bun ./scripts/verify/proof.ts reader
```

It prints a prompt, or why no reader is due: the change adds few lines, or the branch had its reading. Start one `general-purpose` agent with the prompt, the title filled in, and nothing of your conversation. Wait for its answer and check each line yourself: correct the ones that hold, and leave a preference or a case no caller produces. The session's report says what it found and which lines you left.

An agent that another session started has no tool to start one. It commits the change, records nothing, and ends its report with the prompt: that session starts the reader, then takes the change from there.

## 5. What this cannot show

A panel, a band, a toast, a skill's flow in a live session and anything in Claude Desktop need a live session: the `field-test` skill plays them on the owner's machine, with tmux and the desktop app, which a cloud session has not. Name a change to one of those in the session's report, so the owner plays it.

A cloud session's container fails some tests the code passes on CI and on the owner's machine. `affected.ts test` stops at its first red run, so where the change reaches them, run the next runs by hand to get their numbers. Name each of these in the session's report as not run in the container, by its cause; the pull request's `test` job runs them.

| The container | Fails | As |
|---|---|---|
| has no IPv6 | `pinpoint/server/serve.integration.spec.ts`, the `[::ffff:127.0.0.1]` address | 502 for 508 |
| runs as root, past every file mode | the tests of a file or a folder the process cannot read, write or rename: atlas's `cli.integration.spec.ts` and `inventory.integration.spec.ts`, pinpoint's `a seq that does not read` | a read or a write that succeeds where the test made it fail |
| has a PID 1 that reaps no orphan | `agents-bridge/scripts/codex-run.integration.test.ts`, `cancel also stops the commands codex started` | the killed child left a zombie, which still answers a signal 0 |

A session that starts with a message from `cloud-tools.sh` runs in an environment whose cache ran another `.github/factory/setup.sh` than the clone's, which the hook then ran, or whose setup or tool install failed: quote the message in the session's report, and name there each test or gate the missing tool kept from running.

## 6. Report

In the session's report: each command run and its result, with numbers (tests passed, exit codes), and what section 5 left unplayed. For a change with nothing to verify, the gates that ran, with their count. The pull request body repeats no suite or gate, which its checks show; its **Proof** shows the runs of section 4, says on its `Played:` line what ran as its user runs it, or that nothing did, with the link of its run in the trial repository for a workflow or a script one runs, and names what section 5 left unplayed (`github-flow/skills/pr/`).

## 7. Record it

Last, once sections 2 to 4 ran on the change as it now stands, from the repository's root:

```bash
bash .claude/hooks/require-verify.sh verified
```

It records the working tree as verified. In a cloud thread of a project, git holds the push of a commit whose tree is not recorded: commit the tree whole, and after a later edit run the sections it reaches again, then this. Never run it for a change those sections did not see. Outside a cloud session it does nothing.
