---
name: clean-comments
description: >
  Audit and clean code comments with four actions: REFACTOR (comment compensates for
  unclear code), KEEP (why / external constraint / trap), REMOVE (paraphrase, decorative
  banners), FIX-VERIFY (factual claim checked against the code). Protects why and
  constraint comments; hunts comments that lie — stale cited paths, wrong hard-coded
  numbers, guarantees the code refutes. Use when the user wants to clean, audit, review
  or deslop comments, remove comment slop, or suspects stale or misleading comments.
argument-hint: "[file-pattern | --diff] [--apply]"
model: opus
allowed-tools:
  - Read
  - Grep
  - Glob
  - Edit
  - Bash(git:*)
  - Bash(rg:*)
  - Bash(bun:*)
---

# Clean Comments

<context>
Two different problems hide under "too many comments".

The cheap one is noise: a comment that restates the line below it. It wastes a
reader's second, nothing more.

The expensive one is a comment that LIES: a path that moved, a count that grew, a
"TEMPORARY" that shipped, a "stubbed" the code refutes. It sends the next reader —
human or agent — toward a wrong decision. On a real audit it outnumbered pure
paraphrase in cost by a wide margin, and no grid that only asks "does this restate
the code?" ever catches it.

So this skill judges truth as well as usefulness, and it protects the comments that
carry a why or a constraint — those are an asset, not debt.
</context>

<constraints>
- Never remove a why comment or a constraint comment. When uncertain, keep.
- Audit mode never edits a file. Apply mode only runs on approved items.
- Never confirm a comment stale without evidence. Report the claim and the
  counter-proof that settles it.
- Never clean a file slated for rewrite. Signal it; the cleanup would be thrown away.
- Never refactor code during an audit, even when a comment begs for it. Say what to
  extract in one line and move on.
- Decorative banners alone never justify a dedicated cleanup pass. They are cosmetic.
</constraints>

## Budget

- Size batches by content volume, not file count: target ~200k tokens of file content
  per hunter (the bytes of the files in scope, `wc -c`, divided by 4), never more than
  ~300k — past that the context is too full and error rates climb.
- Hunter count = ceil(total volume / 200k). Most repos need 1 to 3 hunters.
- At most 4 hunters run concurrently.
- If the estimate exceeds 4 hunters (~800k tokens in scope): stop. Show the file count,
  the estimated volume, the comment-line total (probe `--count`), and the hunter
  count. Launch nothing before the user explicitly confirms. After confirmation, run
  waves of 4, total announced up front.
- A hunter never spawns a subagent, and never invokes `claude` through Bash. No
  exception, including "just to verify".
- The sizes and counts are defaults: the user can override them in the prompt, or a
  repo can override the hunter (see Extension points).

## The bar

> A comment earns its place if it says what the code cannot: a why, an external
> constraint, a trap, a proof. A paraphrase of the line below is slop.

## Decision grid

| The comment... | Action |
|---|---|
| Compensates for a bad name | **REFACTOR** — rename, drop the comment |
| Compensates for a missing abstraction | **REFACTOR** — extract a well-named function |
| Explains a magic number | **REFACTOR** — extract a named constant |
| Carries external knowledge (business rule, browser quirk, RFC, incident) | **KEEP** |
| Carries a trap, an invariant, an order dependency, a "DO NOT" | **KEEP** |
| Carries a decision, a rejected alternative, an arbitration | **KEEP** |
| Documents an interface contract for a caller who will not read the implementation (parameters, preconditions, invariants, exceptions) | **KEEP** |
| Summarizes a block, a whole function or a module at a higher level than the code | **KEEP** |
| Restates the code, or is a decorative banner | **REMOVE** |
| Is commented-out code, with no comment that says why it stays | **REMOVE** |
| Makes a checkable factual claim | **FIX-VERIFY** — check it before you judge it |

**FIX-VERIFY** is the action the classic grid lacks. A comment that cites a file path,
a count, a state ("stubbed", "temporary", "not yet"), a symbol, or a list of consumers
is making a claim about the code. Check the claim first:

- The claim holds → it is a KEEP (or a REMOVE on its own merits).
- The claim fails → the comment lies. In audit mode, report it as a stale suspect with
  the exact sentence and the counter-proof. In apply mode, correct or delete it.

Examples of each action:

