# vellum (archived)

Retired plugin, archived as it was at 0.18.5, its last release. Its `/vellum:start` mode had
Claude write a plan and its mockups in a working directory, grill the reviewer on the open choices
in a browser page, and take the reviewer's comments, edits or approval back as prompts. Archived
rather than deleted so the code and its history stay readable; `git log --follow -- archive/vellum`
reaches the commits made under `vellum/`.

## Why archived

The owner no longer uses it (#539), and a large part of the repository's tooling existed for it
alone: its browser suite under Chromium in five windows and on Windows, the gate that held a
change to it until that suite was green, its hooks module's local and CI kits, its dependency
installs.

## What replaces it

Claude Code's native plan mode, which writes a plan and asks for approval in the session
([Plan mode](https://code.claude.com/docs/en/permission-modes#analyze-before-you-edit-with-plan-mode)).

## Installed copies

The marketplace maps `vellum` to `null` under `renames`: once a machine's copy of the marketplace
updates, Claude Code drops `vellum@bengous-plugins` from the user, project and local settings
that enable it and says `Removed from the "bengous-plugins" marketplace`
([Rename or remove a plugin](https://code.claude.com/docs/en/plugins/host-marketplace)). The
installed files are not removed: `claude plugin uninstall vellum@bengous-plugins` does that.
Managed settings are not rewritten.

## What left with it

- `.claude-plugin/marketplace.json` and the root `README.md`: the entry and the row.
- `.github/workflows/ci.yml`: its dependency install, its kit steps, its suites on Windows, the
  jobs `e2e (<window>)`, `e2e (win32, light-1440)` and `e2e`; `scope` no longer outputs `units`
  or `e2e`, and `win32` runs `tools/platform`'s suites alone. No other plugin has a browser suite.
- `scripts/gates/e2e-paths.ts`, its test, `scripts/gates/e2e-windows.integration.test.ts`,
  `scripts/ci/ci-chromium-install.integration.test.ts` and the `playwright` command of
  `scripts/ci/flaky-report.ts`.
- `lefthook.yml`'s `validate-vellum` and `test-vellum`; `bunfig.toml`'s ignore of its tests; its
  lint overrides in `oxlint.config.ts`; its copy of `tools/platform` in `consumers.ts`; its
  install in `scripts/gates/run-gates.ts` and in the types pipeline.
- Claude Code's plugin API types moved from `vellum/types/` to `tools/claude-code-types/`: every
  hooks module compiles against them, and CI pins its Claude Code to their first line.

## Original documentation

Write a plan the way its reviewer reads it, then review it in the browser. The skill orders the plan by what the reviewer is most likely to change and buries the mechanics; the hooks module holds a planning mode of its own: `/vellum:start` enters it, Claude writes the plan and its mockups in a working directory, the reviewer comments them in a page or approves, and the answer reaches Claude as a prompt.

### Install

```bash
/plugin marketplace add bengous/claude-code-plugins#main
/plugin install vellum@bengous-plugins
```

### Requirements

- Claude Code with mods. The npm `latest` channel loads them by default; an older build, `stable` included until it catches up, loads them only with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`. Where they are off (`--bare`, `--safe-mode`, `disableAllHooks`, an organization's policy) the hooks module does not load: the skill still writes a plan under `plans/<date>/<slug>/`, but there is no mode, no page and no `mcp__vellum__submit` tool; use the native plan mode for that session.
- A Claude Code whose `$.fs.stat` answers `realPath` with `{ resolve: true }`: the npm `latest` channel has it, `stable` may not yet. The lock places every path through it, so on an older engine the lock fails closed and every `Write` and `Edit` is denied while vellum plans, `plan.md` included, with "the lock failed (throw); retry the call". `claude --debug` then logs "lands nowhere" and the cause; update Claude Code, or `/vellum:stop` and use the native plan mode.
- `bun` on the PATH: the review server is a Bun script. Claude Code installs the plugin's dependencies (`react`, `react-dom`, `zustand`, `remark`, `rehype-highlight`, `mermaid`, `diff`) at its cache from `package.json` and `bun.lock`.
- A browser: Chromium or Firefox, recent. The page uses the CSS Custom Highlight API.
- On Claude Code Desktop, a prompt the plugin submits while the session is idle (a batch you sent after Claude's turn ended, the approval) does not show until you type in the session ([anthropics/claude-code#96336](https://github.com/anthropics/claude-code/issues/96336), open); the terminal is unaffected. A Send that answers a round Claude waits on reaches it as the result of `grill_ask`, and is not affected.
- Managed settings without an `allowedMcpServers` key. Where that key is set at all, empty included, Anthropic's `sec-default` refuses a user-tier `$.tool.register` by name: `mcp__vellum__submit` does not exist on that machine and the mode cannot be entered. The skill still writes a plan.

### Skill

`/vellum:start` is yours to run, a review between you and Claude: the skill sets `disable-model-invocation`, so Claude never starts it, on its own or for another agent. Run it when a design choice is open, a change crosses several modules or interfaces, or a refactor reshapes a contract. Three moves:

1. Propose the next step. A one-sentence diff gets no plan. Otherwise Claude explores, then proposes with `mcp__vellum__propose` what to do next: a grill, a mockup, a throwaway prototype or the plan, the one it recommends marked. You pick one in the review page, or your own, and the call returns your pick. Claude proposes again each time a step ends.
2. Settle the open choices in a grill, in the review page, which a grill you pick opens. Only a question whose answer changes the architecture, an interface or the scope is asked; the rest becomes a recorded assumption.
3. Write the plan to `plan.md`, ordered by probability of revision: decisions, interfaces, files, slices with their check, out of scope, then mechanics. Then call `mcp__vellum__submit`.

References, loaded one at a time: `program-design.md` (signatures, call-stack and file trees, command interfaces, contracts), `slices.md` (vertical order, sizing, implementation notes), `visual.md` (when a mockup or a diagram earns its place).

### Review in the browser

`/vellum:start` enters the mode. The hooks module creates `plans/<date>/wip-<sid8>/`, tells Claude to put the plan and its artifacts there, starts one review server per session on `127.0.0.1`, a child of the session that tells the module on its output each thing the reviewer sends (leaving the mode ends it, and it exits on its own once the session's heartbeat stopped and no tab shows the page; if it dies, stops answering, or a reload of the plugin ends it, the module starts it again on the same port and token, so the page reconnects by itself, and after three ends within a minute it stops trying and says so) and opens the page. While the mode is live, `Edit`, `Write` and `NotebookEdit` under the project and outside the working directory are refused with a reason Claude reads; inside it they pass without a prompt; a path outside the project is no change to the codebase and follows the session's own permission flow, so the session's scratchpad passes there without a prompt; a lock that fails refuses the call rather than letting it past; every other tool follows the session's own permission flow, and a shell command (`Bash`, `PowerShell` or `Monitor`) that a settings allow rule would approve asks instead, a prompt in the manual mode; a command the permission mode approves on its own, such as `mkdir` or `mv` in `acceptEdits`, still runs. A shell command that moves into the working directory (`cd`, `pushd`, `Set-Location`), or one run in the background that names it, is refused too: a shell standing in the folder holds it on Windows, and the approval could not rename it. While the mode holds, every `Bash` and `PowerShell` command starts at the project's root, as Claude Code does when `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR` is true: vellum sets it as the mode begins and unsets it as the mode ends, and leaves it alone when you had already set it to a true value (`1`, `true`, `yes`, `on`); a false one is replaced, then unset. The native plan mode is untouched and stays available for a plan that needs no review page.

1. The page lists the working directory's renderable files from the start: Markdown, HTML in a sandboxed iframe, images. The rail keeps three groups apart: the plan, the artifacts of its directory, and the files it cites elsewhere in the project; an artifact can sit beside the plan. A comment sent before the first version is written to `.review/v0.feedback-<n>.md` and reaches Claude as a prompt at its next idle: it revises the file and goes on.
2. Claude writes `plan.md` at the directory's root and ends its turn: the module submits the text, saved as `.review/vN.md`, and the page shows it. The same text keeps its version, so a turn that only asks a question opens none. `mcp__vellum__submit` submits before the turn ends; once you sent a batch on the version, that explicit call is a new version even with the same text.
3. From the second version on, the bar shows beside the version how many lines were added and removed, and **Changes since vN-1** marks them on the rendered plan: a green bar on an added or changed block, each added line of a code block highlighted, the removed lines folded in a red block above what replaced them, after the checkbox of a task and as a row of its own in a table. The marks are off at every load, and comments work with them on.
4. Comments: the **Comment** switch, off at every load, starts them, and the key `C` flips it while the focus is in the document, a mockup's frame included. On, Tab stops on every block of a Markdown document and Enter picks it, Ctrl+Enter adds it, as a click and a Ctrl+click do. On, a drag in a Markdown document quotes a passage and a click picks a block, a link, a code block, a table cell or a diagram; Ctrl adds either one to the same comment. In an HTML mockup a click picks an element, a drag picks the element that holds the dragged text and quotes that text, and Ctrl adds either one. Off, the page selects, copies and follows links as any page does, and a mockup runs its own scripts. Where Claude marked a decision between options in a mockup, a click on an option's **Choose** adds that choice to your draft, boxed **Chosen** in the mockup until it is sent, one option per decision: choosing another replaces it, and **Choose** again on it withdraws it; a double click chooses once. Its card in the comments panel names the mockup, the decision and the option, by the heading the option holds or else its key, with **Delete** and **Send now**. A choice whose option Claude has since removed from the mockup says so on its card, keeps **Delete** alone, and no **Send** takes it. With Comment on, the same click picks the button like any element. The same popover takes a quick label (Clarify, Verify, Too much, Missing check) or **Delete this**, each a comment by itself sent at the click, or a text of the reviewer's own; the feedback prints a label as a sentence Claude acts on. The box under the comments takes a general comment. Code blocks are coloured and Mermaid blocks are drawn.
5. **Edit** opens the plan's Markdown source on the block you were reading. **Done**, or Ctrl+Enter, renders your text, marked "edited, not sent", moves the comments already made to their new lines, and brings you back where you were; a comment on a text of the version your edit removed says so and moves nowhere. **Discard edit** is the reverse: the version's text again, the comments back on its lines. A comment on a line only your edit holds has no line of the version to go back to: it goes with the edit at **Discard edit**, and with the first **Done** that removes one of its lines. The comments stay readable while you edit; only their actions wait. The edit leaves with your next decision, as the next version: `.review/vN+1.md` and `plan.md` hold your text, and `vN.md` stays what Claude submitted. An edit made on a version Claude has since replaced is refused, and the page says so rather than overwrite the revision.
6. **Send** is the page's one way to Claude, its badge counting what goes: your comments, the choices you made in mockups, the questions of an open grill round you answered, and your edit. One click writes one batch, `.review/vN.feedback-<k>.md` (the grill's reply first, then each comment: path, then lines and quote, or for a mockup's element its selector, its role and name, the heading it sits under, its opening tag and its text; then the comment; then each choice: the mockup, the decision, the option and the button clicked), and submits a prompt: Claude reads the file, revises, and `vN+1` is submitted when its turn ends. A Send locks nothing: you go on commenting on the same version, and the next Send is the next batch of it. With a question of the round left unanswered, Send asks first (`2 questions have no answer`) and a second click takes the recommendations; with an edit the file says first that the reviewer edited `plan.md` and that those edits stay, and the edit lands as `vN+1`; an edit alone can be sent. A Send takes what was on screen at the click: a comment added while it is out stays for the next one, and so does text typed in the general box or a comment's field. **Send now** on a comment's or a choice's card sends it alone and leaves the round open; on a comment on the plan it waits while an edit is pending, since Done moved its lines to the edit, and Send takes them together.
7. **Approve** renames the directory to the slug of the plan's title (`-2` on collision, `plan` without a title), rewrites the links in every text file of it, and submits a prompt naming the final directory. The mode closes and the lock lifts. On Windows a folder a program holds cannot be renamed: the rename is tried again for three seconds, then the page names what may hold it (a terminal, File Explorer, an editor, a background command open in it), to close before **Retry approval**. **Approve with notes…** takes a note for Claude: it is kept in `.review/vN.notes.md`, never in the plan, and the prompt says to read that file first, so Claude reads it before it acts. An approval that carries an edit writes that file too, to tell Claude to read `plan.md` again. With unsent comments or choices, either button first warns that approving discards them; with the review held (a grill open, a plan review running), that approving ends it and loses what it was doing. While `plan.md` holds a text the version under review lacks, Approve is refused, and the notice offers **Record, then approve**: `plan.md` becomes the next version, then that version is approved. The pill says where the review stands, and **Refused now** beside it lists what is refused at the moment and why.
8. The unsent comments, the unsent edit, the choices made in mockups and what you typed and did not add or send (the general box, a comment being written, a grill's answers, the editor's text) are saved in `.review/draft.json`, at every change or as soon as the typing pauses, and at once when the tab is hidden or closed, so a reload right after a keystroke keeps it; only a large draft, as the edit of a long plan can make it, past 64 KiB or past what a save still under way leaves of them, may lose its last keystrokes to a tab closed before the typing paused. A reload restores them, in any browser, since the file is the server's: the general box and the grill's answers show again, and the next comment on the same document or the next **Edit** on the same version starts with the text. The server sends what the file holds, so the page writes it once more before a Send; what a Send took leaves the file, and an approval removes it. Nothing typed is thrown in silence, but for a comment on a line your own edit added, which the **Done** that removes one of its lines takes with it: **Send** and **Approve** warn first, **Cancel** in the editor asks first, **Discard edit** asks first and counts the comments that go with the edit, **End grill** sends the answers typed, and a card's **Edit** reopens its text in place.

#### A grill

When Claude proposes the next step, the **Next step** window asks you over the page: the reason, then the moves, each a grill on a subject, a mockup of a screen, a throwaway prototype for a question, or the plan, the one Claude recommends marked **Recommended**, none checked until you pick one. **Something else…** takes any kind of step with your own subject, or your own words. **None of these** declines every move, with a note if you type one, and the button then reads **Decline**. **Choose** tells Claude your pick, as the result of the `propose` call that waits for it (`Accepted: <move>.` for the one it recommended, `Chose: <move>.` for another, `Own: <text>.`, `Declined.` or `Declined: <note>.`), and a grill picked opens at once. Esc puts the window off onto a dot on the **Next step** button. A proposal that lands while you type or edit, or while the window is up, waits on that dot instead. A proposal is kept in `.review/step.json`, so a server started again still shows it. When Claude stops waiting on it (its turn interrupted, a server started again), it no longer opens by itself: it waits on the dot, marked **Paused**, and your pick reaches Claude as a message; Claude's next proposal replaces it. A proposal that offers the plan once `plan.md` exists is refused. Claude never opens a grill. The **Next step** button with no proposal opens the same window, blank, on a step of your own. An open grill is a panel right of the documents: the rail still opens the plan or an artifact beside it, **Beside the plan** still splits them, and the comments panel folds when the grill appears, its handle kept. A band in the grill's colour runs across the page above them, with the grill's subject, its round and how many questions still wait for your choice, the chips still outlined (`round 2 · 2 questions waiting`), and **End grill**; the **Next step** button hides meanwhile, and Claude proposes nothing until the grill ends. Each grill is a file of the working directory, `grill-<n>.md`, listed with the other artifacts and carried to the final directory by the approval. It keeps the rounds: Claude's questions, your answers beside them, and what Claude says in the turns of the grill; opened from the rail it reads as a document, and the panel is where you answer. A command of the session (`/vellum:start`, `/clear`) is kept as an event line; what you type in the terminal is not the grill's.

Claude asks a round with `mcp__vellum__grill_ask`. The panel keeps what Claude says between rounds, and under it every question of the grill as a chip, by round: green once answered, grey once taken by default, outlined while it waits for you. The chips, and the arrows under the question (`‹ Q1`, `Q3 ›`), show one question at a time: its number, its topic, the question, and two choices, **Recommended** and **Your answer**, a field, neither checked until you pick one: a recommendation checked in advance ends up accepted unread. **All recommended** picks the recommendation for every question you left untouched. Choosing the recommendation sends `As recommended.`: Claude wrote it, so its text never goes back to it; while the field holds your text, **Recommended** is greyed, so a click never throws what you typed. A question already answered, opened from its chip, reads its answer and takes nothing. Your answers and your note leave with the bar's **Send**, beside your comments, and close every open question; one you left untouched is taken as recommended, marked as taken by default, once Send asked you. Your reply is written in the round of its questions, and Claude receives it at once, as the result of the `grill_ask` call that waits for it, under `Reviewer:`: your note first, then the answers you typed, never a default, then the batch to read when it holds comments too. Interrupted, the call returns nothing, and the batch arrives as a prompt once Claude's turn ends. While Claude works, the panel names the round it prepares. A round whose asking turn was interrupted reads **Paused** and stays open: your answers reach Claude as a message. Once Claude's turn ends with no question open, the panel shows its last words above **End grill and return to plan**, the main action, and **Add a note**; a turn that was interrupted says so, with the note to send Claude back to work. While a grill is open the band above Claude Code's prompt says `grill · open`: what you type in the terminal is answered there and is not the grill's. A question stays open until you send, whatever happens in the session meanwhile. **End grill** closes the file with a footer and tells Claude, in one sentence that names the file, that the grill ended; the page returns to the plan, under a notice that counts the grill's decisions (`Grill ended: 8 decisions. Claude proposes the next step.`) and opens the transcript, until you dismiss it or open another grill. `/vellum:stop` and the approval close the grill too, with no notice, the approval on the server, whether or not the session is still there. While a grill is open the review is held: no version of Claude's is recorded, and `mcp__vellum__submit` is refused with the reason. Claude may still write `plan.md`, and the pill says so (`Held · grill 1 is open · plan.md waits`); once the grill ends Claude is told once to integrate what it settled, and the end of that turn records the version. Send still goes, but for your edit of the plan, which stays in the draft with your comments on the plan's lines, under a notice, until the first Send after the hold lifts; ending the grill lifts the hold. While the mode is live `AskUserQuestion` is refused: the page is your one channel. One grill is open at a time.

`/vellum:stop` leaves the mode without a plan; the directory is kept. `/clear`, and a `/resume` that lands in another session, suspend it: timers stopped, the session's record kept, so resuming that session later finds its directory. While the mode is live, a band above Claude Code's prompt reads like a status line, `vellum │ plan v2 · in review │ grill · open │ Held · grill 1 is open │ Review page ↗`: where the plan stands (`draft`, `v<n> · in review`, `v<n> · approved`), a grill that is open or a plan review that runs, the page's pill, and the review page's link, clickable where the terminal draws links. The line under the prompt is kept for a failure: a server that is lost, or a working directory that is gone; the band then shrinks to `vellum` and the link. Claude Code lets you collapse the band (ctrl+x ctrl+a), and a survey takes it over while it runs.

### Agent

`plan-reviewer` reads a plan and its artifacts, read-only, and reports Approved or Issues found with a verdict: overengineered, underengineered or right. The skill calls it for a large change or a plan no human will read; call it yourself with the plan path otherwise. The page's **Review** button runs it on the version under review, and its text lands in `reviews/`. While it runs the review is held, as by a grill: the pill reads `Held · plan review <n> of v<N> is running`, Claude's versions wait, and when Claude wrote `plan.md` meanwhile it is told once the run ends, and the end of that turn records the version; **Review** is greyed while a grill holds the review. The ✕ beside the running button gives the run up and stops the agent, as the approval and `/vellum:stop` do; a run whose agent is gone without a verdict (a `claude --resume`, a reload) ends as failed ten seconds after the session sees it.

### What it does to the session

The plugin installs a hooks module that refuses writes and spawns a process. These two tables say what it hooks and what it calls, nothing more.

#### What it hooks

| Hook | Matcher | What it does |
|---|---|---|
| `session.start` | | Registers `submit`, `state` and each extension's tools, and picks the mode back up on a server started again on the stored port and token. |
| `skill.prompt` | `skill=vellum:start` | Enters the mode: reaches or starts the server, then appends the working directory and the page's link to the skill's text. |
| `skill.prompt` | `skill=vellum:stop` | Leaves the mode and says which directory is kept. |
| `command.run` | `command=clear\|resume` | Suspends the mode after the command ran, when the session id changed: timers stopped, the record kept. |
| `ui.render` | `component=AbovePrompt` | Draws the band while the mode holds a session; passes while it is idle or a survey holds the band. |
| `tool.check` | | The lock, and the refusal of a shell command that enters the working directory or names it from the background. Its `.catch` denies whatever the failure, so a hook that throws or overruns cannot open it. |
| `tool.call` | `tool=mcp__vellum__submit` | Gates the plan and names the version, without running a tool. Its `.catch` denies a call that failed, naming the failure, never with a permission prompt. |
| `tool.call` | `tool=mcp__vellum__state` | Answers where the session stands, read from the server: the plan's stage and `plan.md`, what holds the review, and what is refused now with each reason. Its `.catch` denies a call that failed, as `submit`'s does. |
| `tool.call` | `tool=` each extension's tool and each tool an extension refuses, as `register.ts` lists them | Serves each extension's tool: one that waits for your answer returns it as its result. Refuses, while the mode is live, the tools an extension refuses (the terminal's `AskUserQuestion`: the page is where you answer). Its `.catch` answers a call that failed, never with a permission prompt: one that waited says your answer comes as a prompt. |
| `prompt.submit` | | While the mode is live, hands a command of the session to the open grill's transcript as an event, Vellum's own relays left out, then passes every prompt on unchanged. |
| `turn.start` | | Notes whether the turn was started by one of Vellum's own relays, from the origin `prompt.submit` saw. |
| `turn.complete` | | Gates `plan.md` after a main-loop turn answered while the mode is live; an unchanged text is kept, and a held review refuses it. Hands the main loop's final text to the open grill's transcript, which keeps it when a relay of Vellum started the turn. After a turn interrupted while a tool waited for your answer, tells the server that wait is paused. |

#### What it calls on `$`

| Call | What for |
|---|---|
| `$.tool.register` | The `submit` and `state` tools, and each extension's, at the session's start. |
| `$.session.id` | Which session the mode belongs to; a `/clear` mints a new one. |
| `$.session.cwd` | Where the session runs now, to resolve a relative path the lock reads. |
| `$.session.root` | The project the working directory hangs off: where the session started, which a shell `cd` does not move. |
| `$.fs.stat` | Where a path the lock reads lands, every link followed, whatever the platform's spelling; the project is asked the same way, and the working directory is read under it as written. |
| `$.store.get`, `$.store.set`, `$.store.delete` | The session's server and the last entry of the channel already relayed, so a module reload repeats neither. |
| `$.http.fetch` | Every call to the review server, with the token header. |
| `$.env.get`, `$.env.set` | `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR`: set while the mode holds, so each shell command starts at the project's root, and unset as it ends; one you set is read and left alone. |
| `$.process.spawn` | Starts the server, `bun src/runtime/server/cli.ts serve`, at the project's root, as a child whose output it reads: each entry of the channel as it is written, and where the plan stands. Revives a dead one on its port and token. |
| `$.clock.every`, `$.clock.after`, `$.clock.now` | The heartbeat that keeps the server alive and finds one that stopped answering, the slow retry while the server is lost, the five seconds a start waits for the server, and when its servers ended, to stop reviving a crash loop. |
| `$.prompt.submit` | Hands Claude each entry of the channel once, in order, once the session is idle: a file the reviewer sent, the approval, a grill's opening, the reply End grill sent, its end, the notice that `plan.md` changed while the review was held; never a batch a waiting `grill_ask` already returned. |
| `$.ui.status` | The line under the prompt, for a failure alone: a server that is lost, or a working directory that is gone. |
| `$.ui.resolve` | The terminal's elements the band is drawn with. |
| `$.ui.invalidate` | Draws the band again when the mode changed, or when the server said the review changed what the band draws. |
| `$.ui.log` | Errors only: a server that did not start or ended, a line of its output the module does not read, a relay that failed, a prompt another plugin dropped. |

`claude plugin validate vellum` prints both lists from the module's source; these tables are that output in prose.

Development: `bun install --cwd vellum`, `bun test vellum`, `claude plugin validate vellum`, then a session with `--plugin-dir vellum`; see `docs/plugin-testing.md` at the repository root. The map of the code is `AGENTS.md` § Shape in this directory, the one place the tree is drawn.

### Sources

Thariq Shihipar (Anthropic) on ordering a plan by what the reviewer will tweak and on artifacts passed to a fresh session; Dex Horthy (HumanLayer) on program design formats and vertical slices; the OpenAI Codex plan-mode prompt on assumptions and on what to omit; Boris Cherny on the overengineered / underengineered verdict; Jesse Vincent's superpowers on the plan reviewer; Plannotator for the review ideas, not the code. Collected September 2026.

### License

MIT

### Author

Augustin BENGOLEA <bengous@protonmail.com>
