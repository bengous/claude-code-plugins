# Changelog

What each version of vellum changed for the person using it, newest first.

## 0.18.5 - 2026-12-06

### Changed

- The mermaid runtime dependency is updated to v12.4.1.

Internal changes besides: the Claude Code types are regenerated from Claude Code 2.1.337, and the hook runtime and its test fixtures are changed to match them. The development dependencies are updated: @playwright/test to v1.65.2 and @types/react to v19.3.3.

## 0.18.4 - 2026-11-23

### Changed

- The plan reviewer now puts issues that don't block the plan under Advisory. Before, it was told to flag only serious issues, so it left out smaller problems it had found.
- The runtime dependencies are updated: zustand to v5.1.0 and mermaid to v12.3.0.

Internal changes besides: the agent rules, `AGENTS.md` and `CONTEXT.md` now state the design without dates, commit ids or dated measurements. The test dependencies are updated: @playwright/test to v1.65.1 and axe-core to v4.14.1.

## 0.18.3 - 2026-11-02

### Fixed

- Unsent comments are no longer lost when the review's draft is cut short mid-write, for example by a full disk or a killed server. The draft is now written to a scratch file and renamed over `.review/draft.json`, so a failed write leaves the last saved draft in place. On Windows, the save now retries while a program such as a virus scanner holds the file. Before, that made the save fail.
- The server now writes `plan.md`, the version files, the notes and the channel's identity in the same way, as whole files. A reader or the file watcher can no longer pick up a half-written plan or version as the plan under review. Appends to the channel and the journal still happen in place.
- Approving a plan now also removes any scratch file the draft left behind. Before, a server killed between the write and the rename could leave one that was carried into the final directory.
- When a step fails and is rolled back, a file that existed before the step is no longer removed just because the server couldn't check it, for example a file Windows holds or one the server can't read. The step now fails before it writes.
- The build's read of the current commit now fails clearly when git's output is lost, instead of reading it as empty. A git missing from the PATH is reported as "git is not on the PATH".

Internal changes besides: the server and scripts now use the plugin's copy of the shared platform helpers for renames, git calls and error checks. A boundary test checks which folders may import them, and a lint rule rejects any new whole-file write done in place.

## 0.18.2 - 2026-10-26

Internal changes only: the zustand dependency is updated to v5.0.16.

## 0.18.1 - 2026-10-26

### Fixed

- While vellum holds a session, the bands that other mods draw below the prompt (cache-clock, todos or any other) show again. Before this fix, vellum's line replaced them.
- When the hook behind `mcp__vellum__submit` or `mcp__vellum__state` fails, the call is now denied with `vellum failed on <tool> (…); retry the call`. Before, it fell through to Claude Code's permission prompt and then failed with "no tool.call hook answered".

Internal changes besides: the plugin API types follow Claude Code 2.1.308, where the lock's ask on a rule-approved shell command is stamped with vellum's name and goes to a person. In CI, the tests that start a process or a server run as a separate integration tier with a longer time budget. A test now checks that every tool hook keeps its failure handler.

## 0.18.0 - 2026-10-20

### Changed

- Only you can start vellum now, by typing `/vellum:start`. Claude no longer starts the review on its own, and it no longer starts one when another agent, a peer session or a subagent asks for a plan review. vellum is a review between a human and an agent, and `/vellum:start` now works the same way `/vellum:stop` already did. The descriptions of the start skill and of the plan-reviewer agent say this, and the README no longer says the skill triggers itself.

Internal changes besides: in CI, a failed end-to-end test is retried once, and a test that passes on its retry is tracked in an issue labelled flaky.

## 0.17.9 - 2026-10-19

Internal changes only: the code and tests follow oxlint 1.88 and every dependency is pinned.

## 0.17.8 - 2026-10-14

### Fixed

- From Claude Code 2.1.299 on, a subagent Claude starts while answering the reviewer (an Explore search, say) no longer drops that answer from the grill's transcript: Claude Code now announces a subagent's turns to the plugin too, and vellum took the subagent's turn for Claude's own.
- From Claude Code 2.1.301 on, when a session's organization settings keep vellum from returning every shell command to the project's root, vellum's log says so instead of staying silent.

Internal changes besides: the plugin API types follow Claude Code 2.1.301, and a developer rule names the proposal beside the steps.

## 0.17.7 - 2026-10-13

`/vellum:stop`, run after Claude said one sentence describes the diff and proposed it, is the go-ahead: Claude implements that diff instead of waiting for a second request. Internal changes besides: the developer rules name the page's selectors and the proposal as it is.

