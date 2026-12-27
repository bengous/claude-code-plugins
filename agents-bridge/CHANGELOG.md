# Changelog

What each version of agents-bridge changed for the person using it, newest first.

## 2.0.0 - 2026-12-27

### Removed

- `adversarial-review` skill: `/agents-bridge:adversarial-review` and its review prompt are gone. To review local git changes, use the `codex` skill with its `audit` role and name the diff in the prompt, for example `git diff HEAD` or `git diff <base>...HEAD`. Codex reads the diff itself.

### Changed

- `codex` skill: the "When to use" section used to say "For local git changes, uncommitted work or a branch against its base, use `/agents-bridge:adversarial-review`, which reads the diff directly." It now says "To review local git changes, use the `audit` role and name the diff in the prompt, `git diff HEAD` or `git diff <base>...HEAD`: Codex reads it itself."
- `critique` skill: the guidance for reviewing local git changes used to point to `/agents-bridge:adversarial-review`. It now says to use the `codex` skill with its `audit` role and name the diff in the prompt.

## 1.12.7 - 2026-12-22

### Changed

- `critique` skill: the description Claude reads to decide when to offer the skill ended with "Use to cross-check a Claude design, refactor, API, or fix with a non-Claude model before acting on it." It now ends with "Use when a Claude design, refactor, API, or fix should be cross-checked with a non-Claude model before acting on it."
- `pair-planning` skill: the description ended with "Use at the start of a task to align two frontier models on the approach before implementation." It now ends with "Use when a task starts and two frontier models should align on the approach before implementation."
