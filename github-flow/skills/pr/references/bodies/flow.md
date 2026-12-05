Closes #212.

**Why** A pull request marked ready with a review thread unanswered ran a review round that counted against it.

**Danger** two-way door · reach: a ready pull request that should be reviewed stays a draft, and nobody is told.

**Start at** `ready.integration.test.ts`, the cases under `unanswered thread`.

Blue: new. Red: what the change takes out of the flow.

**Before**: every ready starts a round.

```mermaid
stateDiagram-v2
  direction TB
  draft --> ready: agent marks ready
  ready --> round: factory starts a review
  round --> draft: an Important finding
  round --> merged: no finding
  classDef hot fill:#fde8e6,stroke:#a3342b,color:#4a1510
  class round hot
```

**After**: a ready with a thread unanswered goes back to the agent, and counts no round.

```mermaid
stateDiagram-v2
  direction TB
  draft --> ready: agent marks ready
  ready --> handback: a thread unanswered
  handback --> draft: factory, no round counted
  ready --> round: every thread answered
  round --> draft: an Important finding
  round --> merged: no finding
  classDef new fill:#e2eef4,stroke:#1d5b78,color:#0f3346
  class handback new
```

**Proof**

| Situation | Before | After |
|---|---|---|
| ready, one thread unanswered | round 1 of 3 runs | draft again, rounds still 0 |
| ready, every thread answered | round 1 of 3 runs | round 1 of 3 runs |

**Decided**

- A reply in the thread answers it as a resolve does: the reader of a declined finding needs the reason, not a closed thread.

<sub>Written by Claude</sub>