## 0.17.6 - 2026-10-13

Internal changes only: the plugin API types follow Claude Code 2.1.296.

## 0.17.5 - 2026-10-13

Internal changes only: the review page runs on React and Zustand instead of Preact, and looks and behaves the same.

## 0.17.4 - 2026-10-08

Internal changes only: tests, docs or refactoring.

## 0.17.3 - 2026-10-07

Internal changes only: tests, docs or refactoring.

## 0.17.2 - 2026-10-07

### Fixed

- The lock refuses a plan path that names a network share (`//host/share/...`) before asking where it lands. On Windows, such a path could pass as a file of a local project while the write went to the share.

## 0.17.1 - 2026-10-02

### Changed

- Claude Code's npm `latest` channel loads vellum without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`; an older build, `stable` included until it catches up, still needs it.

### Fixed

- When the reviewer's answer reaches Claude as a prompt, the grill records Claude's answer again.

## 0.17.0 - 2026-09-29

### Added

- None of these, in the Next step window, declines every step Claude proposes, with an optional note.
- Claude can ask where the planning session stands, through `mcp__vellum__state`.
- A page left open across a plugin update reloads itself once it meets the new build.

### Changed

- A `plan.md` written while a grill is open is kept back, and the pill says what holds it; no version is recorded until the hold falls.
- Escape during a proposal or a grill question pauses it instead of losing it: the page says Paused, and the reviewer's answer reaches Claude as a message.
- Claude no longer proposes to write the plan once `plan.md` exists.
- An approval is refused while `plan.md` changed since the version under review, and asks a confirmation under a hold.
- Every refusal names its reason, in the page and to Claude.

### Fixed

- End grill clicked while the review loads waits for the draft's saving, instead of refusing and leaving the grill open.
- A first load the server does not answer is reported in the page again.

## 0.16.0 - 2026-09-25

### Added

- A Review button in the page runs the plan reviewer agent on the version under review; its verdict is written to `reviews/` beside the plan.
- A running plan review holds the page until its answer arrives or a grace period passes, and giving up on a run stops its agent.

## 0.15.1 - 2026-09-25

### Fixed

- Vellum now runs on Windows, with its test suites green there.

## 0.15.0 - 2026-09-25

### Added

- Choose, in a mockup, adds the chosen option to the draft, marked and shown as a card there; the one Send button takes it along.

## 0.14.6 - 2026-09-25

### Changed

- Claude proposes the next step from its own extension and waits for the reviewer's pick, instead of the grill carrying it; the grill now keeps its own questions separate from that proposal.

## 0.14.5 - 2026-09-25

### Changed

- One draft, one Send: batches no longer lock, no answer is preselected, and a grill question waits for the reviewer to press Send.

## 0.14.4 - 2026-09-25

### Changed

- Everything Claude receives from the review now travels through one channel, `.review/channel.jsonl`, replacing the earlier relay.

## 0.14.3 - 2026-09-24

### Added

- A comment on a mockup element tells Claude the element's heading, name and opening tag.

### Fixed

- An element's description holds even against the mockup's own global scripts, and an older draft keeps its comments.

## 0.14.2 - 2026-09-24

### Added

- A mockup gets `artifact-design`'s fundamentals when the session has that skill, minus claude.ai's own page contract.

## 0.14.1 - 2026-09-24

### Fixed

- Holding Control from before the composer had focus no longer blocks the pointer.
- Settings opens on its own, shows the full commit, and reads the build fresh at each opening; the commit shown comes only from a repository that actually tracks the plugin.
- When the plugin is installed at the same path twice, the entry updated last is the one that wins.

## 0.14.0 - 2026-09-23

### Added

- A gear in the bar opens Settings, with About Vellum as its first section, showing the running plugin's version and commit.

## 0.13.0 - 2026-09-23

### Added

- An open grill is a panel beside the documents, its transcript readable as a document of its own; the page's body is now composable panes, so an extension can add a panel.
- Claude's proposal appears as a modal the reviewer answers, never popping up while the reviewer is typing; declining reaches Claude as a prompt.

### Changed

- The grill becomes a proposal you answer: its phase (working, asking, idle or stopped) is read off its file, one question shows at a time under chips for each round, with a recommended answer or your own, and End grill returns to the plan under a notice of what was decided.

### Fixed

- Many grill-answer edge cases: stray backslashes, multi-line or malformed questions and titles, quoting in the transcript, doubled clicks on Send or End grill, round numbering, and refusing a grill_ask with no recommendation.
- The comments panel now folds at once instead of sliding, pane gutters sit correctly next to the rail or the comments, and a proposal landing mid-typing or mid-modal no longer disrupts the reviewer.

