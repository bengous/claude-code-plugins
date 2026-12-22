# Factory lifecycle

[ARCHITECTURE.md](ARCHITECTURE.md) says why each piece is there. This page shows what the factory does today, as this repository runs it: who acts at each phase, the states of a pull request, one real change end to end, and a table of every state.

`scripts/gates/check-factory-diagrams.ts` holds this page to the code: it fails when a label the factory's code reads or writes, a check the ruleset requires or a workflow is missing here, or when a row of the state table names a label the code no longer has. It checks names, not arrows: a transition drawn wrong stays green until someone reads it.

## Lanes

One lane per actor, the phases numbered from the issue to the release and read left to right. An arrow crosses a lane when one actor hands the work to another; a dotted one is the other way to the same step.

```mermaid
flowchart LR
  subgraph OW["Owner"]
    O1["1 Issue: asks for a change"]
    O2["2 Dispatch: labels his issue ready"]
    O6["6 Gate: human-approved, ok on his brief, merge-report, floor-lifted"]
    O7["Stop: comments what to do, removes needs-human"]
    O8["8 Release: starts it, approves its pull request once"]
  end
  subgraph CO["Coordinator"]
    C1["1 Issue: writes it from the owner's words"]
    C3["3 Work: or a direct thread codes it, no issue"]
    C6["6 Gate: tells the owner what waits on him"]
  end
  subgraph WK["Worker session"]
    W2["2 Dispatch: claims it, ready off, in-progress on"]
    W3["3 Work: implements, runs verify; blocked, or blocked-by-trunk"]
    W5["5 Rounds: fixes, answers each thread, marks ready"]
  end
  subgraph HK["Hooks"]
    H3["3 Work: require-verify.sh refuses an end of turn on an unverified tree; guard-owner-labels.ts refuses an owner move from his machine"]
    H4["4 Pull request: stop-publish.ts opens it"]
  end
  subgraph CK["GitHub checks"]
    K2["2 Dispatch: dispatch.yml fires the routine"]
    K4["4 Pull request: test from ci.yml, a flaky issue for a test that passed on retry"]
    K5["5 Rounds: conflict.yml, needs-human at the third conflict"]
    K6["6 Gate: owner-gate.yml gives tier:low or tier:human, sends a Renovate major or replacement to the classifier, holds an exploratory report, signs owner-gate (signed)"]
    KM["6 Gate: owner-mention.yml; owner-brief.yml opens the brief, lists the proposed issues, brief-approved on his ok"]
  end
  subgraph RV["Review"]
    R5["5 Rounds: review.yml, Tour n/3, needs-human on a force-push; review-relaunch.yml restarts a review that failed before its verdict"]
  end
  subgraph TR["Trunk"]
    T7["7 Merge: auto-merge.yml arms it, GitHub squashes it into dev, merge-net.yml merges it when GitHub leaves it open; unclaim.yml takes in-progress off"]
    TX["trunk-red.yml opens a trunk-red issue, renovate-red.yml a renovate-red one"]
    T8["8 Release: daily-release.yml, once a day when switched on, has release.ts bump the versions in a release pull request, wait for the owner's approval, merge it, move main and tag"]
  end
  O1 --> C1 --> O2 --> K2 --> W2 --> W3 --> H3 --> H4 --> K4
  C1 -.-> C3 -.-> K4
  K4 --> R5 --> W5
  K4 --> K5 --> W5
  R5 --> K6 --> KM --> C6 --> O6 --> T7
  R5 -.-> O7
  T7 --> TX
  T7 --> T8
  O8 -.-> T8
```

## States of a pull request

Each transition is named by what triggers it. `test`, `review`, `owner-gate` and `owner-gate (signed)` are the checks the ruleset requires, with every review thread resolved.

```mermaid
stateDiagram-v2
  state "Draft: the author's turn" as Draft
  state "Ready: the factory's turn" as Ready
  state "Round: review.yml, Tour n/3" as Round
  state "Green: no Important finding" as Green
  state "Waits on the owner" as WaitsOwner
  state "Report held" as Held
  state "Stopped: a draft naming the owner" as Stopped
  state "needs-human" as NeedsHuman
  state "Merged into dev" as Merged
  state "Closed" as Closed
  [*] --> Draft: the session opens it
  Draft --> Ready: marked ready, every thread answered
  Ready --> Round: the ready starts a round
  Ready --> Draft: red test, a conflict, or the owner comments
  Round --> Draft: an Important finding, a third failed round asks for a new approach
  Round --> Stopped: a fourth failed round
  Stopped --> Ready: the owner comments, a ready runs a fresh count of three
  Round --> Green: no Important finding
  Green --> Green: Nits, the author answers and resolves each thread
  Green --> Merged: tier low, every check green, every thread resolved
  Green --> WaitsOwner: tier human
  WaitsOwner --> Merged: human-approved or ok on his brief, on this head
  WaitsOwner --> Draft: a push removes the approval
  Ready --> Held: it answers an exploratory issue
  Held --> Green: the owner adds merge-report
  Held --> Closed: the owner reads it and closes it
  Draft --> NeedsHuman: a force-push or a third conflict
  Ready --> NeedsHuman: a force-push or a third conflict
  NeedsHuman --> Draft: the owner comments, then removes the label
  Merged --> [*]
  Closed --> [*]
```

## One change end to end

