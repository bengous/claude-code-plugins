# Hook runtime behavior

[Plugin testing index](../plugin-testing.md). Read after the [hook test procedure](hooks.md) when engine behavior needs explanation. The [mods reference](https://code.claude.com/docs/en/plugins/mods/reference) is the official description.

## Module loader

- A hooks module may span several files, but `$` may not: the loader follows
  it only into a function declared in the file that registers the hook, and
  refuses a noun passed on its own (`$.store is used as a value`). Every other
  file takes a plain record of closures instead, bound where `$` is in scope
  (`archive/vellum/src/runtime/hooks/host.ts`, `mods/diff/hooks/host/host.ts`).

- `hooks/hooks.json` stays where it is, and the module it names does not have
  to: `"modules": ["../src/runtime/hooks/register.ts"]` loads under
  `--plugin-dir`, `validate` and the kit. Not measured: that entry loaded from
  the copy an install puts in the cache.

- One hooks module per plugin. A second entry in `modules` is refused by
  `claude plugin validate` (`modules names one hooks module per plugin; a
  second entry is refused`), and `claude plugin test` then finds no module to
  load.

- One hook per event and matcher. A second `on("turn.complete", ...)` without
  a matcher keeps the module from loading: `on("turn.complete") is registered
  twice without a matcher`. So a plugin made of parts keeps each event's one
  hook in the registering file and calls the parts' handlers from it, each
  handed the record of closures; measured under `validate` and the kit with a
  handler imported from another directory of the plugin.

- `claude plugin validate` prints each matcher's **source text**, not its
  value: a matcher written `{ command: STOP.name }` is reported as
  `command.run{command=STOP.name}`. Write matchers as string literals. Two
  hooks on one event are two entries, each with its own matcher.

## Failures and file access

- A hook that throws or overruns is skipped, and what is beneath it runs in
  its place. For a `tool.check` hook that is a lock, that is fail-open: the
  write the hook meant to refuse goes through on the engine's own verdict.
  `on(...).catch(($, e, next) => ...)` on the registration is how such a hook
  fails closed; `next.error.kind` says `throw` or `timeout`, and
  `claude plugin validate` names each gating hook `with .catch` or
  `without .catch` (`Registration` in `tools/claude-code-types/claude-code.d.ts`).
  The handler has a budget of its own, one second, fifteen in a build with no
  JIT, its `$` calls not counted; past it the hook is skipped as if it had no
  `.catch`, so a lock's handler answers without heavy work
  (`HookBudget.catchMs` in the types, not measured).

- A `tool.call` hook that throws or overruns falls to the engine: in `default`
  mode it asks the person's permission for the tool, then answers the model
  "no tool.call hook answered this call" (measured on Linux in a live session
  with a probe plugin). With a `.catch` on the registration, the handler's
  answer is the call's result instead: the kit reports `hook failed closed:
  <plugin>: … (tool.call; its .catch answered)`, and the handler runs after
  the hook's own `finally`, so what it needs to know of the failed call must
  outlive that block (`archive/vellum/src/runtime/hooks/register.ts`). The handler's
  answer is measured in the kit alone (`claude plugin test`), not in a live
  session. Escape during the call calls no `.catch`: the engine logs
  `tool.call; skipped; what is below it ran in its place`, and the model gets
  the standard rejection (measured on Linux in a live session), so what a
  failed call must undo is undone in its own `finally`.

- `$.fs.stat` rejects a missing path with a `HooksError` whose message ends
  on the errno, `<plugin>: $.fs.stat(<path>) failed: ENOENT`, and sets no
  `code`. Any other OS refusal ends on its own errno (`ENOTDIR`, `EACCES`,
  `ELOOP`), a network location is refused as `$.fs.stat: <path> refused: a
  network location is not reached from here`, and a hook's deny reads
  `<plugin>: $.fs.stat: <reason>`. Only the `failed: ENOENT` ending therefore
  says a path is not there (`archive/vellum/src/runtime/hooks/place.ts`). A link that
  leads nowhere resolves, with `isLink` and no `realPath`. Measured on Linux
  in a live session: in the kit nothing beneath the plugins answers
  `fs.stat`, and a test answers it with `on("fs.stat", ...)`.
- With `{ resolve: true }`, a look the engine's rules refuse resolves as
  unknown, `{ kind: "other", size: 0, mtimeMs: 0, isLink: true }` with no
  `realPath`, never as missing; `$.fs.exists` rejects it. The engine refuses a
  plugin's own look only through another mod's `tool.check` hook whose matcher
  names `op`, under a managed deny rule. Read in `claude-code.d.ts`, not
  measured; a guard that denies without `realPath` holds either way.
- The network refusal is decided where a path lands, not on its
  spelling: on Linux `//host/share/x.md` reaches the hooks resolved as
  `/host/share/x.md` (POSIX folds `//`), a local path, while `/net/host/share/x.md`
  (an automount) is refused as above. Measured on Linux in the kit and live.
  On Windows, the engine hands
  `//host/share/x.md` to the hooks as `\\host\share\x.md`, the share as written,
  and `//host/` as `D:\host`, on the drive of the engine's directory (in the
  kit, `windows-latest`), as `path.win32.resolve` does: a
  UNC spelling with no share name is a folder on the current drive. `$.fs`'s
  doc says the implementation beneath the hooks rejects a network location;
  what it answers for a share live on Windows is not measured, and vellum's
  lock does not ask: it refuses a path with two leading separators before any
  stat, as the guard recipe of `$.fs.stat` in `claude-code.d.ts` does.