## 0.12.2 - 2026-09-23

### Fixed

- A worktree-isolated agent keeps its own working directory: the extensions' tool.call hook now names its tools.
- A mockup label test's Control key handling is fixed once the composer has focus.

## 0.12.1 - 2026-09-23

### Fixed

- A comment on a line that only the reviewer's edit held is now removed along with that edit, the same way Discard edit already did.
- A line added beside a changed line, or below a plan missing its final newline, is now attributed to the right edit.
- Removing an edit-only line with Done keeps the comment on it instead of losing it.

## 0.12.0 - 2026-09-23

### Added

- A band above the prompt shows where the plan stands and links to the page.
- The plan reviewer agent names lines and quotes in its findings, and a parser reads its verdict.

### Fixed

- The lock also downgrades a rule-approved Monitor or PowerShell command back to the person, as it already did for Bash.
- A mockup comment whose dragged word anchor is gone falls back to its element, and dragging over a repeated word marks the right one.
- Discard edit no longer removes a passage or comment whose range extends beyond the edit itself.
- Split-view Markdown panes keep their own highlights instead of bleeding into each other.

## 0.11.4 - 2026-09-22

### Fixed

- Tool descriptions correctly say they belong to vellum planning.
- The comment sheet keeps its diagrams, focus and picks across events.
- A dragged comment mark now takes a box per line.

## 0.11.3 - 2026-09-22

### Added

- Commenting from the keyboard, and a mockup overlay that follows the pointer.

### Changed

- The composer's kept draft text is now scoped per document, instead of one draft shared across all of them.

### Fixed

- Clearing a card's edit no longer loses the last words typed.
- The notes popover's Approve button waits while the approval is in flight.
- The editor's typing stays tied to the version it was typed on.
- The grill's banner leaves focus alone, greys out Start when it isn't usable, fails without throwing, and its refused sends survive a reload.
- A card's undo now matches its decision (Done vs. Discard edit) and restores nothing on a locked page.
- A failed rename no longer offers a Retry approval while the editor is open.
- A replaced line is now followed correctly, and a removed passage keeps its version's lines and can come back.
- A code block's added lines are highlighted correctly under the code.

## 0.11.2 - 2026-09-22

### Added

- Edits and changes are tracked, with notices derived from the current state, and the draft carries whatever is typed into it.

### Fixed

- The skip link's target now takes focus.
- Two previews stopping together no longer fight over the plans folder.
- A popover closes with Escape from anywhere on the page.
- The rail ignores the second click of a double click.

## 0.11.1 - 2026-09-22

### Added

- A layout gutter for handles, a status bar, and landmark regions in the shell.
- Popovers, placed near their target inside the pane.

### Changed

- The colour palette is reworked to keep its contrast ratios in both light and dark themes.

## 0.11.0 - 2026-09-22

### Added

- A mockup now takes a drag as well as a click to comment, and responds to the "C" key.

### Changed

- One Comment switch, off by default, replaces the separate Select and Pinpoint modes.

### Fixed

- The working directory used is the project's own; a link that led outside it no longer does.
- The lock no longer misreads a backslash as a path separator on POSIX systems.
- A composer whose place was lost to a reload stays where it was.
- A drag now only counts as the primary mouse button's, and a click alone still picks nothing when no place was chosen.

## 0.10.1 - 2026-09-21

### Fixed

- The lock asks the file system where a path actually lands, on every platform, fixing a long Windows path (`\\?\C:\...`) that slipped past it and a Windows bug that denied every write, including the working directory.
- On a narrow window, the comments panel no longer covers the rail's fold handle, and a folded rail now says what it hides.

## 0.10.0 - 2026-09-21

### Added

- The document rail can fold, via a handle labelled "Documents".

## 0.9.4 - 2026-09-21

### Fixed

- The plugin now names its own JSX runtime, so the installed page builds correctly.

## 0.9.3 - 2026-09-21

### Fixed

- A link to the working copy now shows the plan in place instead of opening a new tab, and reads the working copy before a name that only another document ends with.

## 0.9.2 - 2026-09-21

### Fixed

- Nothing under `.review/` shows up any more as a file the plan can cite.
- The sheet's fourth row is held correctly, and a failed transcript load names the file it failed on.

## 0.9.1 - 2026-09-21

### Fixed

- A failed load of the grill's blocks now reaches the banner, and a Markdown document that fails to load says so where the wait indicator was.
- A selection bug in the Markdown view no longer breaks the mouse-up handler.
- The preview follows the review wherever it was moved.