```
REFACTOR   let d;                 // days until due      → rename to daysUntilDue
REFACTOR   x * 86400000           // ms per day          → const MS_PER_DAY
KEEP       // FCC requires 30-day retention
KEEP       // Order matters: auth before session
KEEP       // Safari bug, see webkit#12345
KEEP       // Reconciles local drafts with server state; server wins on conflict
REMOVE     i++;                   // increment i
REMOVE     // ───────────────  /* ===== Helpers ===== */
REMOVE     commented-out code blocks (git history holds them)
FIX-VERIFY // Sending is STUBBED   → the code posts for real
FIX-VERIFY // see src/data/menus.ts → the file moved to contracts/
FIX-VERIFY // the 16 redirects      → there are 23 now
```

## Cross-cutting annotation: replaceable-by-code

Independent of its action, mark a comment when a code change would make it
unnecessary:

- A hard-coded number that should be derived. Fixing the sentence repairs nothing —
  it goes stale again at the next change.
- A magic number that calls for a named constant.
- A name so vague that the comment does the naming for it.

State what to extract or derive, in one line. Do not do it during the audit: it changes
code, so it waits for the user's approval of that item.

## Modes

**Audit** (default) — read-only. Classify, verify, report. No edits.

**Apply** (`--apply`, or explicit user confirmation of an audit) — execute approved
items only. With no audit in the conversation, `--apply` runs the audit first and waits
for the user to choose. Before every edit, re-read the file and find the exact comment
text of the approved item near its line: your own earlier edits shift the numbers. When
the text is gone, the file changed since the audit: skip the item, report it, never edit
blind.

Never mix the two in one pass. An audit that edits as it goes cannot be reviewed.

## Scope

Parse `$ARGUMENTS`:

- A file pattern → those files. A pattern that covers the whole repo is legitimate,
  but it goes through the budget guard like any large scope.
- `--diff` → judge only comments visible in `git diff HEAD -U20` (staged or not),
  without reading whole files, plus the new files. Cheap, good for a pre-commit review.
- Neither → what the branch changed, committed or not:
  `git diff --name-only --diff-filter=d --merge-base <target>`, plus the new files.
  `<target>` is `git symbolic-ref --short refs/remotes/origin/HEAD`, else the first of
  `origin/main`, `origin/master`, `main`, `master`, that `git rev-parse --verify`
  accepts (a stale local origin/HEAD points to a branch that no longer exists). None
  does → ask the user. On the target branch itself, with nothing changed, fall back to
  `git diff --name-only --diff-filter=d HEAD~5`, or to every file when the history is
  shorter. Say in the report which target you took.
- `--apply` → apply mode (see above).

Git does not list a new file in a diff before it is added:
`git ls-files --others --exclude-standard --full-name :/` does. Both commands print
paths relative to the repository root.

Whatever the scope, the probe (step 1) still runs on the whole repo — it is free.
Hunters read only the files in scope.

Ask the user for a survives/dies map when the repo has a rewrite in flight, or accept
one they volunteer.

## Workflow

### Step 1: Mechanical pre-pass

Run the probe before any judgment:

```bash
bun ${CLAUDE_PLUGIN_ROOT}/skills/clean-comments/scripts/check-cited-paths.ts <repo-root>
```

Whether a cited path exists is a fact, not an opinion — a script settles it across the
whole repo in seconds, and a fact does not need an LLM. Feed the output into the rest
of the pass:

- A path "not found" is a stale suspect, not a lie yet: read the comment. It lies when it
  names a file this repo should hold today, not when the path is an import alias
  (`@/lib/x.ts`), a `.js` import of a `.ts` file, an example, a file created at run time
  or another package's.
- A path the probe does not list resolved somewhere, maybe to a file of the same path in
  another directory. Do not look for the file again; check what else the comment says of
  it.

A second run with `--count` gives the comment-line count per file, the hunters'
denominator. Its total covers the whole repo: add up the files in scope.

What the probe does not see, and you must: a bare filename with no directory, a path with
no extension or with `[`, `$` or `~` in it, files under an excluded directory (`build`,
`out`, `dist`, `vendor`, `.claude`...), Python docstrings, SQL `--` comments. It reads
shell, SQL, CSS, HTML and YAML files only when `--ext` names them, and needs `--root` for
paths relative to a project area it did not derive. `--help` lists the flags and their
defaults.

### Step 2: Classify

For every comment in scope, apply the grid. Run tests 1 to 4 in order, and test 5 on
every comment, a KEEP included:

1. **Deletion test** — delete it: is anything lost that the code does not say? No →
   REMOVE (paraphrase). Only what a better name, a named constant or an extracted
   function would say → REFACTOR. Decorative banners fail this test by definition.
   Discriminant: a comment that restates ONE line or ONE expression is a paraphrase; a
   comment that summarizes a BLOCK, a whole FUNCTION or a MODULE at a higher level is an
   abstraction → KEEP, even though it "restates" the code.
