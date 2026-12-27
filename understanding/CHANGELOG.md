# Changelog

What each version of understanding changed for the person using it, newest first.

## 2.0.0 - 2026-12-27

### Removed

- `/recap` is removed. Use `/didnt-read` instead, which now takes the same kind of arguments. Claude Code now uses the name `/recap` for its own one-line summary of the session.
- `/explain-workflow` is removed. To trace a workflow, use `/explain <command, skill, agent, hook, script or plan>`.

### Changed

- `/explain` now picks its shape from the topic:
  - **What it is, or why it is so**: prose. By default there is no diagram. At most one text sketch under 80 columns is added, and only when it shows a fork, a feedback loop or concurrent state.
  - **What happens when it runs**: a trace. If you name a command, a skill, an agent, a hook, a script, a request or a plan without asking a question about it, you get a trace.
- How a trace works:
  - It finds `plugin:name` through the `name` in each plugin's `.claude-plugin/plugin.json`, which can differ from the plugin's directory name.
  - It reads every file the run hands over to: scripts, agents, skills, and hooks. It finds hooks in your settings, the project's settings, each enabled plugin's `hooks/hooks.json`, and the skill's or agent's own frontmatter.
  - For a plan or a design document, it traces the components the document names from their own files and says where they differ from the plan.
  - The output is one line on what starts the run and what you have at the end, then one text sketch of the path, then numbered steps, each with its `file:line`. A sketch can show branches with their conditions, the places where it waits for you, and handoffs. When actors answer each other, it shows who sends what to whom.
  - A step that no file shows is left out, and a file that could not be found is named. A trace may run longer than one screen. Repeated parts are folded, but branches never are.
- `/didnt-read` is no longer a shortcut to `/recap steps`. It now holds the full instructions and accepts an argument:
  - nothing, or `steps`: layer 1 (the decision waiting for you and what changed) and layer 3 (the numbered steps)
  - `decisions`: layer 1 only
  - `all`: all three layers
  - `diagram`: layer 1, then layer 2 as a Mermaid diagram
  - a question: Claude answers it from the last reply, then gives layer 1
- `/didnt-read` no longer asks for `Bash(cat *)` or for the `Read` rule on `shared/recap-body.md`. It is limited to Read, Grep and Glob.

## 1.3.0 - 2026-12-22

### Added

- `/understanding:show [topic]` shows the topic you name, or with no topic the point at hand. It uses the smallest view that makes the point clear:
  - a text sketch in a code block: pseudocode, a call tree, a component tree, a file tree or a `diff` of a shape
  - a widget drawn in the conversation
  - a page published as an artifact
- Claude also starts the skill on its own when you ask to see, show, draw or visualize something, when you ask where the work stands, or when you must approve something that would take paragraphs to explain. If Claude started it and one sentence is enough, Claude writes the sentence and draws nothing.
- The skill describes two widget shapes:
  - a **status board**: each plan item with its state, the steps of the work in progress, and what waits on you
  - a **request card**: what an approval changes, what it can reach, whether it can be undone, what happens if you say no, and what Claude recommends and has not checked
- Widgets need the `visualize` tools of the Claude desktop app (`read_me` and `show_widget`). Terminal and cloud sessions don't have them, so there the same content comes as text: lists, tables or ASCII sketches.
- A page is published on claude.ai, private to you until you share it, only when you ask for one. Otherwise Claude offers it in one line. If there is no artifact tool and you want a page, Claude writes one self-contained HTML file outside the repository and gives you its path.