## 0.9.0 - 2026-09-21

### Added

- The page can be served on any directory of documents, working from a copy it takes away.
- The document plate shows the plan's comment count.

## 0.8.0 - 2026-09-21

### Added

- The plan appears as its own plate in the rail, labelled draft or v<n>.
- Cited files sit in their own group, showing their folder instead of a document kind; the rail groups documents as plan, artifact or cited.

## 0.7.4 - 2026-09-21

### Fixed

- Line numbers (`data-lines`) are now read from a single, correct source.

## 0.7.3 - 2026-09-21

### Fixed

- Several small faults that compiled, or failed silently, are corrected.

## 0.7.2 - 2026-09-21

### Fixed

- The page now correctly parses what the mockup's frame posts to it.

## 0.7.1 - 2026-09-21

Internal changes only: tests, docs or refactoring.

## 0.7.0 - 2026-09-20

### Added

- The comments panel can fold, with its handle showing the total comment count.
- A new Tag chip element in the design kit.

### Fixed

- Button and Chip no longer forward a ref they shouldn't.
- A diagram's type now drives its figure's CSS, and its nodes cast no unwanted shadow.
- A list item's margin fillet stops before its nested list, and a quote's fillet joins its paragraphs correctly.
- A commented diagram carries its fillet, Mermaid is told when the page is dark, and a commented added block keeps its green bar.

## 0.6.0 - 2026-09-18

### Added

- A margin fillet marks each commented block, with capital-letter labels for the last three.
- Mermaid diagrams and the mockup overlay now draw using the page's own design tokens.
- The design kit's five page components, and the dark theme is finished with two embedded font families.

## 0.5.1 - 2026-09-18

Internal changes only: tests, docs or refactoring.

## 0.5.0 - 2026-09-18

### Added

- The reviewer can grill Claude directly in the page, backed by a state machine and a server that holds the conversation.

## 0.3.1 - 2026-09-17

### Added

- The reviewer can edit the plan directly; the edit is recorded as the next version.
- A passage can be marked for deletion or with a quick label, from the composer.
- The rendered plan shows what changed since the previous version.
- An approval can carry a note, and approving warns first if it would discard unsent comments.
- Unsent comments and edits survive a page reload.

### Changed

- The plan now submits automatically when Claude's turn ends, instead of waiting for Claude to send an explicit submit signal.

### Fixed

- The mode's record is kept correctly across `/clear`, closing only the mode a turn actually entered.
- The plugin's own name no longer appears in its log lines or deny reasons.

## 0.3.0 - 2026-09-16

### Added

- The reviewer is told the page's link when a review starts.
- The review mode closes automatically on `/clear` and `/resume`.

### Changed

- The command to start a review is renamed from `/vellum:plan` to `/vellum:start`.
- The page now shows what Claude writes as it writes it, instead of only once at submission.

### Fixed

- A path outside the project is handed to the session's normal flow instead of being caught by the lock; the lock now fails closed, letting only the session's own scratchpad through.
- The lock no longer blocks the session's scratchpad, and a dead review server restarts on the directory the plan was started in.
- The mockup's frame no longer loses the Ctrl key state on blur; an id-less element selector anchors correctly at the body.
- Mermaid's error graphic no longer leaks into the page, and every diagram gets its own id regardless of which pane draws it.
- The page falls back to the plan when the selected document leaves the list, and a drafting batch stays pending once the plan is gated.
- The reviewer's unsent comments are kept when Claude submits.

## 0.2.0 - 2026-09-16

### Added

- The reviewer can comment while Claude is still drafting, and can pinpoint an element of an HTML mockup from inside its sandbox.
- The rendered plan gets coloured code and drawn Mermaid diagrams.
- Comments can pinpoint a Markdown block whole, inline text, fenced code, a table, a row or a cell, or several passages at once; holding Ctrl highlights and lets through the target being added.

### Changed

- The plan review now runs in a mode vellum holds itself, instead of borrowing the native plan mode: a lock on the working directory, a `submit` signal from Claude, and a `/vellum:stop` skill to leave.

### Fixed

- The lock is anchored to the project root, not to the session's current directory, so it no longer moves when the model changes directory.
- The plan is listed once under review, and a batch is never named twice.
- Rendered Markdown links, and the wash covering a pinpointed list item's bullet, are corrected.
- Markdown tables are sized so edge cells stay reachable.

## 0.1.0 - 2026-09-15

### Added

- The plugin (renamed from plan-frontiers to vellum) introduces a `/vellum:plan` skill: exiting plan mode opens a review server so a reviewer can look over Claude's plan.
