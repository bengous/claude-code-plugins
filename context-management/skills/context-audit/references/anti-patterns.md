# Anti-Pattern Detection Catalog

Reference catalog for Phase 4 (Anti-Pattern Detection). Organized by detection type with keyword patterns, examples, and proposal templates.

---

## 1. Linter Overlap

**Severity:** HIGH. These directives are enforced by tools and waste budget every session.

### Config files that signal linter presence

| File | Tool | Domain |
|------|------|--------|
| `biome.json`, `biome.jsonc` | Biome | formatting, linting, import sorting |
| `.eslintrc*`, `eslint.config.*` | ESLint | linting |
| `.prettierrc*`, `prettier.config.*` | Prettier | formatting |
| `.editorconfig` | EditorConfig | indentation, line endings |
| `deno.json`, `deno.jsonc` | Deno | formatting, linting |
| `ruff.toml`, `pyproject.toml [tool.ruff]` | Ruff | Python linting, formatting |
| `pyproject.toml [tool.black]` | Black | Python formatting |
| `.stylelintrc*` | Stylelint | CSS linting |
| `.rubocop.yml` | RuboCop | Ruby linting |
| `rustfmt.toml`, `.rustfmt.toml` | rustfmt | Rust formatting |
| `.clang-format` | clang-format | C/C++ formatting |
| `oxlint.config.*`, `.oxlintrc.json` | Oxlint | linting |
| `.oxfmtrc.json*` | Oxfmt | formatting |
| `.golangci.*` | golangci-lint | Go linting |
| `.flake8`, `setup.cfg [flake8]` | Flake8 | Python linting |
| `eslintConfig`, `prettier` keys in `package.json` | ESLint, Prettier | linting, formatting |

### Overlap keywords

These words mark the directives to check, not the ones to remove. Open the config: propose a REMOVE only for a directive that a rule enforces, turned on by the config or by a preset it extends, and name that rule. A preset enforces less than its name suggests: ESLint's `recommended` checks neither naming nor indentation. A directive with no such rule stays.

**Indentation/whitespace:** indent, tab, space, 2-space, 4-space, whitespace, trailing whitespace, line ending, newline, EOL

**Formatting:** semicolon, trailing comma, single quote, double quote, quote style, line length, max line, print width, bracket spacing, brace style, parentheses

**Import/module:** import order, sort import, import style, import grouping, barrel import, re-export

**Naming:** camelCase, PascalCase, snake_case, SCREAMING_SNAKE, naming convention, variable naming

### Proposal template

```
REMOVE: Lines X-Y
Content: "[the style directive]"
Reason: Already enforced by [tool] rule [rule name] via [config file]. Linter rules are deterministic
  and run automatically, so duplicating them in the context file wastes instruction budget
  without improving behavior.
Budget impact: Recovers ~1 directive slot
Confidence: HIGH (rule read in the config; without a rule to name, no proposal)
```

---

## 2. Generic Advice

**Severity:** MEDIUM. Wastes budget but does not actively mislead.

### Detection approach

Propose a REMOVE only when both hold: the directive matches a pattern of `default-behaviors.md` (sibling file in this directory), and it fails that file's **specificity test** (no file path, tool name, library name, custom term or concrete command). A directive that matches no pattern stays, even without such a token: "Answer in French" or "Ask me before adding a dependency" is a choice Claude cannot infer.

### Common generic phrases

- write clean code
- follow best practices
- use meaningful names / descriptive names
- keep code readable / maintainable
- be consistent
- follow conventions
- use proper error handling
- write good tests / comprehensive tests
- keep functions small / focused
- don't repeat yourself / DRY
- separate concerns
- single responsibility
- document your code
- comment complex logic (unless paired with specific file/pattern)

### Proposal template

```
REMOVE: Line X
Content: "[generic directive]"
Reason: Fails the deletion test: removing this would not cause Claude to make mistakes.
  [Choose one:]
  - Claude already does this by default (see default-behaviors.md)
  - This contains no project-specific information
Budget impact: Recovers ~1 directive slot
Confidence: MEDIUM (heuristic judgment; verify directive has no hidden project-specific value)
```

