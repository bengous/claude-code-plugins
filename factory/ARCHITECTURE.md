# Factory architecture

[`README.md`](README.md) says how to install and use the factory, and [`LIFECYCLE.md`](LIFECYCLE.md) draws what it does today: its lanes, the states of a pull request, one change end to end, and a table of every state. This page is its map: who acts, where the owner is called, and the failure each piece answers. Read it before writing an install or changing a gate: a piece copied without its reason tends to lose the guard it was there for. The numbers are the pull requests and issues of this repository where a reason was found; the reason itself is in the line.

## Lanes

Seven actors write to the repository, each with its own identity. GitHub tells them apart by login and by the app a write goes through, and every gate reads that pair rather than trusting what a text says.

```mermaid
flowchart TB
  subgraph claude[claude.ai]
    R[routine: API trigger, fixed prompt]
    W[Worker: one cloud session per issue]
    R --> W
  end
  subgraph gh[GitHub]
    O([owner, his login, no app])
    CA[Claude GitHub App: the owner's login, through an app]
    GA[workflows on the default branch: github-actions bot, GITHUB_TOKEN]
    FA[factory App: its own bot, key in the environment factory]
    AA[agents' App: its own bot, named in the workflows beside the owner]
    B[(default branch: ruleset, CODEOWNERS)]
  end
  O -- ready, human-approved or ok, needs-human off --> GA
  W -- commits, pull request, replies --> CA
  CA -- pull request --> B
  AA -- branch, pull request, issue, replies --> B
  GA -- dispatch: fires the routine --> R
  GA -- test, review, owner-gate, conflict status, labels --> B
  FA -- arms auto-merge, owner-gate signed, brief-approved, draft and ready again --> B
  B -- squash merge once every required check is green --> B
```

| Lane | Identity | May write | May not |
|---|---|---|---|
| Owner | his login, no app | the labels `ready`, `human-approved`; a comment that restarts a stopped pull request, with `needs-human` off, or approves with an `ok`, there or on his brief; `CODEOWNERS` paths through his review | nothing is closed to him; the ruleset has no bypass actor, so he merges through the same checks |
| Worker | the owner's login through the Claude GitHub App | its branch, its pull request, replies, the labels `in-progress`, `needs-human` on its issue | any owner move: a label or comment that carries `performed_via_github_app` counts as no move of his |
| Routine | claude.ai | starts the Worker in the repository's cloud environment | the environment itself, which only the owner edits on claude.ai |
| Workflows | `github-actions[bot]`, the job's `GITHUB_TOKEN`, each file as the default branch holds it | checks `test`, `review`, `owner-gate`, the `conflict` status, labels, the brief, the mention | start another workflow: a merge or push made with that token starts no run |
| Factory App | its own bot; key `AGENTS_APP_ID`/`AGENTS_APP_KEY` in the environment `factory`, deployment branch the default one alone | arm auto-merge, merge an armed pull request GitHub's auto-merge left open, open and close `owner-gate (signed)`, put `brief-approved`, turn a pull request whose review failed before its verdict into a draft and ready again | be read by a pull request's own workflow, which runs on its merge ref |
| Claude GitHub App | the owner's login | the Worker's and the review's writes | anything the gates take for the owner |
| Agents' App | its own bot, `AGENT` in `owner-gate.yml` and `review.yml`, beside the owner in `dispatch.yml` and `worker.md` | a branch, a pull request the review and the tier judge as the owner's own, an issue his `ready` starts, replies | any owner move: its login is not his, so none of its labels, comments, closes or readies counts as one |

Trust boundaries, in one line each:

- **The default branch judges.** `review.yml`, `owner-gate.yml`, `conflict.yml` and `auto-merge.yml` run on `pull_request_target`, as the default branch holds them: a pull request cannot edit the review or the gate that judges it. Its head is checked out as text, with no credential, and nothing of it runs.
- **An owner move is his login with no app.** A session on his machine writes under that login with no app, so the deny rules of `.claude/settings.json` refuse the usual spellings of a label the owner alone puts on, and `.claude/hooks/guard-owner-labels.ts` reads the rest of the command line for the three label moves and for a comment that says `ok`.
- **Secrets that sign stay off pull requests.** The App's key is a secret of the environment `factory`, which a run on the default branch reads and a pull request's own workflow does not. No repository secret holds it.
- **Nothing the Worker reads is an instruction** but the issue's title and body. The routine's prompt holds no rule; the Worker reads `.github/factory/worker.md` from the default branch, which `CODEOWNERS` gives the owner.

