# Changelog

What each version of understanding changed for the person using it, newest first.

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