---

## 3. Verbose Content

**Severity:** MEDIUM-HIGH. Directly inflates token cost of always-on context.

### Detection signals

- **Long directives:** Single bullet/directive exceeding ~30 words where a shorter version conveys the same meaning
- **Embedded code blocks:** Code blocks >10 lines inline (should reference file path instead)
- **Large @file imports:** Imported files >50 lines (should be "see X for details" and let agent read on demand). Never an `@AGENTS.md`: the CLAUDE.md that holds the import also stops Claude Code from reading AGENTS.md directly, so a plain mention in its place takes the project's instructions out of every session. Trim or move the content of the AGENTS.md instead
- **Low directive density:** File where directives / total lines < 0.3 (more than 70% overhead)
- **Explanation-heavy sections:** More prose than directives in a section

### Proposal templates

A rewrite cuts words, not facts: every reason, condition and command of the original stays, commands whole.

**Verbose directive:**
```
REWRITE: Line X
Before: "[verbose version, N words]"
After: "[concise version, M words]"
Reason: Same directive, N% fewer tokens. The concise version preserves all actionable information.
Budget impact: Token savings (~N-M words), clarity improvement
Confidence: MEDIUM (rewrite preserves meaning; verify)
```

**Embedded code block:**
```
REWRITE: Lines X-Y
Before: [10+ line code block embedded inline]
After: "See `path/to/file` for [description]"
Reason: Embedded content consumes budget every session. Reference the file path instead
  and let the agent read on demand when relevant.
Budget impact: Significant token savings (~N lines removed from always-on context)
Confidence: MEDIUM (verify the referenced file exists and is discoverable)
```

**Large @file import:**
```
REWRITE: Line X
Before: "@path/to/large-file.md"
After: "For [topic], see `path/to/large-file.md`"
Reason: @file imports embed the entire file into every session context. At N lines,
  this import consumes significant budget. Converting to a reference lets the agent
  read it only when relevant.
Budget impact: Recovers ~N directive slots from always-on surface
Confidence: MEDIUM (the size is measured; whether every session needs the content is a judgment)
```

---

## 4. Non-Universal Instructions

**Severity:** MEDIUM. Each wastes budget in sessions where it's irrelevant.

### Detection signals

**Path-specific directives:** References to specific subdirectories or file patterns:
- "When working on the API..."
- "In `src/frontend/`..."
- "For database migrations..."
- "In React components..."

**Conditional language:**
- "when working on", "for X projects", "if using", "only for", "in the case of"
- "only applies to", "specific to", "when you encounter"

**Framework/library-specific in partial codebases:** Directives mentioning libraries that only apply to part of the codebase (e.g., "Use Zod for validation" in a monorepo where only the API uses Zod).

### Scope assessment

Estimate what fraction of the codebase a directive covers:
- Count files/directories referenced by the directive
- Compare to total codebase size
- If <20% coverage, it's a strong candidate for path-scoped rule

A path-scoped rule loads when Claude reads or edits a matching file, and at no other time. So move only what matters while editing those files. A directive about running a command ("for migrations, run `make migrate`, never `psql`") stays: running a command opens no matching file.

### Proposal template

```
MOVE: Lines X-Y → .claude/rules/[suggested-name].md
Content: "[section or directive]"
Reason: These directives reference [specific area] which represents ~N% of the codebase.
  Moving to a path-scoped rule means they load only when Claude works on those files,
  freeing budget in the ~(100-N)% of sessions where they're irrelevant.
Suggested file:
  ---
  paths:
    - "[glob pattern, e.g., src/api/**]"
  ---
  [moved content]
Budget impact: Recovers ~N directive slots from always-on surface
Confidence: MEDIUM (scope estimate is heuristic; verify paths are correct)
```

---

## 5. Negative Instructions Without Alternatives

**Severity:** MEDIUM. Leaves the agent stuck with no path forward.

### Detection pattern