## Reloads and background work

Measured on Linux, in `--plugin-dir` sessions with probe plugins, unless a
line says otherwise.

- Saving a file under `--plugin-dir` reloads the module: `register` runs
  again in a fresh environment and every pending timer of the old one dies.
  State the module must keep across a reload goes to `$.store`. The transcript
  says the reload landed, `<name>: reloaded (5 hooks: session.start,
  skill.prompt, command.run, tool.check, tool.call)`, counting distinct events,
  so two hooks on one event read as one. The watcher checks every 400 ms while
  active and every 30 s at rest, and a save made during a turn reloads once
  the turn ends, never cutting a call in flight. A reload that does not
  compile keeps the old environment, its timers and its children.

- A hook answers within its dispatch's budget, about ten seconds, forty in a
  build with no JIT (`HookBudget.ms` in the types, not measured), and the
  clock stops while one of its `$` calls is in flight: a loop of 25 s
  `$.http.fetch` long-polls held a `tool.call` for 30 minutes. A promise
  awaited with no `$` call in flight overruns the budget; raced against a
  request in flight, it holds. On `tool.call`, `tool.check`, `tool.judge`,
  `tool.run` and `classic.PreToolUse` the `$` calls themselves hold the hook
  for 20 minutes in all, then fail it (`HookBudget` in the types, not
  measured): `next(e)`, `$.ui.ask`, `$.tool.call`, `$.agent.call`,
  `$.agent.spawn` and `$.mcp.call` do not count, and a `tool.call` or
  `tool.run` hook on a tool its own plugin registered has no such bound. A
  wait for a person past that belongs in a tool of the plugin's own. Each `$.http.fetch` is cut at 30 s
  (`aborted: no complete answer within 30000ms`): `HttpInit.timeoutMs`'s
  default, which a plugin's own fetch may raise to ten minutes.