A real fix from a direct thread (#674): one Important finding and its round trip. A Worker's change differs at two steps: `dispatch.yml` starts it on the owner's `ready`, and `stop-publish.ts` opens its pull request at the end of its turn.

```mermaid
sequenceDiagram
  actor O as Owner
  participant C as Coordinator
  participant T as Thread session
  participant G as GitHub checks
  participant R as Review
  participant D as Trunk
  O->>C: asks for the fix in the project chat
  C->>T: starts a direct thread, no issue
  T->>T: codes the fix, runs verify
  T->>G: opens the pull request, marks it ready
  G->>R: review.yml starts Tour 1/3
  R-->>T: one Important finding, the test does not pin the gate
  R->>G: review red, back to draft
  T->>T: fixes the test, runs verify, resolves the thread
  T->>G: pushes, marks it ready
  G->>R: Tour 2/3
  R-->>G: no blocking finding, review green
  G->>G: test green, owner-gate gives tier human
  C->>O: asks for his label, with a diagram
  O->>G: human-approved on this head
  G->>D: auto-merge squashes it into dev
```

## Every state

Who acts, what the factory does, and where it runs. A label row names the label as GitHub shows it; the other rows are the states GitHub gives a pull request.

| State | Who acts | What the factory does | Where it runs |
|---|---|---|---|
| **Draft** | the author: the Worker, a direct thread or a session on the owner's machine | no round reads it; `review` fails with "A draft is not reviewed" | the author's session |
| **Ready** | the factory | `review`, `test`, `owner-gate` and `conflict` read the head | GitHub Actions, each workflow as `dev` holds it |
| **Stopped** | the owner | the fourth failed round leaves a draft whose recap names him; a ready of the author's is refused until his comment | `review.yml` |
| **Merged** | GitHub | squashes it once every required check is green and every thread resolved | the `dev` ruleset, `auto-merge.yml`, `merge-net.yml` |
| `ready` | the owner, on his own issue or one his agents opened, no app | `dispatch.yml` fires the routine; the brief's ok and `trunk-red.yml` put it back too | GitHub Actions, then a claude.ai cloud session |
| `in-progress` | the Worker | claims the issue so a second fire stops; `unclaim.yml` takes it off once the issue closes | the Worker's session, then GitHub Actions |
| `blocked` | the Worker | marks an issue stopped by something outside it; the owner labels it `ready` again | the Worker's session |
| `blocked-by-trunk` | the Worker | a test fails on the red trunk itself; `trunk-red.yml` restarts the issue once `dev` is green | the Worker's session, then GitHub Actions |
| `needs-human` | the factory, then the owner | stops a pull request at a force-push or a third conflict, an issue after two failed repairs; nothing moves until he comments and removes it | `review.yml`, `conflict.yml`, `trunk-red.yml`, `renovate-red.yml` |
| `trunk-red` | the factory | the repair issue of a red `dev`; a green run closes it if no Worker claimed it | `trunk-red.yml` |
| `renovate-red` | the factory | the repair issue of a Renovate update that turned `test` red, one attempt per update | `renovate-red.yml` |
| `tier:low` | the factory | the head lands once `test` and `review` are green | `owner-gate.yml`, the floor then the classifier, which holds no change that ships with a release |
| `tier:human` | the factory, then the owner | the head waits for his approval; `owner-mention.yml` or the brief tells him | `owner-gate.yml` |
| `human-approved` | the owner, no app | approves this head; any push removes it | his GitHub page, read by `owner-gate.yml` |
| `floor-lifted` | the owner, no app | lets the kind of a reverted `tier:low` pull request past the floor again | his GitHub page, read by `.github/factory/tier.ts` |
| `exploratory` | the owner on the issue, the factory on its pull request | holds the report before any tier; the brief lists it under reports to read | `owner-gate.yml` through `scripts/ci/report-hold.ts` |
| `merge-report` | the owner, no app | lets a held report be judged and merged from its tier | his GitHub page, read by `report-hold.ts` |
| `brief` | the factory | the owner's brief, once a day at his hour and when he asks for one; his one comment decides what it lists | `owner-brief.yml`, `dispatch.yml` |
| `proposed` | an agent, then the owner | marks an issue an agent proposes he start: his brief lists it, his `go` on the brief starts it | `owner-brief.yml`, `dispatch.yml` through `scripts/ci/owner-decision.ts` |
| `brief-approved` | the factory's App | restarts `owner-gate.yml` on a pull request his brief approved | `dispatch.yml` through `scripts/ci/owner-decision.ts` |
| `major` | Renovate | marks a major update: the classifier judges it, the owner merges it himself, and a red one gets no repair session | `owner-gate.yml`, `renovate-red.yml`, `owner-brief.ts` |
| `replacement` | Renovate | marks an update that swaps a dependency: past the floor it goes to the classifier, not straight to `tier:low` | `owner-gate.yml` |
| `flaky` | the factory | an issue per test that failed and then passed on retry | `ci.yml` through `scripts/ci/flaky-report.ts` |

## Where each workflow sits

| Workflow | Lane | Phase |
|---|---|---|
| `dispatch.yml` | GitHub checks | 2 Dispatch, and the owner's ok on his brief |
| `ci.yml` | GitHub checks | 4 Pull request: `test`; 7 Merge: the trunk's own run |
| `conflict.yml` | GitHub checks | 5 Rounds |
| `review.yml` | Review | 5 Rounds |
| `review-relaunch.yml` | Review | 5 Rounds |
| `owner-gate.yml` | GitHub checks | 6 Gate |
| `owner-mention.yml` | GitHub checks | 6 Gate |
| `owner-brief.yml` | GitHub checks | 6 Gate |
| `auto-merge.yml` | Trunk | 7 Merge |
| `merge-net.yml` | Trunk | 7 Merge |
| `unclaim.yml` | Trunk | 7 Merge |
| `trunk-red.yml` | Trunk | after 7, when `dev` turns red |
| `daily-release.yml` | Trunk | 8 Release |
| `renovate-red.yml` | Trunk | after 4, when a Renovate update turns red |
