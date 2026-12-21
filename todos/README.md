# todos

A Claude Code mod that lists the repository's TODOs in a band above the prompt, newest first, so the open work is in front of you when a session starts. It also keeps a buffer of findings: what an agent noticed outside its task, recorded with one command for you to review in batch.

```text
╭────────────────────────────────────────────────────────────────────────────────────────────────[-]
│ todos · 12                                                                                      │
│ ○ src/new.ts:2 cache the answer                                                        #9 today │
│ ● TODO.md      Write the README before the release                                        11d   │
│ ○ TODO.md      Add a CI job for the plugin tests                                          11d   │
│ ● deploy.sh:3  move secrets to the vault                                               #7 11d   │
│ ○ src/old.ts:2 FIXME handles CRLF badly                                                   1y    │
│ 1–5 of 12 · 2 selected [ Show Claude ] [ Clear ] [ Mine ] [ Hide ]                              │
╰─────────────────────────────────────────────────────────────────────────────────────────────────╯
```

## Install

```bash
/plugin marketplace add bengous/claude-code-plugins#main
/plugin install todos@bengous-plugins
```

A mod runs inside Claude Code with your permissions; read [`hooks/register.ts`](hooks/register.ts) before you install it. Mods need a Claude Code version that ships them, and they draw only in the terminal and in the Code tab of the Desktop app: see [Where mods run](https://code.claude.com/docs/en/plugins/mods/overview#where-mods-run).

## What counts as a TODO

- **`TODO.md`** at the repository root: each top-level `- ` or `* ` item, and each unchecked `- [ ]` box. A checked box is done and left out. A title stops at its first `:` or `;` past ten characters.
- **Code comments** whose first word is a marker (`TODO`, `FIXME` and `HACK` by default): after `//`, `/*`, `#`, `--`, `<!--` or `;`, or after the `*` that continues a block comment. `const TODO_LIST`, a `TODO` inside a sentence, or a comment opened inside a string, such as a test's `"// TODO: x"`, is not one.

The comment search is `git grep` over tracked and untracked files, `.gitignore` respected. It skips prose, data and diff files (`.md`, `.txt`, `.json`, `.jsonl`, `.csv`, `.lock`, `.svg`, `.log`, `.patch` and a few more), where a marker is text about TODOs or a transcript quoting one.

It also skips the paths your `.gitattributes` marks `-todos`, and those it marks `linguist-vendored` or `linguist-generated`. `TODO.md` is read whatever its attributes.

```gitattributes
archive/** -todos
```

## Findings

An agent that meets a problem unrelated to its task records it, instead of interrupting you or leaving a TODO comment in the code:

```bash
todos-finding src/auth.ts:40 'compares the token with =='
todos-finding --security deploy.sh 'prints the deploy key to the log'
```

- Claude Code puts the plugin's `bin/` on the Bash tool's `PATH`, so `todos-finding` runs as a bare command, in a subagent too. Outside Claude Code, run `bin/todos-finding` by its path.
- The path is any file or directory of the repository, relative to the shell's directory or absolute, with `:<line>` when the finding is about one line. The words after it say why.
- Each finding is one file, `<id>.json`, under `todos/findings/` in the repository's git common directory, `.git/todos/findings/` in a plain clone: every worktree of the repository records into the same buffer, and no commit carries it. It holds the path from the repository's root, the line or `null`, why, `finding` or `security`, and when it was recorded.
- The band lets a plain call run where only the permission mode would ask: `todos-finding` alone, its arguments plain words or quoted strings, with nothing a shell expands or chains (`$`, a backtick or a backslash in double quotes, `;`, `&&`, `|`, a redirect). A settings rule or a hook that asks or denies keeps its say, and any other command goes to your permission rules as usual.
- The band lists the findings among the TODOs by the time they were recorded, `FINDING why`, or `SECURITY why` in bold red, and counts them in its header apart from the TODOs, the security ones in red: `todos · 3 · 2 findings · 1 security`. After a `todos-finding` call the band reads the buffer again, not the TODOs, and a toast names each new finding: `New SECURITY finding at deploy.sh: prints the deploy key to the log`. Mine counts them as yours.
- **Review findings** puts every finding in the prompt box, security first, each with its id and date, under a line that asks Claude to recommend an issue, a fix or a dismissal for each, carry out what you choose, and close each handled one with `todos-finding --close <id>`. A finding stays in the buffer until it is closed.

## Order and age

Each TODO is dated with `git blame`: the time its line was authored. The newest comes first. A line not committed yet, or in an untracked file, dates to the scan and reads `today`.

## The band

- It opens when an interactive session starts in a git repository that has TODOs. The scan runs after the session starts, so it never holds your first prompt.
- It hides on your next message, or on **Hide**. `/todos` scans again and reopens it. The count it prints is for you alone: Claude does not read it. When there is no band to show (no TODO, no repository, a failed scan), Claude reads why.
- It lists `rows` TODOs at a time under a header and a footer that stay put. A longer list gets a row of arrows under it, `8: ↑ 3 more` at the left and `9: ↓ 4 more` at the right: type the digit alone into an empty prompt and pause, or click the arrow, and the list moves by a page. PgUp and PgDn scroll it too once the band is focused (ctrl+x tab or a click), Home and End by a page as well, and so does the wheel over the list where Claude Code reads the mouse. At either end of the list a scroll moves the band itself, when it is taller than its room. The footer says which rows show, `1–5 of 12`.
- The `○` before a TODO picks it: click it, or Tab to it and press Enter. **Show Claude** puts the picked TODOs in the prompt box at the cursor, under `Read these TODOs:`, one `- path:line: text` per TODO (the path from the repository's root, absolute when the session started in another directory; a finding with its id and date), and gives the keys back to the prompt, where you write what Claude should do with them before you send. **Clear** drops the picks.
- **Mine** keeps the TODOs whose git author is your `user.email`, uncommitted lines included. **All** shows every one again.
- `TODO(#42)` links to issue 42 when `origin` is on GitHub.
- The list is todos' own row of the band: Claude Code stacks each mod's row beside it.

When Claude edits a file with `Edit` or `Write` and adds a TODO, a toast names it: `New FIXME at deploy.sh:4: rotate the deploy key`. A file the scan skips raises none.

## Limits

- A string is recognized within one line only: a `# TODO` inside a multi-line string, such as a Python `"""` block, is listed.
- Every `git blame` runs once per file that holds a TODO, as many at a time as the machine has CPUs, sixteen at most (six on Windows, where `getconf` is missing), so the band of a repository with about a hundred such files opens after close to a second on a 16-CPU machine. Each edit that adds a TODO scans again.
- A title or comment longer than 200 characters is cut, and control characters are dropped.
- The list scrolls through the 500 newest TODOs, as many of yours, and the 500 newest findings; the footer counts the others as `+N more`.
- While the arrows show, an `8` or `9` typed alone into an empty prompt, then a pause, pages the list: it does not start your message.
- A pick names a TODO by its line: a scan that moves the line, after an edit or `/todos`, drops the pick. A finding keeps its pick until it is closed.
- A finding names a path as the repository had it when it was recorded; a later commit that moves or deletes the file leaves the finding as it was.
- claude.ai and Cowork do not install a plugin that has a top-level `bin/` directory.

## Settings

Claude Code asks for them when you enable the plugin; they are also rows in `/config`.

| Setting | Default | What it does |
|---|---|---|
| `show_on_start` | `true` | Open the band when a session starts. `/todos` opens it either way. |
| `rows` | `8` | How many TODOs the band shows at once, the rest a scroll away; it shows fewer in a short terminal. |
| `markers` | `TODO,FIXME,HACK` | The comment words that mark a TODO, separated by commas. |
| `mine_only` | `false` | Start each session with **Mine** on. |

## Files

| Path | What it holds |
|---|---|
| `hooks/register.ts` | The hooks: session start, prompt, `/todos`, the edit toast, the band |
| `hooks/scan.ts` | The scan: `git grep`, `TODO.md`, `git blame`, through a host the hooks build from `$` |
| `hooks/parse.ts` | Pure parsing and formatting, covered by `bun test` |
| `hooks/findings.ts` | The findings buffer's place and record format, shared by the band and the command |
| `bin/todos-finding` | The command on the Bash tool's `PATH`; it runs `cli/finding.ts` with `bun` |
| `cli/finding.ts` | Records a finding and closes one, covered by `bun test` in a scratch repository |
| `hooks/register.test.ts` | Tests for `claude plugin test`, run in Claude Code's own test kit |