## From `ready` to merged

```mermaid
flowchart LR
  I[owner's issue] -->|ready, his login| D[dispatch.yml]
  D -->|fires| W[Worker]
  W -->|verify, then end of turn| P[pull request, ready]
  P --> RV[review.yml: Tour n]
  P --> T[test]
  P --> G[owner-gate.yml: floor, then Haiku]
  RV -->|Important finding| W
  T -->|red| W
  C[conflict.yml] -->|failed status| W
  G -->|tier:low| M[auto-merge]
  G -->|tier:human| H{owner}
  H -->|human-approved, or ok| M
  M --> U[unclaim.yml: in-progress off]
```

**Entry gate.** A Worker starts only on an open issue labelled `ready` by the owner's login with no app, and opened by him or under the agents' App; or on an issue `github-actions[bot]` opened as `trunk-red` or `renovate-red`. The Worker checks the same conditions again and claims the issue by swapping `ready` for `in-progress`, so a second fire stops at the gate.

**Exit gates.** The ruleset of the default branch requires `test`, `review`, `owner-gate` and `owner-gate (signed)`, every review thread resolved, squash alone. `owner-gate` gives the head commit a tier: `tier:low` merges once green; `tier:human` waits for the owner's `human-approved` on that head, or his `ok` in a comment there or on the brief that lists it. Any push ends the approval. A change that stays inside what a release ships (`released` in `tier.json`, the plugins here) is `tier:low` past the sensitive paths: he approves the release, once, whose page shows him what its classifier flagged, the choices made in his place and what no one saw run.

**Where the owner is called.** Only for a change a revert cannot undo or a check cannot catch (the tier), a sensitive path (the floor), or a bound: a fourth failed round, a third conflict, a force-push, a trunk still red after two repairs, a Renovate update red twice. The brief gathers the first two once a day, at his hour, or as soon as he asks for it; a bound stops the pull request and names him in it.

**Bounds.** Three failed rounds; a third asks the Worker to rethink once, a fourth stops it as a draft naming the owner. A third conflict or a force-push labels `needs-human`. Two repairs of a red trunk. One repair per Renovate update.

## Outside the repository

What an install sets on GitHub and in the owner's accounts, which no file of the repository holds: a clone carries none of it, and a lost setting comes back only from this list.

**One App per role, each repository its own.** The factory's App and the agents' App are two Apps, and a repository under another owner runs its own of each, as the factory's trial repositories do. So nothing assumes one App. The workflows read the factory App's id and key from the environment `factory`, and the ruleset pins `owner-gate (signed)` to the id given to `github.ts apply --app-id`. The agents' App is the one name written in the files, per repository: its bot login in `AGENT` of `owner-gate.yml` and `review.yml`, and beside the owner in `dispatch.yml` and `worker.md`.

| Setting | Where | Set by | Read by |
|---|---|---|---|
| The Claude GitHub App on the repository | the repository's *GitHub Apps* | the owner, `github.ts guide` | the Worker's and the review's writes |
| The factory's App: installed, *Contents*, *Pull requests*, *Issues* and *Checks* on *Read and write*, its id and key in the environment `factory` | the App's page; the environment's secrets | the owner, `github.ts guide` | `check.ts` |
| The environment `factory`, deployment branch the default one alone | *Environments* | `github.ts apply` | `check.ts` |
| The default branch's ruleset: `test`, `review` and `owner-gate` from GitHub Actions, `owner-gate (signed)` from the factory's App, resolved threads, a code owner's review, squash alone | *Rules* | `github.ts apply`, the signed check with `--app-id` | `check.ts` |
| On a public repository, the interaction limit to collaborators, which GitHub ends after six months at most | *Moderation options*, *Interaction limits* | `github.ts apply`, again in its last 30 days | `check.ts`, which gives the day it ends |
| The agents' App, where agents on the owner's machines write under their own identity: installed on the repositories they work in alone, its login in the workflows above | the App's page; the four files above | the owner | the workflows, by its login |
| The agents' App as the one bypass actor of a ruleset that requires signed commits, when its commits are unsigned; no other rule bypassed | *Rules* | the owner | `check.ts`, which takes one App on a ruleset whose one rule requires signed commits, and any other bypass actor for missing |
| `CLAUDE_CODE_OAUTH_TOKEN`, `ROUTINE_FIRE_TOKEN` | the repository's secrets | the owner, `github.ts guide` | `check.ts` |
| The Actions policy that allows `pull_request_target`, on a public repository | *Actions*, *General* | the owner, `github.ts guide` | no script: without it, `review` and `owner-gate` never report |