- What must wait for a person (a browser decision) is handed to the session by
  `$.prompt.submit`, which runs once the session is idle; `wait: false` lets it
  enter the running turn after the tool calls under way instead
  (`PromptSubmitInput.wait`, not measured). The prompt shows as
  `Prompt from the <plugin> plugin`, framed by Claude Code as a message to
  address; a text that points at a file the session can read works
  (`spike-results.md` in `plans/2026-09-15/plan-review-rewrite/`). Called
  while a turn runs, the call resolves once that prompt's own turn starts, not
  once it is queued: submitted in the middle of a turn, it resolved right
  after that turn's end. On the `$` of a `tool.call` it is refused,
  since it would wait on the turn the hook holds. On Claude Code Desktop, a
  turn a plugin starts this way while the session is idle does not show until
  the person types ([anthropics/claude-code#96336](https://github.com/anthropics/claude-code/issues/96336),
  open); the terminal is unaffected. An answer that reaches the model as the
  result of a tool call that waited for it is no new turn, and escapes it.

- The calling plugin's own `prompt.submit` hook never sees its
  `$.prompt.submit`, called from a timer or from a child's read loop alike:
  the debug log says `prompt.submit skipped: re-entry (the plugin's own code
  raised it; origin <plugin>)`, and its other hooks see the prompt. What a
  plugin needs to know of its own prompt it reads off the prompt's row
  (`archive/vellum/src/runtime/hooks/register.ts`). Measured live, and in the kit
  when the module itself submits; a test that calls `$.prompt.submit` is no
  plugin's own code, so the module's hook runs there.

- The prompt that starts a turn is kept as a `session.append` row with
  `door: "prompt"` and its `origin` (`{ kind: "plugin", name }`,
  `{ kind: "composer" }`) just before that turn's `turn.start`, a typed prompt's row somewhat
  earlier than a plugin's, the row kept
  as the prompt leaves the queue, not when it was submitted. The row's first
  text block and the turn's text are the same, framed for a plugin's prompt as
  `The <plugin> plugin sent a message:\n<text>`. A prompt typed with Enter
  while a tool ran raised `prompt.submit` with that turn's `turnId`, resolved
  at once, and entered the running turn after the tool's result, as an
  `attachment` row named `queued_command` with `door: "delivery"`, starting no
  turn of its own. Measured live, once each. Not measured: a prompt typed after
  the turn's last tool result, a prompt queued with `ctrl+x enter`
  (`wait: true`), and two prompts waiting for the same idle.

- `$.session.messages()` lists the transcript's user and assistant rows
  alone, one per content block: a reply's thinking, text and tool call are
  three rows, `text` `''` on all but the text. Attachments (a
  `queued_command`, hook context, reminders) and meta rows (a pasted image's
  `[Image: source: <path>]` note) are no rows. A message typed while a Bash
  call ran, sent with Enter or with `ctrl+x ctrl+s` (which moved the call to
  the background), entered the turn as a `queued_command` attachment and
  added no row; one typed while Claude wrote its last text waited for the
  turn's end and started a turn of its own. A prompt holding a pasted image
  alone is a row whose `text` is `[Image #1]`, beside the image block. So the
  last user row with text and no tool result is the running turn's prompt
  (`isPrompt` in `griller/hooks/register.ts`). Measured on Linux, in an
  interactive `--plugin-dir` session with a probe module
  logging `session.append`, `turn.start`, `turn.complete` and the rows, once
  each; an image prompt from the desktop app is not measured.

- `$.session.append` of a `user` row keeps it with `isMeta: true` and
  `door: "note"` and starts no turn; the model reads it at the next one.
  Measured live.

- `$.process.run` reads the whole output, so a process meant to stay up is a
  child of `$.process.spawn`, whose stdout the module reads for as long as it
  runs (`archive/vellum/src/runtime/hooks/client.ts`):
  - It arrives in pieces, never lines: a line written in two writes comes in
    two pieces, three lines in one write in one, and a piece may cut a line
    anywhere. Left unread past about 1.6 MB (1,572,864 bytes), the child's
    next write blocks until the loop reads again, so the reading loop awaits
    nothing but the next piece: never `$.prompt.submit`.
  - Spawn it from `session.start`, `skill.prompt`, `command.run` or a timer,
    never from a `tool.call`: Escape on that call ends the child (SIGTERM). A
    child of `skill.prompt` outlives an Escape of the skill's turn.
  - `return()` on the stream ends the child even while a read is pending (it
    stopped at once, and the pending read ended), where `return()` on a
    generator wrapping it waits for that read.
  - A reload ends every child (SIGTERM), and the old environment's loop notes
    nothing, not even the end; there is nothing to reattach to.
    `session.start` is raised again, and is where the module starts it anew.
  - `/exit` sends SIGTERM to every child, and the loop still sees the end.
    `/clear` leaves them running, and raises no `session.start`.
  - `claude` killed by SIGKILL with its terminal open leaves the children
    orphaned with no signal: only a heartbeat the child watches, or a change
    of its parent pid, tells it the session is gone.
  - The end of a `-p` run ends every child (SIGTERM) before `session.end`
    runs, and the loop sees that end first: a module that revives a child
    that ended spawns one for nothing there, which the exit then aborts.
    `atlas` revives no child a SIGTERM ended (`follow` in
    `atlas/hooks/register.ts`). Measured on Linux, in the debug log of a `claude -p` stream-json session.

- `$.store` is one JSON file per plugin under `~/.claude/plugins/store/`
  (`<plugin>_inline-<hash>.json` for a `--plugin-dir` one), shared by every
  session: a running session's `$.store.get` saw a value another `claude`
  process set within a second. Measured on Linux, with two `claude -p` sessions of a probe module, one reading
  every second, the other writing once. `$.store.set` and `$.store.delete`
  take `<store file>.lock` and rewrite the whole file; `get` and `keys` read
  it afresh on every call (read in the engine's bundle). A `set` or `delete`
  given `{ ifVersion }` is decided under that lock, across sessions:
  `ifVersion: 0` lands only while the key is unset, so one session alone
  claims it, and `get(key, { isVersioned: true })` reads the version to hand
  back. Measured on Linux with Claude Code 2.1.339: six `claude -p` sessions
  of a probe module read the key at version 0, then wrote it at that version
  1.5 s later, and one write landed; a removal at a version the key does not
  stand at removes nothing. A version is no counter: it reads as a large
  number that does not grow from one write to the next.

- Saving a file under `--plugin-dir` prints `<plugin>: reloaded (N hooks: …)`
  and raises `session.start` again for that plugin alone, so a mode kept in
  `$.store` can be restored there. Registering the same tool or command name
  again replaces it, with no warning and no duplicate in the typeahead.

- `/clear` and an in-process `/resume <id>` keep the process and the module's
  variables, and raise no `session.start`. Each raises `classic.SessionEnd`
  and `session.end` (reason `clear`, `resume`) with the ending session's id,
  then `classic.SessionStart` (source `clear`, `resume`) whose `session_id` is
  the next session's. Inside that hook `$.session.id()` already answers the
  new id after `/clear`, but still the previous one after `/resume`, until
  the command is over: a module takes the id from `e.session_id`
  (`griller/hooks/register.ts`). `$.session.messages()` there still answers
  the previous conversation after `/resume`, and the resumed one at the first
  `AssistantMessage` drawing that follows (measured with the probe module of
  the rows above). At startup, `classic.SessionStart` (source
  `startup`) runs while `session.start`'s `next(e)` is pending. Measured on
  Linux, with a probe module logging each event in an
  interactive `--plugin-dir` session.

- Turning a plugin off, or uninstalling it, raises `session.end` with reason
  `unload` for that plugin's hooks alone, the session going on without it;
  Claude Code restarting itself raises it with `other`. A module that ends
  its children and drops its store record on any reason but `clear` and
  `resume` (`atlas/hooks/register.ts`) does so on both. Read in
  `claude-code.d.ts` (`SessionEndReason`), not measured.

## Tools, commands and modes

- A plugin can hold a mode of its own instead of borrowing a native one. The
  three pieces, measured together (`spike-results.md` facts 13 to 20): a
  `tool.check` hook as the lock, a `$.tool.register` tool as the model's
  explicit signal, a skill as the way out. Each is an engine event or a server
  answer, so nothing rides on the model remembering to call something.

- A `tool.check` deny from a module reaches the model as
  `Permission to use <Tool> denied by plugin <name>: <reason>`, in `default`
  mode and in `auto` mode alike; a hook's deny is not overridden by the mode.
  Returning `next(e)` instead leaves the session's own mode to decide, so a
  write a plugin means to allow still prompts in `default`: answer
  `{ decision: "allow" }` for the paths the plugin owns.

- `next(e)` there carries `rule` when a settings allow rule decided
  (`{"decision":"allow","rule":"Bash(mkdir:*)"}`), and leaves it out when the
  mode or the tool's own check did. That is how a plugin tells a user's
  standing grant from the engine's own verdict.

- A call's `tool.check` carries the tool's path already resolved: a relative
  path under the session's directory, `a/../b/./z.md` folded, and on Linux
  `//host/share/x.md` as `/host/share/x.md`; a link on the way is not
  followed. A `$.tool.check` query, with no `tool_use_id`, carries the input
  as written, which is what a kit test sends. Measured on Linux in a live
  headless session, on Write calls made through `$.tool.call`; on Windows not
  measured.

- `$.command.register({ name: "stop" })` is listed as `/stop`, with no plugin
  prefix; only skills and markdown commands get `/<plugin>:<name>`. Its
  `{ text }` prints under the plugin's name and starts no model turn. A way in
  or out that must stay in the plugin's namespace is a skill instead, with
  `disable-model-invocation: true` so only the person runs it, closed on the
  plugin's own `skill.prompt` hook.

- `skill.prompt` has no field for what the person typed after the skill's
  name; `text` carries it. With no `$ARGUMENTS` (nor `$1`, nor a named
  argument) in the file, Claude Code ends the text with `\n\n\nARGUMENTS:
  <input>` before the hook runs, and with nothing typed adds no such line;
  with `$ARGUMENTS`, the input stands in the text where the placeholder was.
  The text also starts with `Base directory for this skill: <dir>`. Measured
  in `claude -p` with a throwaway module that echoed `e.text` into the
  transcript, on Linux; the append is
  documented at https://code.claude.com/docs/en/skills#pass-arguments-to-skills.
  `pinpoint`'s `argumentsOf` reads that last line.

- A `tool.call` hook with no matcher breaks worktree isolation, in every
  session where its plugin is enabled, from the module's load. It wraps every
  tool call of every agent, and a subagent spawned with `isolation: worktree`
  runs its Bash inside the hook's `next(e)`, where the engine loses the agent's
  working directory: each call is refused ("The working-directory isolation
  context for this agent was lost"), and the debug log reads `[worktree]
  blocked shell exec after cwd-override loss`. A module whose one hook is
  `on("tool.call", ($, e, next) => next(e))` is enough; the same session
  without it runs the agent's `pwd` under `.claude/worktrees/agent-…`. A
  matcher that lists the plugin's tools as strings leaves isolation whole, and
  so does an unmatched `tool.check` hook. A RegExp in that list does not: the
  kit honours it, but a live session ran the hook for every tool call.
  Measured in `claude -p` sessions, one isolated subagent running `pwd`.

- Claude's `cd` in a Bash command outlives the command: the session's working
  directory moves with it, the next commands run there, and so does anything
  started with `$.process.spawn` and no `cwd`, whose default is "the session's".
  The prompt of the Bash tool asks the model to avoid `cd` and keep to absolute
  paths; the model still runs one (anthropics/claude-code issue #7442, and a
  vellum session on Windows). On Windows Git's `bash.exe` is a native launcher
  that keeps its working directory while the command runs (gitforwindows.org,
  git-wrapper), so a folder a command stands in is held, and a rename of it is
  refused, until the command ends. A command run in the background holds it for
  as long as it runs.

- `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR` true (`1`, `true`, `yes`, `on`)
  sends the session's working directory back to the project's root after each
  Bash and PowerShell command, silently (documented in `tools-reference`,
  § What persists between commands). Read in the engine's bundle: the variable is read from `process.env` after each command, so a
  module's `$.env.set` turns it on and off mid-session, since it writes the main
  process's `process.env`; Claude Code never calls `chdir` on itself; a call that
  carries an `agentId` skips the reset, and a subagent never reports its `cd` to
  the main loop. Not measured in a live session: that an isolated subagent's
  `pwd` stays in its worktree with the variable set.

- A subagent a plugin spawns with `$.agent.spawn` reaches that plugin's hooks
  as any agent does: its `turn.start`, `tool.call` and `tool.check` carry its
  `agentId`, and its `turn.complete` its final text in `answer` too. The spawn
  itself raises `tool.call` and `tool.check` of `Agent` in the main loop, and
  from a timer it resolves with the `agentId`. Once the agent ends, its report
  reaches the idle main loop as a prompt, `<agent-message …>` with `origin`
  `{ kind: "peer" }`, and starts a turn. Measured in `claude -p` sessions.

- `$.tool.call` reaches the calling plugin's `tool.call` and `tool.check`
  hooks, from a hook of another event and from a timer alike; only the hook
  making the call is skipped. Measured in a `claude -p` session, with `Read`.

- `$.tool.call({ tool: "TaskStop", task_id })` stops an agent the plugin
  spawned, `task_id` being the `agentId` `$.agent.spawn` answered. The tool is
  not deferred: it answered at once with `result.message` `Successfully
  stopped task: <id> (<description>)` and no `isError`, and asked no permission
  in `default` mode. The agent's
  `turn.complete` reached the plugin with `reason: "aborted"` and an empty
  `answer` right after the result, and `$.agent.list()` then lists it `killed`.
  A second stop answers `isError: true`, `Task <id> is not running (status:
  killed)`, and an unknown id `No task found with ID: <id>`; an agent listed
  `completed` whose shell still ran was stopped, and listed `killed` after.
  Measured in an interactive session in tmux.

- A registered tool's result text is what the model acts on. `vellum`'s
  `submit` answers `Plan vN under review. End your turn.` (`submitResult` in
  `archive/vellum/src/review/hooks.ts`); whether that text ends the session model's
  turn is not measured in a live session.

## Drawing

- A `Link` whose `href` is neither `https:` nor `http://localhost` refuses
  the whole tree it is in: `$.ui.mount` in the kit rejects with
  `<plugin>: ui.render (AbovePrompt) refused: Link href must be https: (or
  http://localhost); the engine drew its own`, for `http://127.0.0.1:<port>/`
  and `http://example.com/` alike, while `http://localhost:<port>/` and
  `https://example.com/` draw. A page served on 127.0.0.1 is linked through
  `localhost`: curl and a headless Chromium try `::1`, are refused, fall back
  to 127.0.0.1 and load it, API calls included (measured on Linux, whose
  `/etc/hosts` maps `localhost` to both). How a real terminal draws the link
  is not measured here.

- The kit draws `ui.render`: `$.ui.mount({ plugin, surface, component, props })`
  holds the drawing, and `find` hands each element with `text`, every string
  beneath it in order, a `Link`'s label included. A drawing mounted before a
  change is drawn again when the plugin calls `$.ui.invalidate("ui.render")`,
  from a timer the test's `mock.clock` fires too, and keeps its old tree
  without the call. A hook that passes to `next(e)` finds nothing beneath in
  the kit (`no implementation for ui.render`), so a test answers the site
  with its own `on("ui.render", ...)` (`archive/vellum/src/runtime/hooks/fixtures/band.ts`).

- In the terminal, `ui.render` of `AssistantMessage` draws one assistant row
  of `$.session.messages()`, its `text` the row's, once `session.append` has
  kept the row: while a reply streams, no drawing reaches the hooks. The
  streamed text goes through `classic.MessageDisplay`, one call per batch of
  whole lines, and the screen shows the `displayContent` a hooks module
  returns in that batch's place, the transcript keeping the text (griller's
  hiding, `griller/hooks/register.ts`). Its `turn_id` stays the same across
  the messages of a turn, a tool call between them included, and changes with
  the next turn; `message_id` changes with each message; neither matches
  `turn.start`'s `turnId` nor the row's `uuid`. The row can be drawn before
  its message's last batch, so a rewrite goes on both. A background
  subagent's text raised none. The drawing's `requestId` was
  the row's `uuid`, or, for the rows written after one turn of the session,
  that uuid with its last group zeroed (`…-000000000000`), for no cause
  found: it does not join a row reliably, and griller matches a drawing to
  its row by text. Measured on Linux, with the probe
  module of the rows above, and with griller's own rounds beside a probe
  module logging `classic.MessageDisplay`; the desktop app is not measured.

## What the contract and the docs say

Read from `tools/claude-code-types/claude-code.d.ts` (symbol names below) and from the
official docs (page § section). Neither is measured in a session; each is
what the engine's own text commits to. The official docs (`plugins/mods/`)
cover mods too, and say to trust the `.d.ts` where the two disagree.

- `tool.check` (`ToolCheckInput`, `ToolCheckDecision`) fires when the engine
  decides whether a call may run, after `tool.call` and `PreToolUse`.
  `next(e)` is the engine's own verdict `{ decision, reason?, rule? }`; a hook
  may return any `allow | ask | deny`, and the last word up the chain wins,
  but where a hook can only tighten: a tool that requires the person, a call
  plan mode does not take for a read, a call decided on another machine or
  made to the person's devices from off their machine. An `allow` there
  settles nothing, and neither does a mod's `allow` from
  `classic.PreToolUse` or `classic.PermissionRequest`
  (`ToolCheckResult.decision`, `PreToolUseDecision`,
  `PermissionRequestDecision`).
  `deny`'s `reason` is what the model reads. Its input has no agent id: it
  fires for subagents too.
- `$.tool.register` (`ToolSpec`) declares `mcp__<plugin>__<name>`; a
  `tool.call` hook on that name serves it by returning `{ result }` without
  `next`, and a call no hook answers fails. An unmatched `tool.call` hook that
  compares `e.tool` serves it as well (measured in the kit, `claude plugin
  test`), but breaks worktree isolation (§ Tools, commands and modes): list
  the names in a matcher instead. `$.command.register`
  (`CommandSpec`) declares `/<name>`, served by a `command.run` hook returning
  `{ text }`. Both reject until `session.start`, whose first raise is awaited,
  so registering there lists them by turn one (`'session.start'`). `/clear`
  does not raise `session.start` again.
- `$.prompt.submit` (`PromptSubmitInput`, `PromptSubmitResult`) runs when the
  session is idle, unless it says `wait: false`; its promise resolves once the prompt entered or was queued
  behind the running turn, not when it is delivered. A prompt queued mid-turn
  lands at the next idle, however far away.
- A hook's budget is about ten seconds of real time, forty in a build with
  no JIT (`HookBudget.ms`, which `Mock.clock` follows); the
  engine skips a hook that overruns it and runs what is beneath in its place.
- Bash's built-in read-only set runs without a prompt "in every mode"
  (permissions § Read-only commands), and plan mode adds nothing for Bash:
  commands outside the set go through the session's regular permission flow
  (permission-modes § plan mode). What plan mode changes is file edits:
  "never auto-approved, even when an allow rule matches", and file-modifying
  shell commands such as `touch` and `rm` too (agent-sdk permissions § Plan
  mode).
- `Stop` hooks "don't fire on user interrupts" (hooks-guide § Limitations).
  Interrupting while a hook callback is pending cancels the pending tool call
  (agent-sdk hooks § Hook timeout). A command hook that outlives the answer
  the user gave in the terminal keeps running until its own timeout
  (`spike-results.md`).
