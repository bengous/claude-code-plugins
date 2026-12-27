# Changelog

What each version of claude-meta-tools changed for the person using it, newest first.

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