Look for directives containing negative keywords:
- never, don't, do not, avoid, must not, should not, shouldn't, can't, cannot, won't

Then check whether the same directive (or the immediately following one) says what to do in place of the forbidden thing. The verb inside the prohibition ("never use X") is not an alternative.

If the agent would not know what to do instead, it's a dead-end negative. A ban that is complete as it stands is not one: "Never commit `.env`" or "Never force-push a shared branch" asks for nothing in its place. Leave it.

### Examples

**Dead-end (flag):** "Never use the `any` type"
**With alternative (ok):** "Avoid `any`; prefer `unknown` with type narrowing"

**Dead-end (flag):** "Don't use default exports"
**With alternative (ok):** "Use named exports instead of default exports"

**Dead-end (flag):** "Don't call `fetch` directly"
**With alternative (ok):** "Call the API through `src/api/client.ts`, never `fetch` directly"

**Complete ban (leave):** "Never use `--force` with git push"

### Proposal template

```
REWRITE: Line X
Before: "[negative directive without alternative]"
After: "[the same prohibition, with the alternative]"
Reason: Negative-only directives leave the agent with no path forward. Adding the
  alternative the repository shows makes the instruction actionable.
Budget impact: Same directive count, improved adherence
Confidence: MEDIUM (verify the suggested alternative is correct for this project)
```

---

## 6. Content Decay

Content that was accurate when written and has silently stopped being so. All five are **FLAG**,
never automatic removal: the file states something that may still be true, and only the author
can tell. A decay finding names what it saw and what to check; it does not propose a rewrite.

This is the audit direction, and it is deliberately more cautious than the authoring direction.
`update-guidelines.md` rules some of the same content (commit-bound notes, one-off fixes) out
of bounds outright; that is the ADD filter, and it is categorical because nothing is lost by
declining to write a line. Removing a line already in the file is not symmetric: it may be the
only trace of a real constraint. Never treat an `update-guidelines.md` prohibition as licence to
auto-remove existing content.

| Signal | Why it decays | What to check |
|--------|---------------|---------------|
| Pinned tech versions in prose ("we use React 18", "Node 20") | The repo upgrades; nothing re-reads the context file | Compare against `package.json`, `.tool-versions`, lockfiles |
| Uncustomized template placeholders: `<command>`, `<path>`, `<purpose>`, `[describe]` | A template was copied and never filled in | Any placeholder token surviving from `references/templates.md` |
| Unresolved `TODO` / `FIXME` / `TBD` inside a context file | Instructions are not an issue tracker; a stale TODO reads as a live instruction | Whether the work landed, or belongs in an issue instead |
| A file literally named `.claude.local.md` | The leading-dot name is never loaded, so its content reaches no session | Rename to `CLAUDE.local.md` and add that name to `.gitignore`. In a repo whose AGENTS.md is read directly, the renamed file must start with `@AGENTS.md`, or Claude Code stops reading AGENTS.md |
| Commit-bound notes: PR numbers, incident IDs, "as of the refactor in #412", past-tense narration | A rule's authority is the behavior it prescribes, not the incident that motivated it | Restate as a current rule, or drop it |

### Proposal template

```
FLAG: Line X
Content: "[exact content]"
Issue: Content decay, [which signal above]
Suggestion: [what to verify, against which source of truth]
Confidence: MEDIUM (the claim may still hold; only the author can confirm)
Source: Phase 4.6
```

---

## Claude Code Native References (Do NOT Flag)

These patterns are valid Claude Code ecosystem references and must not be flagged as stale or broken:

| Pattern | What it is |
|---------|-----------|
| `/command-name` | Slash command invocation |
| `Skill(skill: "name")` | Skill invocation |
| `${CLAUDE_PLUGIN_ROOT}/...` | Plugin-relative path (resolved at runtime) |
| `Agent(...)` | Subagent tool call |
| `.claude/rules/`, `.claude/settings.json` | Claude Code config paths |
| `~/.claude/CLAUDE.md` | Global config path |
| `CLAUDE.local.md` | Local override file |
| `@path/to/file` | File import syntax |
