Closes #470.

**Why** The hook and the CLI each parsed the plan's headings their own way, so a plan the CLI passed was denied by the hook.

**Danger** two-way door · reach: plans already approved keep their comment, but a plan the old parser let through can be denied once on its next revision.

**Start at** the contract, `scan()` in `plan-lint.ts`; read in this order: `plan-lint.ts`, `gate-plan.ts`, `plan-comment.ts`.

Blue: new. Rounded: a script; rectangle: a function or what it returns. Both scripts now read a plan through one function.

```mermaid
flowchart TB
  gate(["gate-plan.ts"]) --> scan["scan() in plan-lint.ts"]
  comment(["plan-comment.ts"]) --> scan
  scan --> heading["one reading of the headings"]
  classDef new fill:#e2eef4,stroke:#1d5b78,color:#0f3346
  class scan,heading new
```

```diff
  gate-plan.ts
-   headingsOf(plan)            its own regex
+   scan(plan).heading          plan-lint.ts
  plan-comment.ts
-   splitSections(plan)         a third regex
+   scan(plan).heading          plan-lint.ts
```

**Proof**

| Situation | Before | After |
|---|---|---|
| `## Open questions ##`, closing hashes | CLI: open-question, hook: none | both: open-question |
| a heading inside a fence | hook: a heading | both: no heading |
| a plan with no heading | CLI and hook: no finding | the same |

```console
$ bun test ./plan-lint.integration.test.ts -t 'headings'
base c27f9a4: exit 1, 1 pass, 2 fail
change: exit 0, 3 pass, 0 fail
```

- Played: the CLI on 14 plans.
- Not played: the hook in a session.

**Decided**

- `scan()` stays in `plan-lint.ts` rather than a module of its own: its two readers sit beside it.
- The deny message is unchanged, so a session mid-plan sees no new text.

<sub>Written by Claude</sub>