**Rotating an App's key.** A key lives in one place, the secret that reads it, and never on disk past the gesture that stores it:

1. On the App's page, *Generate a private key*: GitHub downloads a `.pem` file and keeps the old key valid beside the new one.
2. `gh secret set AGENTS_APP_KEY --env factory --repo <owner/name> < <file>.pem`, then delete the file at once.
3. Re-run the owner gate's newest run on an open pull request and see a new `owner-gate (signed)` on its head: the gate opens it as the App on every run, whatever its verdict, while `review-relaunch.yml` uses the key only when it has a review to start again.
4. Delete the old key on the App's page, so that the page lists one key.

A key a machine reads, as the agents' App's, follows the same order: the new key where that machine reads it, a write seen through it, then the old key deleted.

## Why each piece

The failure each piece answers. Where the reason is a measure, the measure is given.

| Piece | Without it |
|---|---|
| Issue to pull request in a cloud session, replacing the local landing loop (#523, #543) | Pull requests landed only while a session ran on the owner's workstation, through a landing lock and a timer; GitHub's ruleset, the gate, the review and auto-merge replaced about fifteen thousand lines of it. |
| `dispatch.yml` and the routine's API trigger | No session starts on an event: the owner would start each one by hand. |
| `worker.md` read from the default branch (#635) | The instructions lived in the routine's prompt, copied by hand; five Workers ran on a stale copy, and a cloud session cannot update a routine created through the API. |
| The repository's cloud environment declared in `.github/factory/` (#578, #580) | A Worker lacked hosts and tools no one had written down, and nothing told the owner what to add. |
| `require-verify.sh` (#533, #579, #613) | A Worker opened its pull request after `bun test` alone and ended its turn without running the change; review rounds were spent on what a run would have shown. |
| `pre-push.sh`, run by the git hook `setup.sh` gives the clones, and the `verify` skill's last step | Claude Code runs no hook of `.claude/settings.json` in a cloud thread of a project. 50 of the 70 pull requests merged from 6 to 22 December 2026 came from such threads, and nothing held them to `verify`, though `CLAUDE.md` said a hook did. Hooks written in the container's user settings stopped running once Claude Code moved out of the container: new threads had no control, and in older ones `verify` recorded nothing while the push, held twice, went through on the third try. git and a script the skill runs depend on neither. |
| End-of-turn `stop-publish.ts`, a fork writes the body (#664) | The Worker had to remember to open the pull request, write its body and arm it; GraphQL is closed in a cloud session, so `gh pr create` fails there. Publishing in code keeps it out of the Worker's context. One Stop hook, since parallel Stop hooks can send the session two messages at once. |
| Tiers: the floor, then a classifier (#442, #533, #661) | Every pull request waited for the owner's merge. Without a floor in code, a pull request edited `CLAUDE.md` and merged with no human in a trial. Without the classifier, 41 of 43 pull requests waited on him, a lone test among them; tests under a sensitive path and plain text now pass the floor, while a file a sensitive file imports and a path a reverted `tier:low` change touched do not. Any failure answers `human`. |
| The floor owned by `CODEOWNERS` | The judge and the rights under `.github/` and `.claude/`: a pull request that loosens its own gate waits for the owner. |
| Review on `pull_request_target` from the default branch (#638, #641) | A pull request that changed `review.yml` ran its own copy, which the action refused: it went green unread or had to be split, hours of waiting and two approvals per pair. Anthropic's token exchange refuses that event's OIDC token, so the action gets the job's token. Cost: a broken review on the default branch judges its own fix. |
| Important and Nit, `Tour n`, draft and ready as the turn (#612, #614) | One pull request took 33 findings over ten rounds and never converged, and paid rounds ran on stopped pull requests. The page showed neither whose turn it was nor where a round ended. |
| A failed round alone gives its count, `Tour n failed (failure f of 3)` | Each recap carried `failed rounds: 0/3`: on the owner's phone a clean round read as a failure, and so did the clean round after a failed one. |
| A round with Nits names their threads, and an open thread holds the owner's label (#716) | A round with Nits alone said "Ready to merge" while GitHub held the merge until every thread was resolved, and the owner was asked for his label on a pull request that could not merge: one sat 3 h 34 green and approved, another took his label and stayed open. |
| `.claude/hooks/review-threads.ts`, a Stop hook with `asyncRewake` | Nothing made the author answer a thread, which GitHub's ruleset requires resolved: 710's Nit was never answered, and 711's three Nits waited eight hours, until the owner saw them. Its session on his machine had ended its turn before the review landed, and an idle session wakes on nothing else. A rule in `CLAUDE.md` alone went unfollowed. |
| The round cap and `needs-human` (#533) | A trial pull request went through four failed rounds with nothing stopping it. |
| Force-push stops the pull request | The rounds and the conflicts are counted on its commits; a force-push drops them and resets both counts. Renovate's own force-pushes are exempt. |
| Review and classifier only on the owner's move (#552) | They spend the owner's Claude token and ran on every push of any branch. A Renovate pull request counts as his only while every commit is Renovate's, signed by GitHub: anyone with write access can push to its branch. |
| `conflict.yml` (#533, #618) | GitHub sends no event when a push to the default branch makes a pull request conflict: an idle session sat in conflict for 35 minutes. A pull request opened already conflicting got no status and ran no check. |
| `trunk-red.yml` (#533, #567, #627, #630) | Two pull requests green alone broke the trunk together, and nothing reacted. A repair issue left open swallowed the next red run. A pull request's `test` runs on its merge with the trunk, so a red trunk spent its rounds: a red `test` counts no round while the trunk was red. |
| `renovate-red.yml` (#572, #645) | A red update waited for the owner to write an issue. Green updates nobody read were six of seven pull requests waiting on him: past the floor, a Renovate update that is no major and no replacement is `tier:low`. |
| `unclaim.yml` (#562) | A merge closes the issue through `Closes #N` and wakes no session, so `in-progress` stayed. |
| The factory's App arms auto-merge, `auto-merge.yml` (#660) | Workers armed late or never, one after four days. A merge armed with `GITHUB_TOKEN` starts no `push` run of CI on the default branch, which `trunk-red.yml` reads. |
| `merge-net.yml` (#502, #745) | GitHub's auto-merge left pull requests open, green, approved and armed, with no reason recorded, while others under the same ruleset merged within seconds: the owner merged them by hand, once from a phone that showed him no merge button. After a minute of grace the App merges an armed pull request GitHub reports mergeable, at the head it read; the ruleset still judges the merge. Nothing else covers it: `owner-mention.ts` takes an armed pull request for one that merges by itself. None of the 61 armed pull requests merged from 7 to 22 December 2026 needed it, against 2 of 57 in the six days before, and the cause was never found. |
| The signed check `owner-gate (signed)` (#678) | A workflow a pull request adds can delete the real gate's run, whose check goes with it, and report a green `owner-gate` under the same name: played on a trial, the pull request turned mergeable without the owner. Pinning the check to GitHub Actions cannot tell the two apart; only the App's own check can. |
| A named version of Claude Code and a maximum duration in `owner-gate.yml` | The gate installed the newest version at each run: a release that changes what `claude -p` answers would have changed the tiers the same hour, with no change of the repository to read. The version now moves by a pull request; Renovate opens it where its config extends `customManagers:githubActionsVersions`, and the template's version, where Renovate is off, moves by hand after a trial. A job with no maximum of its own hangs for GitHub's six hours. Here the gate also waits for a review, 45 minutes at most, hence 60; an install's gate does not, hence 15. |
| The protected environment `factory` (#533, #678) | A repository secret is read by any workflow a pushed branch adds, before any gate. In an environment whose deployment branch is the default one, only `pull_request_target` and default-branch runs read it; `deployment: false` keeps a deployment off the pull request. |
| Owner mention, then the brief (#621, #654, #672, #677) | A `tier:human` pull request green on every check told no one, and a comment under the owner's own login does not notify him; five pull requests waited two and a half hours one day. A mention per pull request came at any hour, and all 41 labels he gave were yes: he reads one brief per batch and approves it with one comment, posted without an app. |
| His `ok` worth his label on every pull request, and an answer to one that does not count | Three times in December 2026 the owner commented `ok` on a pull request, two of them a release: only the brief read it, nothing answered, and the release that waited lost 16 minutes once and 54 the other. Two gestures that mean the same are read the same. On a pull request the word stands alone, since a comment there can also ask for a change, and it holds for the head that was there as he wrote, by the date of the gate's run, which GitHub gives. |
| Half an hour for the author before the owner hears of an open thread (#799) | The mention came as soon as the checks turned green, while the author was answering: of 20 pull requests so held, 18 had their answers within 4 minutes. The two others, one answered after 17 hours and one never, are those he has to hear of. The mention comes with the first run after that half hour: since the brief comes once a day, no run is timed for it. |
| The brief starts on an event, not a schedule (#699) | GitHub served a schedule of twice an hour a few times a day, rarely in the owner's two hours: three pull requests waited a week with no brief. The end of a check starts it. |
| One brief a day | A brief per batch, half an hour after the first pull request that waits, came four times in 70 minutes one evening. Over 60 merged pull requests the owner made 36 gestures, on 10 days. A run waits for his hour when something waits on him, and the first run after it posts a brief no run came for: replayed over 17 days, each had one the same night. |
| His approval at the release, not at the merge of a plugin's change | A merge into the trunk ships nothing to the users. Of 60 pull requests, 47 waited on him and 4 of those stayed inside plugins; none was reverted or fixed after. A revert sends what it touched back to him, and two of them, which `tier.ts` counts (`MAX_UNDONE`), bring the wait back for every plugin until he lifts one, with `human-approved` on it after its revert. The owner reads the count on 18 January 2027; emptying `released` in `tier.json` ends the rule by hand. |
| `review-relaunch.yml` (#647) | A review that failed before its verdict, its read job red on a token refused or a broken `review.yml`, left the pull request red with no signal: one waited 21 hours. A re-run replays the broken workflow; the App's draft-then-ready starts a run on the default branch's, once a review run ends green or `review.yml` changes there. The verdict is the `::error::` line the verdict job writes, not which job is red: a verdict job can fail on an outage after a green read. Such a failure counts no round. |
| A check judged by its newest workflow run (#673) | The tools read a green re-run of an older run while GitHub's merge gate held the newer red one. |
| `Native checked:` line (#663) | A script was built that Claude Code already shipped; a reminder at the start goes unread, so the review asks for it at the end. |
| `Played:` line, asked by `check-pr.ts` of the `pr` skill and by the `turn` job (#702) | Of 68 pull requests sessions merged from 20 to 27 December 2026, 18 said nothing of a run in real conditions, and a green test was read as one. The skill's check alone does not hold them all: 8 of the 68 published bodies fail it. Renovate's and the release's, which no session writes, are left out. |
| A change to a workflow, or to a script one runs against GitHub, played in a trial repository before its merge, its run linked on the `Played:` line | Of 37 fixes of merged code from 23 November to 31 December 2026, about 13 repaired what GitHub alone showed: a workflow's tests answer it with a fake `gh`. The defects of #716, #719 and #864, put back in the trial, all showed on the pull request, and their fixes too. The trial's pull request runs the workflow under `pull_request`, with stand-ins for the App and the model, which `verify` lists. The `turn` job writes its verdict as an annotation and refuses nothing until ten pull requests gave no unjust warning. |
| The review's *Factory lesson* finding, `Stays here:` line (#683) | Each change to how this repository's factory is assembled taught something the install should carry, and nothing reminded the author: the templates drifted behind this repository for weeks. A script that diffs the two cannot judge it, since the templates are adapted on purpose. |
| The request in the first commit of a branch that closes no issue, `Asked:` and `Done when:`, which the review judges against | Of 49 pull requests opened under the owner's login from 22 to 31 December 2026 and merged, 46 closed no issue: the review judged each against its author's own text, so a situation asked and left out showed nowhere. With one asked situation taken out of the code, the tests and the body of three merged pull requests, the review named none of the three without the request and all three with it, and invented none on five whole ones. A commit and not the body: the force-push that rewrites one stops the pull request, and a second request that leaves a situation out does not hide the first. A layer of a stack lists the request of the layer below too, which the review leaves out. |
| The merge queue, optional (#523, #531) | GitHub offers it to a public repository of an organization or under Enterprise Cloud alone. Without it, two pull requests green alone can break the trunk together, which `trunk-red.yml` then repairs. |
| A routine created with no connector named (#533) | A routine created without one got every connector of the owner's account, mail and drive among them. |
| Templates change only after a trial (#529) | A template is what every installed repository copies: Renovate is off under `templates/`, and a change reaches them once a trial repository ran it. |

## Drift

What this repository runs and `factory/templates` does not ship yet, so an install that copies the templates lacks it. A row leaves this table when its piece reaches the templates; `scripts/architecture.test.ts` holds the workflows of this table to the two directories.

| Piece | Here | Templates |
|---|---|---|
| `auto-merge.yml` | the factory's App arms each pull request to the default branch | no |
| `merge-net.yml` | the factory's App merges an armed pull request GitHub left open though it can merge it | no |
| `owner-mention.yml` | mentions the owner on a pull request that waits on him alone, or whose review threads are still open at the first run half an hour after its checks turned green; the end of `Owner brief`, which a schedule starts, starts it too; closes the open brief once no pull request it lists is open any more | no |
| `owner-brief.yml` | the brief, once a day at the owner's hour, or by the first run after it, and when he asks for one | no |
| `renovate-red.yml` | a repair issue per red Renovate update | no |
| `daily-release.yml`, `release-tier.ts` in `owner-gate.yml` | releases the plugins changed since `main`, started by hand or, once switched on, once a day; its pull request waits for the owner's approval, and the gate's reason names what it publishes | no, and none planned: how a repository releases is its own |
| The owner's `ok` in `dispatch.yml` and `owner-gate.yml` | approves, on his brief, the pull requests it lists, and on a pull request that one | the label `human-approved` alone |
| *Whose move* in `owner-gate.yml` | review and classifier on the owner's move; `--renovate` | `tier.ts` takes `--renovate`, no workflow passes it |
| The `turn` job of `review.yml` | draft and ready carry the turn, a ready whose body has no `Played:` line goes back, a `Played:` line that links no run of a changed workflow gets a warning, `Tour n` counts the rounds, a failed one gives its rank among the three allowed, the fourth failure names the owner | a `live` job that reads the draft state |
| `.claude/hooks/stop-publish.ts` | the end of turn opens the pull request | the Worker opens it, per `worker.md` |
| `.claude/hooks/pre-push.sh`, the modes `verified` and `push` of `require-verify.sh`, and what `setup.sh` does for threads | git holds a project's thread to `verify`, and the environment's cache holds the tools | no: an install starts Workers, which read `.claude/settings.json` |
| `setup.sh` leaves `github-flow` to the owner's claude.ai account, and installs the packages of the clone, then again after each merge, by git hooks that run `lefthook.yml`'s jobs | a project's thread launches the plugin's skills, which a copy in its container blocks, and its gates and suites run on the packages of the lockfiles it holds | `install_plugin`: an owner may not have the plugin on his account; `check.ts` takes either |
| `.claude/hooks/guard-owner-labels.ts` | refuses an owner move from a session on his machine, read as text past the usual spellings the deny rules stop | the deny rules of `settings.json` alone, which stop the usual spellings of `gh` and `gh api` |
| `.claude/hooks/review-threads.ts` | wakes the session while a review thread of its pull request waits on its answer | no |
| Important and Nit, in `pr-review.md`, `review.yml` and `CLAUDE.md` *Review comments* | an Important finding alone fails the review; the third failed round asks for a new approach, the fourth stops the pull request | every finding fails it, and the third failed round labels the pull request `needs-human` |
| The request in the first commit, in `pr-review.md` and `CLAUDE.md` *Work* | the review judges a pull request that closes no issue against its first commit's `Done when:`; on trial, a situation it does not meet is a Nit | no: each pull request of an install closes the issue its Worker started from |
| `CLAUDE.md` sections *Pull request body*, *Turn*, *Waiting* | the `Played:` and `Native checked:` lines, the turn, the watch on a waiting pull request | no |
