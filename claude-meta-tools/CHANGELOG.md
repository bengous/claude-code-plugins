# Changelog

What each version of claude-meta-tools changed for the person using it, newest first.

## 11.1.0 - 2027-01-01

### Added

- `/shift-left [file, rule or mistake]` turns the written rules you pick into checks. With no argument it reads every file the repository gives its agents: `CLAUDE.md`, `AGENTS.md`, `.claude/rules/` and what they import. You can also pass it one file or one rule. When you have just corrected Claude ("Fix this and shift left."), it fixes that mistake and treats it as the only rule, already picked, skipping straight to the build.
- How a run goes:
  - **Sort.** In a throwaway clone with its remote removed, it puts each rule in one of four groups:
    - **held**: something refused a breach it committed there
    - **checkable**: code can tell a breach from sound work without judging
    - **text**: a judgement, a preference or a rule with exceptions
    - **false**: it names a file or command that does not exist
  - **Look for breaches.** It searches the tree and the history for breaches of each checkable rule.
  - **Show what you can act on.** It lists, one line each, the rules that promise a check they do not have, the false rules, and the checkable rules it would leave as text, with its reason.
  - **Ask.** Through `AskUserQuestion`, one question per checkable rule it would take, it shows a breach, the check and what the check costs. It builds no check you have not picked. With no one to answer, it stops after the sort and leaves the repository unchanged.
  - **Build.** It puts each picked check in the earliest place that can hold it: design, type, linter rule, test or script. All of these run at commit and in CI by the same command. It saves Claude Code hooks and deny rules for actions Claude must not take.
  - **Prove.** A check counts as built once it has refused a breach (a real past one where there is one) at commit and by the CI command. Its message must say what to write instead. The whole tree and the last merged changes must pass it. It must add little to commit time, or run in CI alone.
  - **Attack.** A fresh agent with no knowledge of the work then tries to get breaches past the check and to find sound work it refuses.
  - **Trim the text.** It removes from the written rules what the check now holds. It also corrects any rule that promises a check it does not have.
  - **Report.** One line per picked rule, ending with what it did not see run, such as CI itself before a push.
- The README has a `/shift-left` section with usage examples, what a run costs, and how the skill differs from `/doctor prompt-audit`, `/code-quality:correct` and `/verify-creator`. The cost is measured on the plugin's own repository: about sixty rules gave three worth asking about, and the sort took 25 minutes and roughly 300,000 tokens.

## 11.0.0 - 2026-12-28

### Changed

- `/mission` now does the work instead of only writing a prompt. It calls `EnterPlanMode` unless plan mode is already on. It looks up what the files can tell it and asks you what only you know, and what would change the outcome, its proof or its limits, until no such question is left. It then presents a mission as the plan, in place of the usual outline of approach, steps and files. Once you approve, the same session carries it out until the proof has been seen. In a session where plan mode does not block edits, such as a `/plan` sidebar, the skill still tells Claude to hold edits until you approve.
- A mission now aims at about 300 words, one line per point. It covers:
  - the outcome and why it matters
  - your decisions with their reasons, and the options you ruled out
  - facts that took time to establish, and what is still open
  - Claude's own choices, kept apart from yours so you can correct them
  - for each outcome, the proof a plausible shortcut would fail
  - the limits: what must not change, which actions wait for you, and extra work listed but not done
- When a wrong result would be costly, a fresh agent judges the proof against the mission.
- If you ask for a subagent to do the work, the approved mission becomes the prompt the subagent is launched with. Since the subagent can ask nobody, the prompt says what to do about each open point, what it may change and what to return.
- New argument hint: `[--prompt | --review] [request or draft]`. With `--prompt`, `/mission` skips plan mode, asks first what would change the outcome, and answers with the mission alone. That mission is written in your first person and language, for a reader who has none of the conversation, and nothing is started.
- `--review` still returns only the gaps that matter, each with its smallest correction, or says there are none. It no longer combines with a model profile.

### Removed

- `/meta-prompt`: write handoff prompts with `/mission --prompt` instead.
- `/mission`'s `--for opus|fable|sonnet` reader profiles.
- The README's "Which brief" table.

## 10.0.0 - 2026-12-27

### Added

- `/verify-creator [app or path]` writes the `/verify` skill of a product: `verify` for a single-product repository, `verify-<product>` for one app of a monorepo. It proposes the goal in one sentence and waits for your answer. It then drives the product in throwaway clones made with `mktemp -d`, with their remote removed. It keeps only the traps it saw go red on a real past bug, where undoing that bug's fix lets the build and the tests still pass. Finally it hands two or three past bugs and one sound change to fresh `claude -p --model sonnet` agents, which must reach the right verdict with the skill alone. It asks before any step that sends something, publishes or costs money. Run on a product that already has a verify, it keeps what still plays true and corrects only what is false.
- `/deslop-ui [screen, file, URL or request]` strips AI slop from a screen, or builds one without it. For every element it asks one question: what could the user no longer do or decide without it? It looks for four reflexes that produce slop: filling, decorating, narrating, and stopping at the happy path. When asked to clean a screen, it fixes style, copy and layout, and waits for your yes before removing anything that shows data or does something. When building or changing a screen, it holds only its own work to the test and names the slop around it. The project's design system takes precedence. User-invoked only.
- `far-ideas` workflow (`/claude-meta-tools:far-ideas <want>`): asks the `stranger` agent for ideas on a want three times, and each round may not repeat the ideas of the rounds before it. It returns the ideas without trying them. Each run is three Opus calls on your usage, whatever model the session uses.
- `stranger` agent: has no tools and loads no instruction file. Only the `far-ideas` workflow starts it.

### Changed

- `/ambition` now goes past what you would have thought to ask, instead of scaling a task on a 2x–100x ladder. It writes a brief of your want and runs the `far-ideas` workflow, which takes a few minutes; if the workflow fails, `/ambition` reports the error and stops. It checks the ideas against your real files and brings you one in four or five sentences. Then it follows your answer: next idea, refine, or plain plan. It asks one question at a time, only while an answer would change the plan, and builds nothing before you say go.
- The new argument hint is `[--prompt] <what you want, however rough>`. With no argument, `/ambition` takes the last want you expressed in the session. `--prompt` now ends on a prompt for another agent that carries the settled plan.
- `/ambition`'s final report now ends with the access or information it lacked to do the work without you.
- A part of an `/ambition` run that could pass only by weakening a check is still left out and logged in `IMPOSSIBLE.md`. The entry now holds the date, the failing check and why, not the earlier Status/Cause template.
- With no user in the session (`claude -p`), `/ambition` builds what was asked on the answers it would bet on and leaves irreversible actions undone. Its report opens on what it assumed and ends on the idea it would have brought.

### Removed

- `/ambition log` and `/ambition rerun`: `/ambition` can no longer record a failed run with a cause diagnosis or re-test open `IMPOSSIBLE.md` entries.
- `/ambition`'s scaling ladder, blocker sorting, plays and check-design steps.
