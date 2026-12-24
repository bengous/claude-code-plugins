# Views

One worked example per view; read the section the change needs. Contents: a flow, a relation, an architecture, a data model, moved directories, logic, a call tree, a component tree, contrasts that share no shape, a decision in the code, something a user sees.

Most show one change of 152 files: about 120 of them moved into `archive/`, a pipeline taken out of every tool, a data model changed. The call tree and the component tree come from Matt Pocock's `pr` and Dex Horthy's `show-me`: `../CREDITS.md`.

## A flow: before and after

In a whole body: `bodies/flow.md`.

**Before**: the agent hands the review to the factory, and the owner learns nothing.

```mermaid
%%{init: {"sequence": {"wrap": true, "width": 100, "actorMargin": 30}}}%%
sequenceDiagram
  autonumber
  participant A as agent
  participant F as factory
  participant O as owner
  A->>F: marks the pull request ready
  F->>A: review round, Important finding
```

**After**: the third failed round hands it to the owner.

```mermaid
%%{init: {"sequence": {"wrap": true, "width": 100, "actorMargin": 30}}}%%
sequenceDiagram
  autonumber
  participant A as agent
  participant F as factory
  participant O as owner
  A->>F: marks the pull request ready
  F->>A: review round, Important finding
  F->>O: third failed round: needs-human
  O->>A: a comment that says what to do
```

## A relation the decision hangs on: one diagram

In a whole body: `bodies/cross-module.md`, where two scripts now read a plan through one function.

## An architecture: the shape changes

A part goes with its links, and no flow moves. The body holds one diagram, of what stands after the change: what replaced the old shape is in blue, what was archived is dashed, and the shape before is what the issue describes. The legend comes first.

Blue: new, or a new role. Dashed: archived. Rounded: a script or a command; rectangle: a file; hexagon: a gate that blocks.

The tree is the source, edited directly, and `verify` reads only it.

```mermaid
flowchart TB
  edit(["one edit + one commit"]) --> tree["data/bengolea.json<br/>the one source"]
  old["archive/constitution/<br/>pipeline, frozen"] -.-> tree
  tree --> site(["export → site"])
  tree --> verify{{"bun run verify"}}
  classDef new fill:#e2eef4,stroke:#1d5b78,color:#0f3346
  classDef archived fill:#efe9dd,stroke:#7a6a4f,stroke-dasharray:5 4,color:#3d3426
  class edit,tree,verify new
  class old archived
```

Read by `io.ts`, `validate.ts`, `normalize.ts`, `viz-payload.ts`, `gedcom.ts`.

## A data model: one view, the shape survives

`Person` keeps its links; a union and two kinds of source are new. One diagram, the delta in blue. Rectangle: a record; rhombus: a union.

```mermaid
flowchart TB
  P["Person"] -- "sources · at least 1" --> S{"Source"}
  S --> book["book<br/>photo, bookPage"]
  S --> research["research<br/>title, url?, consulted"]
  S --> testimonial["testimonial<br/>by, stated"]
  classDef new fill:#e2eef4,stroke:#1d5b78,color:#0f3346
  class S,research,testimonial new
```

## Moved directories: the tree diff

`tree-diff.ts` prints 24 lines for the 152 files. Trimmed to what the reader needs, `scripts/` opened on the one file that matters, each line commented:

```diff
+archive/constitution/                # the pipeline, frozen, run by no tool
+├── data/  ← data/ (69 of 70 files)  # pages, decisions, logs
+├── scripts/  ← scripts/ (27 of 40 files)
+└── README.md                        # how to replay it from the tag
 data/
+└── bengolea.json  ← family.draft.json  # the one source, edited directly
 scripts/lib/
 └── types.ts                         # the tree schema only
 packages/  (9 files modified)
```

## Logic: pseudocode as a diff

The surrounding shape exists; only the lines that change are marked:

```diff
 retry(request)
-  a failure         → raise
+  a timeout         → wait, then send again, three times at most
+  any other failure → raise
```

## Runtime control flow: a call tree

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

A change to it, as a diff of the same tree:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
   navigateToSession
+    subscribeToEvents
```

## UI structure: a component tree

With the state and module boundaries that matter:

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

A change to it:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

## Contrasts that share no shape

Rows that no single diagram or diff can hold together. One line per cell.

| | Before | After |
|---|---|---|
| What `verify` reads | 54 pages, 11 decision and log files, the draft | `data/bengolea.json` |
| Fix a date | write a decision, re-run three scripts | edit, cite, commit |
| Replay the build | the pipeline in `scripts/` | `git worktree add ../constitution constitution` |

## A decision in the code

The line the decision hangs on, then two lines.

```text
data/bengolea.json: persons[0].sources[0].kind: missing (expected one of book, research, testimonial), beside an unknown field "knd"
```

The union words its own refusal, then hands back to the shared wording for every other error. A misspelt key is named instead of reported as a failed union.

## Something a user sees

```markdown
**Before**, the settings page on a phone:
![The language menu overflows the header](<capture dir>/before.png)

**After**, the same page:
![The language menu fits under the header](<capture dir>/after.png)
```

`<capture dir>` is the absolute path given to `--attach`. A transition gets a clip for the After: `video.md`.