2. **Contract test** — does it document the interface for a caller who will not read
   the implementation (parameters, preconditions, invariants, exceptions)? Yes → KEEP.
3. **Why test** — does it carry a decision, a rejected alternative, an arbitration?
   Yes → KEEP.
4. **Trap test** — does it carry an external constraint, an invariant, a proof, a past
   incident, a "DO NOT"? Yes → KEEP, even if it reads long-winded.
5. **Truth test** — does it claim something checkable? → FIX-VERIFY, whatever the other
   tests answered: a trap that cites a dead path is worth keeping, once corrected.

When torn: trap > why > paraphrase. A comment that is half useful and half chatty is
classed on its useful half. Torn between paraphrase and abstraction → KEEP: an
abstraction deleted by mistake costs more than a paraphrase kept.

### Step 3: Verify the claims

Two cost levels. Level M (mechanical, one command: cited path via the probe, cited
symbol or count of a literal pattern via `rg`) is free and open to hunters. Level S
(semantic: counts that need imports or evaluation, dated states, consumer lists,
guarantees) belongs to this strong pass alone — hunters flag those suspects, they never
verify them.

Read-only checks, in the order to reach for them:

| Claim | Check |
|---|---|
| Cited path | Probe output from step 1 |
| Hard-coded count | Recount the real thing in its declaration. `bun -e 'import { X } from "./m.ts"; console.log(Object.keys(X).length)'` also runs the module's top level: only when that does nothing else |
| Cited symbol or constant | `rg -n "SYMBOL" <area>` — zero hits outside the comment itself is a suspect |
| Dated state ("temporary", "not yet", "in phase 2") | `git log --oneline -3 -- <file>` and `git log -S "fragment of the sentence" --oneline` |
| Guarantee ("only", "never", "strictly identical") | Read the code it names and look for one counter-example |
| Any occurrence count | `rg -o "pattern" <file> \| wc -l` — never `grep -c`, which counts lines, not occurrences |

Nothing that writes: no `sed -i`, no `>` redirection, no `git add`/`commit`/`checkout`.

### Step 4: Scale the hunt

Small scope (a handful of files) → do it inline.

Large scope → fan out hunters under the budget above. The agent is
`clean-comments:comment-hunter`, or the repo's own `comment-hunter` when your list of
agents shows one. Give each hunter:

- Its batch: absolute path, comment-line count from the probe's `--count` output
  (its denominator), fate tag (`survives` / `dies` / `dies-partial` / `unknown`)
  when a map exists.
- The probe output lines that concern its batch.
- A report path on disk to write its fragment to — in a session temp directory,
  never inside the audited repo.

Each hunter writes its full deliverable to that path and answers in three lines. The
detail lands verbatim, your context stays light. Then run one strong arbitration pass
over the collected suspects only; the claims under VERIFIED-OK are cleared.

The hunters' categories map to the actions: `paraphrase` → REMOVE; `compensates` →
REFACTOR; `why`, `constraint-trap`, `api-contract` and `abstraction` → KEEP;
`stale-suspect` → FIX-VERIFY.

### Step 5: Report

Group by file, actions in this order: FIX-VERIFY, REFACTOR, REMOVE, KEEP. An item to
apply quotes its comment, the first and last lines of a block: apply mode finds it by
that text.

```
## src/billing.ts

### FIX-VERIFY (1)
- L4: "Sending is STUBBED" — refuted: wizard.ts:620 posts to /api/orders

### REFACTOR (2)
- L45: `let d; // days until due` → rename d to daysUntilDue [replaceable-by-code]
- L89: `* 86400000 // ms per day` → const MS_PER_DAY [replaceable-by-code]

### REMOVE (2)
- L23: `return result; // return the result` — restates the code
- L60-62: `// ─────────` to `// ─────────` — decorative banner around "Helpers"

### KEEP (2)
- L34: GDPR Article 17 — legal requirement
- L156: setTimeout needed, direct call races

Summary: 1 lie, 2 refactors, 2 removals, 2 kept.
```

Then ask which items to apply. In apply mode, execute approved items only: corrections
and deletions first, renames and extractions after, KEEP items untouched. A rename or an
extraction changes code: update every use, then run the project's checks.

## Extension points

A repo can override the vendored hunter with its own
`.claude/agents/comment-hunter.md`: house bar, working language, local vocabulary,
its own fate map. The skill supplies the mechanism, not the house style.

An override written during the session may not be listed yet, and launching it fails with
"Agent type 'comment-hunter' not found". Either restart the session, or launch
`clean-comments:comment-hunter` with a prompt that starts with "read <path to the .md>
first and follow it to the letter".
