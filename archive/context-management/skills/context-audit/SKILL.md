---
name: context-audit
description: >
  Audit and improve CLAUDE.md, AGENTS.md and .claude/rules/ for instruction budget,
  anti-patterns and stale references, then apply approved REMOVE/MOVE/REWRITE/ADD fixes
argument-hint: "[file-path]"
disable-model-invocation: true
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash(test *)
  - Bash(readlink *)
  - Bash(realpath *)
  - Bash(md5sum *)
  - Bash(git check-ignore *)
  - Read(~/.claude/CLAUDE.md)
  - Read(~/.claude/rules/**)
  - AskUserQuestion
  - Edit
  - Write
---

# Context Audit

<context>
Context files (CLAUDE.md, AGENTS.md, .claude/rules/) are always-on prompt context, paid on every session. Claude Code's memory documentation targets under 200 lines per CLAUDE.md because longer files consume more context and reduce adherence, and files that impose unnecessary requirements can reduce task success versus no context file at all. What costs most is not length itself but lines that no longer fit: stale facts, rules that contradict each other, requirements the task does not need, restatements of what the model does unprompted. The directive counts and bands below are heuristics for spotting that pressure, not a measured capacity. The most effective files are short, with high directive density.

Output is concrete fix proposals: exact changes with rationale, budget impact, and confidence. Deterministic checks (file existence, import traversal, symlinks) are labeled separately from heuristic judgment (directive counting, generic-advice detection). The audit prunes and grows in one pass: it removes what costs more than it earns, then proposes additions financed by what the pruning freed.
</context>

<constraints>
- Never auto-commit; never delete content without presenting it to the user first
- Label every finding deterministic vs heuristic; use `~N` for heuristic counts, not false precision
- Never emit a letter grade or an aggregate quality score. A directive count is a measurement and is reported; a grade is a judgment dressed as a number and varies run to run. The health-check table and the budget band carry the summary
- A file with no findings produces a report with no proposals, and that is a complete result. Never promote a near-threshold observation to a proposal to make a thin report look thorough. The user applies what is proposed, so padding costs them real content
- CLAUDE.md and AGENTS.md get identical methodology and budget bands, but AGENTS.md enters the always-on budget only when Claude Code reads it (Phase 1 step 5 decides)
- Use Bash only for read-only verification (confirming a documented command exists in `package.json` or a Makefile); never run build, test, or migration commands on the user's repo
- Global files (`~/.claude/`) are discovered and counted, never proposed against: a project audit reports the user-scope figure and stops there. Editing cross-project instructions from inside one repo is out of scope
- Where Claude Code reads AGENTS.md directly (Phase 1 step 5), a new `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` stops it from reading AGENTS.md. Never propose to create or rename a file to one of these names unless its first line is `@AGENTS.md`; a `.claude/rules/` file has no such effect
- A safety rule (a ban or an approval step about secrets, protected paths, force-push, production) keeps its full strength: never a REMOVE for being generic, never a REWRITE that allows more than the original, and a MOVE only when it concerns nothing but edits to the files that its `paths:` match ("do not edit `vendor/`" can move to a rule on `vendor/**`)
- Never flag Claude Code native references as stale: slash commands, skill invocations, `$CLAUDE_PLUGIN_ROOT` paths, `Agent` calls (full list in `references/anti-patterns.md`). Exception: `@file` import syntax is native, but missing import targets are still findings (Phase 1 verifies them)
</constraints>

<workflow>

## Phase 1: Discovery & Load Order (deterministic)

0. `$ARGUMENTS` holds a file path when the user supplied one. In that case propose changes to that file alone, but run every step below, so that the budget covers the whole always-on surface. With no argument, present the inventory of step 6 and ask which files to audit (default: all root-level files). If AskUserQuestion is unavailable, take the default and say so.
1. Find `**/CLAUDE.md`, `**/CLAUDE.local.md`, `**/.claude/CLAUDE.md`, `**/.claude/rules/**/*.md`, `**/AGENTS.md`, plus `**/.claude.local.md` (legacy check: that leading-dot name is never loaded). Leave out `node_modules/` and other vendored paths. Then look above the project: the same names in each parent directory, the managed policy file, `~/.claude/CLAUDE.md` and `~/.claude/rules/` (`$CLAUDE_CONFIG_DIR` replaces `~/.claude` when it is set). If the user scope cannot be read, say that its figure is missing.
2. Classify each file against the load order, broadest scope first, so a project instruction lands in context after a user one:

| Scope | Location | Loading | Always-on? |
|-------|----------|---------|------------|
| Managed policy | e.g. `/etc/claude-code/CLAUDE.md` (OS-specific) | At launch, first; org-wide | Yes |
| User | `~/.claude/CLAUDE.md` | At launch | Yes (all projects) |
| User rules | `~/.claude/rules/**/*.md` | At launch, before project rules | Yes |
| Project | `./CLAUDE.md` or `./.claude/CLAUDE.md` | At launch, plus parent dirs (root-down) | Yes |
| Project rules | `.claude/rules/**/*.md` | No `paths:` → at launch, same priority as `.claude/CLAUDE.md`; with `paths:` → when matching files are read | Only without `paths:` |
| Local | `./CLAUDE.local.md` | At launch, appended after CLAUDE.md at the same level; gitignored personal prefs | Yes |
| AGENTS.md | `./AGENTS.md` | In place of CLAUDE.md, or through an import (step 5) | When loaded |
| Nested | `<subdir>/CLAUDE.md` (+ `.local`), `<subdir>/AGENTS.md`, `<subdir>/.claude/rules/` | On demand, when Claude reads files in that subdir | No |
| Imports | `@path` in any of the above | With the importing file | Follows its importer |

3. Symlinks: `readlink -f` on CLAUDE.md/AGENTS.md. One symlinked to the other → best practice, audit the canonical file only. Both independent → step 5 says which one loads; two copies with the same `md5sum` → suggest an import, so that they cannot drift apart.
4. Resolve `@path` imports recursively: relative to the importing file, max 4 hops (catches cycles), skipping code spans and fenced blocks. Verify each target with `test -e`. Count an imported file with its importer: it is always-on only when the importer is.
5. AGENTS.md loading: with the default **Project instructions** setting, Claude Code reads AGENTS.md directly when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` sits in the working directory or above it. The user's `~/.claude/CLAUDE.md`, a managed CLAUDE.md and `.claude/rules/` do not count for this check, even though the project sits under the home directory. With one of the three present, AGENTS.md loads only through an `@AGENTS.md` import or a symlink. Count a loaded AGENTS.md in the budget; flag one that a CLAUDE.md shadows without importing or linking it, since its content reaches no session, and say that the finding assumes the default setting.
6. Present a file inventory table: file, scope, always-on?, imported by, lines.

## Phase 2: Instruction Budget Scoring (heuristic)

Count directives (discrete behavioral instructions the model must track) in each always-on file:

- Bullet/list item stating a behavioral constraint = 1 ("Branch naming: feature/desc, fix/desc" = 1 constraint with examples). An imperative verb is not required: a declarative gotcha the model must respect ("the lexer treats a bare `-` as part of an identifier") is a directive
- Compound bullet = count sub-directives; split on semicolons, comma-separated imperative clauses, period-separated sentences
- Prescriptive table row = 1 per row
- Code blocks, headers, non-imperative prose, YAML frontmatter, HTML comments (Claude Code strips them) = 0 (a "Run this..." preface IS the directive)
- `@file` imports: count their directives into the importer's budget

When unsure whether something is a directive, count it, and flag ambiguous items in the report. Note split rationale for compounds. State confidence: HIGH (clear directives), MEDIUM (some ambiguity), LOW (mostly judgment calls).

Scoring bands (heuristic guidelines, not hard limits):

| File Type | Comfortable | Elevated | High pressure |
|-----------|-------------|----------|---------------|
| Root context file | <80 | 80-120 | >120 |
| Root + all @imports | <100 | 100-130 | >130 |
| Rules file (path-scoped) | <30 | 30-50 | >50 |
| Rules file (always-on) | <20 | 20-40 | >40 |
| Subdirectory context file | <40 | 40-60 | >60 |
| **Total always-on surface** | **<100** | **100-150** | **>150** |

Total always-on surface is the critical metric: every file the Phase 1 table marks always-on, with its imports. Report it split into **project-owned** and **user-scope** (`~/.claude/`) subtotals: the user's global file lands in every audit on that machine and no repo-level proposal can touch it, so an unsplit total says more about the setup than about the repo. The band verdict and the proposals concern the project-owned portion.

## Phase 3: Deterministic Checks

- **3a. Stale paths**: extract paths from backticks and prose; verify with `git ls-files --error-unmatch` then `test -e`. Skip paths with variable interpolation (`$CLAUDE_PLUGIN_ROOT`, `$VAR`), `~/.claude/` paths, paths inside illustrative code blocks, and paths that `git check-ignore -q` matches (generated or local). Outside a git repository, `test -e` alone decides. Precondition: if the checkout holds no source tree at all, report the empty checkout once and suppress 3a and 3e entirely. On a partial clone these checks turn "the tree is missing" into "the docs are stale", and acting on that deletes accurate documentation.
- **3b. Stale commands**: extract commands from code blocks and inline backticks, and resolve each against the project's declared task runner or manifest: `npm`/`pnpm`/`yarn run X` against the nearest package.json `scripts`, `bun run X` against its scripts, then a file, then a dependency's binary, `make X` against the Makefile, `cargo`/`go`/`uv`/`poetry`/`just` against their own manifests. Where the ecosystem offers no such resolution, do not flag: an unverifiable command is not a stale one. `npx` and `bunx` download a missing package, so an undeclared one is not stale either. Never flag native references (`references/anti-patterns.md`), git, standard POSIX commands, or commands with variable interpolation. Then read the manifest the other way: a script that no context file names and that a session would not guess (a required flag or order, a name that does not say what it does) is an artefact for an ADD.
- **3c. Linter configs**: detect configured linters/formatters (detection table in `references/anti-patterns.md` §1; a lint or format script in the manifest counts too): feeds Phase 4 Check 1 and gates ADD (Phase 6 rule 3).
- **3d. Structure inventory**: `.claude/rules/` file count and `paths:` frontmatter; subdirectory context files; `@file` imports; monorepo signals (multiple package.json excluding `node_modules/`, `packages/`/`apps/` dirs): feeds Phase 5.
- **3e. Architecture claims**: spot-check documented directory layouts and structure claims against the real tree. A described module that no longer exists is a stale reference, not a style issue.
- **3f. Undocumented environment**: scan env-var reads (`process.env`, `os.environ`, `std::env`) and the committed template (`.env.example`, `.env.sample`, `.env.template`) for required vars absent from the context files. Report the vars, never their values. Open no other `.env*` file, not even to list its names: it holds live values.

Every artefact 3b/3d/3e/3f surfaces is a candidate anchor for an ADD proposal (Phase 6 rule 2).

## Phase 4: Anti-Pattern Detection (heuristic)

Read `references/default-behaviors.md` and `references/anti-patterns.md`, then run the six checks. Detection keywords, examples, and proposal templates are in the anti-patterns catalog.

| # | Check | Impact | Trigger | Proposal |
|---|-------|--------|---------|----------|
| 1 | Linter overlap | HIGH | Style directive enforced by a rule that the config found in 3c turns on | REMOVE |
| 2 | Generic advice | MEDIUM | Matches a default behavior AND has zero project-specific tokens | REMOVE |
| 3 | Verbose content | MEDIUM-HIGH | Directive >30 words; inline code block >10 lines; `@file` import >50 lines, unless it is what loads an AGENTS.md; directive density <0.3 (file or section) | REWRITE |
| 4 | Non-universal instructions | MEDIUM | Directive that matters only while editing files of <20% of the codebase (subdirectory mentions, "when working on X"), strong MOVE candidate | MOVE to path-scoped rule |
| 5 | Negative without alternative | MEDIUM | never/don't/avoid that leaves the agent not knowing what to do instead, in the same or next line | REWRITE |
| 6 | Content decay | MEDIUM | Stale tech versions, uncustomized template placeholders, unresolved TODOs, `.claude.local.md`, commit-bound notes (catalog §6) | FLAG |

## Phase 5: Structural Analysis (mixed)

Using the Phase 3 inventory:

- Root >~100 directives **or** >~200 lines, AND no `.claude/rules/` or subdirectory files → recommend progressive disclosure. The two thresholds measure different things: prose-heavy files cross the line count without crossing the directive count.
- When proposing a MOVE to `.claude/rules/<topic>.md`, add `paths:` frontmatter wherever the content is file-type-specific. A rules file **without** `paths:` still loads unconditionally and saves no context: it is organization only, not budget recovery. Say which one a given MOVE buys.
- Monorepo detected AND no subdirectory context files → recommend one only for a package with a fact its code does not show, under the name the root file has (AGENTS.md in an AGENTS.md repo)
- `@file` imports present → show budget breakdown: root vs imported
- Section coverage, the value ranking that gates ADD (Phase 6): Commands (build/test/lint) HIGH, Testing HIGH, Gotchas/warnings HIGH, Environment HIGH, Architecture MEDIUM, Key Files MEDIUM, Code style LOW when a linter exists
- Multiple CLAUDE.md files with overlapping content → flag redundancy. An AGENTS.md that a CLAUDE.md shadows is the finding of Phase 1 step 5, not a redundancy; a repo with no AGENTS.md at all is not a finding

## Phase 6: Generate Proposals

Consolidate Phases 2-5 into proposals using five action types (REMOVE, MOVE, REWRITE, ADD, FLAG), each with exact content, reason, budget impact, confidence, and source phase. HIGH confidence means that a fact read in the repository settles the edit (the enabled linter rule, the manifest); an edit that rests on a judgment is MEDIUM. Templates in `references/output-format.md`; content shape for additions in `references/templates.md`, inclusion rules in `references/update-guidelines.md`.

**When one line triggers two checks, the deterministic finding wins.** A directive scoped to a path that does not exist is a FLAG first, not a MOVE: relocating it would preserve a rule guarding nothing, and a MOVE onto a dead scope recovers no budget. Same for a dead-end negative naming a missing path (Check 5): FLAG it, and mark the heuristic action `Contingent on:` that FLAG rather than dropping it, and do not apply it until the user has settled the FLAG. Contingent recoveries do not count toward the projected budget until their FLAG is resolved. Report both projections when the difference crosses a band boundary. Re-scoping an existing always-on rules file by adding `paths:` frontmatter is typed MOVE (nothing relocates, but the budget semantics are a move).

ADD is not a peer of the other four: it is subordinate and financed. Four rules:

1. **Two passes.** Compute REMOVE/MOVE/REWRITE first, giving a projected budget. Evaluate ADD only against that projected budget, never the current one. Gate on the **project-owned** projected surface, not the grand total: the user's global files are usually the larger share and no repo-level proposal can move them, so gating on the total would let a personal global file veto a well-anchored addition. If the project-owned projection does not land in the Comfortable band, list the additions in the report as deferred and do not offer them for application.
2. **Anchoring is mandatory.** Every ADD cites a concrete artefact found in Phase 3: an undocumented `package.json`/Makefile script (3b), an undocumented env var (3f), a monorepo package with no context file (3d), an architecture divergence (3e). No artefact, no ADD: unlike removals, which are bounded by what the file contains, additions are unbounded because anything could be said to be missing.
3. **Code style is a hard exception.** When 3c detects a linter, never propose an ADD about style, and each existing style line that the linter enforces becomes a REMOVE (Check 1); the rest of the section stays. This is the one place where pruning and growing would otherwise contradict each other.
4. **Signed cost, fixed order.** An ADD's budget impact is **positive** (`+N slots`): it is a cost, and the projected budget lies if it is not added back. Order the report and the application queue `REMOVE → MOVE → REWRITE → ADD → FLAG`, so additions land against a real budget. Every ADD passes the specificity test in `references/default-behaviors.md` first: an addition the next audit would flag is not an addition.

Within an action type, HIGH confidence comes first, then budget impact.

## Phase 7: Output Report

**Always output the report before making any changes.** Three tiers (full templates in `references/output-format.md`):

1. **Executive summary**: always-on budget breakdown vs ~100 recommended, health-check table, top-3 quick wins with projected budget
2. **Full proposals**: every proposal grouped by action type, with confidence and source phase; per-file Issues and Recommended additions; a Cross-file Findings block (dead `@`-import targets, an AGENTS.md shadowed by a CLAUDE.md, legacy `.claude.local.md`, empty `.claude/rules/`, content duplicated across memory files); and Deferred additions when rule 1 held any back
3. **Action plan**: execution order is removes (HIGH confidence first), moves, rewrites, financed adds, manual-review flags, with projected final budget

## Phase 8: Apply Changes (with approval)

Ask the user which proposals to apply, with these four options: every HIGH-confidence proposal / quick wins only (top 3 by budget impact) / let me choose, by category or one by one / none, keep the report. A FLAG belongs to no option: it waits for the user's decision.

For each approved proposal: use Edit for targeted changes; for MOVE, create the target rules file with `paths:` frontmatter before removing from source; for ADD, follow the section shape in `references/templates.md`; show before/after. If AskUserQuestion is unavailable (headless run), present the diffs and stop. Apply nothing. Close with the applied/skipped counts and new budget, and suggest re-running the audit after committing. If other commits have landed since these files last changed, say to run `/agent-docs-drift` before committing: it reads only the commits made after the newest change to an agent doc.

</workflow>
