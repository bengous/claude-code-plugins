# Factory

A native software factory for a GitHub repository: cloud Claude sessions take the owner's issues and ship pull requests that land with no human in the loop. It calls the owner only for a change a revert cannot undo, a sensitive path, or a bound it reached: three failed rounds, a third conflict, a force-push, or a trunk still red after two repairs.

[ARCHITECTURE.md](ARCHITECTURE.md) maps how the factory is assembled, why each piece is there, and what this repository runs that the templates do not ship yet.

## The loop

```mermaid
sequenceDiagram
  actor O as Owner
  participant G as GitHub
  participant W as Worker (one cloud session per issue)
  O->>G: labels his issue ready
  G->>W: dispatch.yml fires the routine
  W->>W: implements, then runs the repository's verify skill
  W->>G: pull request with its proof, auto-merge on
  loop at most three failed rounds
    G-->>W: a review finding, a red test or a conflict status
    W->>G: fix
  end
  G->>G: owner-gate gives the change a tier
  alt low
    G->>G: auto-merge lands it once every check is green
  else human, or a sensitive path
    O->>G: human-approved, or ok, for this commit only
    G->>G: auto-merge lands it
  end
```

1. The owner labels his own issue `ready`; `dispatch.yml` fires a claude.ai routine through its API trigger.
2. The routine's cloud session, the Worker, reads its instructions, `.github/factory/worker.md` as it is on the default branch, then replaces `ready` with `in-progress`, implements the issue per `CLAUDE.md`, runs the repository's `verify` skill, and opens a pull request with auto-merge on. A hook keeps it from ending its turn on a working tree it has not verified.
3. `review.yml` reviews each push and fails while it has a finding. A red `test` counts as a failed round only when the default branch was green as it ended: `review.yml` reads that from the default branch's own CI runs, the newest push whose run had ended by then, since a pull request's `test` runs on its merge with that branch; no comment, label or check of the Worker's changes it. At the third commit on which `review` or `test` failed, or at a force-push, which drops the commits the count reads, it labels the pull request and its issue `needs-human`, and the Worker stops until the owner comments what to do and removes the label. This repository's own review fails on an Important finding alone and stops the pull request at the fourth failed round, as [Drift](ARCHITECTURE.md#drift) says.
4. `owner-gate.yml` gives the head commit a tier. A floor decides first: a path of `CODEOWNERS` or of `humanPaths` in `tier.json`, a test file of its `tests` aside; a file such a path imports, which `tier.ts` follows through the default branch's tree; a path a reverted `tier:low` pull request touched, until the owner puts `human-approved` on that pull request itself, after the revert merged; the line cap of `tier.json`. `CLAUDE.md` and a skill's text pass it: the classifier holds a line that loosens a guard. A change that stays inside directories `released` of `tier.json` names, which reach the users with a release the owner approves, is held by neither the line cap nor the classifier, whose verdict stays recorded for that release to show, until two such changes were reverted and not lifted so; this repository lists its plugins there, the templates nothing. Past the floor, Claude Haiku reads the diff alone and answers whether a revert undoes the change and a check catches a mistake in it. `tier:low` lands once `test`, `review` and `owner-gate` are green; `tier:human` waits for the owner's `human-approved` label, which any push removes, or here for [his `ok`](#the-owners-ok). A pull request against another base than the default branch stays red on `owner-gate` and `review`; after its base is changed, a push runs them again.
5. Auto-merge squashes the pull request.

Two cases have no event of their own on a pull request, and each has a workflow:

| Case | Workflow | What it does |
|------|----------|--------------|
| A pull request conflicts with the default branch | `conflict.yml`, on each push to it, and when a pull request against it opens or is pushed | Sets a failed `conflict` status on the head commit, which auto-fix delivers to the session; on a pull request's own event, a head that merges cleanly gets a green one. A third conflict, or a conflict after a force-push, labels the pull request `needs-human` |
| The default branch's CI turns red | `trunk-red.yml`, when the CI workflow completes | Opens a `trunk-red` issue and fires the routine on it. After two repairs that leave it red, the issue is `needs-human` and no Worker starts. A green run closes, as not planned, an open one no Worker claimed |

A session stopped by something outside its issue, a test that fails on the red default branch included, comments on the issue and labels it `needs-human`; the owner labels it `ready` again once the way is clear, and `dispatch.yml` takes `needs-human` off. The restarted Worker merges the branch into its open pull request, if it has one, whose checks run again.

A Renovate update that turns `test` red gets a `renovate-red` issue from `renovate-red.yml`, which fires the routine on it: one attempt per update, the next failure is `needs-human`. This repository runs it; it reaches `templates/` once a trial repository has run it. The templates' `tier.ts` takes `--renovate`, which gives a Renovate update past the floor `tier:low`; only this repository's `owner-gate.yml` passes it, from its *Whose move* step, which the templates do not have yet.

A `tier:human` pull request whose `test` and `review` are green waits on the owner's `human-approved` alone, and no check that turns green tells him. `owner-mention.yml`, each time the `CI`, `Code Review`, `Owner gate` or `Owner brief` workflow ends, reads every ready pull request against `dev` at its head: one labelled `tier:human`, without `human-approved` or `needs-human`, whose latest `test` and `review` are green and whose `owner-gate` has ended on that head gets one comment from `github-actions[bot]` that mentions the owner, once per head commit, whoever opened it. A ready pull request whose `test` and `review` are green but whose review threads are not all resolved at the first run half an hour later or more gets, in place of it, one comment that says the merge waits on its author's answers, since GitHub merges only once every thread is resolved, and that the owner's label need not wait: an armed pull request merges as its last thread is resolved and an unarmed one then waits on his merge. On someone else's pull request that touches a path of `CODEOWNERS`, such as a Renovate update under `.github/`, GitHub also requires the owner's own review, an Approve, whatever the labels say: the comment asks for it beside the label, and once the label is on, a green pull request that waits on that review alone gets one comment that asks for it. A comment under his own login, as the Worker and his sessions write, would not notify him. `scripts/ci/owner-mention.ts`, from `dev`, reads GitHub's JSON and decides. This repository runs it, like `renovate-red.yml`.

The owner's brief takes that mention's place: `owner-brief.yml` opens one issue labelled `brief` from `github-actions[bot]` that mentions the owner once and closes the previous brief. `owner-mention.yml` closes it earlier, once no pull request it lists is open any more: the merge of the last one has CI run on `dev`, whose end starts that workflow. A brief that lists only what merged stays open until the next. One comes a day, at the hour of the repository variable `OWNER_BRIEF_HOURS` (default `19`; several, `9,19`, give one each) in the time zone of `OWNER_BRIEF_TZ` (default `Europe/Paris`). No run is counted on at that hour, since GitHub serves a schedule a few times a day, hours apart (#699): the workflow starts each time the `CI`, `Code Review` or `Owner gate` workflow ends, and on a schedule. Once the hour passed with no brief since, the first run posts it, that evening or the next morning. Before it, a run that finds a pull request waiting on his `human-approved` waits for the hour, five and a half hours at most since GitHub ends a job after six, and posts then; a run earlier than that, or with nothing that waits, ends at once. It lists each ready pull request against `dev` that waits on his `human-approved` alone, as above, and whose review threads are all resolved, with its head commit, the reason the owner gate gave in its `Tier human` notice, and the diagrams of its body: the `**Before**` and `**After**` ones the `pr` skill writes, or else its first; each pull request merged into `dev` since the previous brief without his approval, by label or on a brief, a Renovate `major` he merged himself aside, with each `Owner's call:` line of its body. His open issues that wait on `ready` are a count, which no comment starts. Each item ends with `<!-- brief:pull|merged <number> <sha> -->`, which `itemsOf` of `scripts/ci/owner-mention.ts` reads back. A brief with nothing to list is not posted. While the brief is on, `owner-mention.yml` passes `--brief on` and mentions the owner only on a pull request that waits on his merge or his review, unless the newest brief does not list one 26 hours after it turned green, a day and the time a run takes to come, with no review thread that held it on that head: then the label's mention comes back, once per head, and says so, so a pull request that waits on him never goes silent while the brief does not run. A `needs-human` label reaches him as before. `owner-brief.yml` can also be started by hand (`workflow_dispatch`), which decides as a scheduled run; with its input `now`, it posts at once, and nothing when no pull request waits or when the newest brief already lists each one. An agent starts it so when the owner asks for a brief before his hour (`gh api -X POST repos/<owner>/<repo>/actions/workflows/owner-brief.yml/dispatches -f ref=dev -f 'inputs[now]=true'`): one `ok` approves all it lists. The repository variable `OWNER_BRIEF` set to `off` turns the brief off and brings the per-PR mention back. This repository runs it first, like `owner-mention.yml`.

The merge closes the issue through its pull request's `Closes #N`, which wakes no session: `unclaim.yml`, on the issue's close, removes `in-progress`.

GitHub offers the merge queue in a public repository of an organization, and in a private one under GitHub Enterprise Cloud. The factory runs without one: the factory's App cannot sign the owner gate of a merge group, whose branch the environment that holds its key refuses, and `check.ts` reports a merge queue as missing its removal.

The factory's pull requests target the repository's default branch. A repository whose working trunk is not its default branch is not supported.

### The owner's `ok`

An `ok` the owner writes and his `human-approved` label are worth the same, wherever a pull request waits on his approval. `dispatch.yml` runs `scripts/ci/owner-decision.ts` from the default branch on each of these, and acts only on what he posted without an app: the same words posted through the Claude GitHub App, as an agent writes with his account, approve nothing.

- **On a pull request**, a release's included: a comment that says `ok`, `oui` or `yes` and nothing more, its checks ended or not. It approves the head that was there when he wrote, which the run of `owner-gate.yml` on that head dates: a commit GitHub received later is not approved.
- **On his brief**: a comment whose first word is one of these, and each `#<number>` it names leaves that one waiting; or the label `human-approved` put on the brief. The brief's body can be edited, so a pull request counts only when GitHub, read at that time, shows it as the brief would have listed it: at the head listed, waiting on his approval alone, both now and by the checks that had ended when the brief was posted. One missing from the brief is never touched. The brief's body then ends with what he decided, and with what he takes back.

What he approves gets an `approved on the brief` check run on its head, from GitHub Actions, naming the comment or the label, and the factory's App puts the label `brief-approved` on it, whose `labeled` event starts a new run of `owner-gate.yml` as the default branch holds it: a re-run of an earlier run would replay the workflow of the commit it started from. The gate reads the comment or the label once more and passes, and auto-merge lands it once green; `scripts/release.ts` merges a release. One whose gate stays red is listed again in the next brief. The approval holds for that commit alone: a push leaves it on a commit that is no longer the head, and reopening the pull request ends it, as it takes his label off.

An `ok` counts as he posted it, until he takes it back: editing or deleting the comment, or taking the label off the brief, ends what it approved and starts the gate again. A new `ok`, on the same brief too, approves it again. One that does not count gets a reply from `github-actions[bot]` that says why: posted through an app, edited, older than the last commit, more than the word alone on a pull request, a pull request closed, labelled `needs-human`, against another base or `tier:low`, one of the brief that moved or no longer waits.

## Cloud environment

A cloud session starts from a fresh clone and gets nothing of the owner's machine: no user `CLAUDE.md`, skill, plugin or MCP server. What the Worker needs is committed in the repository.

| What a session gets | Declared in | Reaches a session |
|---|---|---|
| Hosts it may reach, variables | `.github/factory/environment.json` | once the owner applied it to the environment on claude.ai |
| System packages, mise | `.github/factory/setup.sh` | through the clone: the environment's setup script, `.github/factory/bootstrap.sh`, loaded once, runs it; `.claude/hooks/cloud-tools.sh` runs it at a session start while the environment's cache holds another revision |
| Tools and their versions | `.github/factory/mise.toml` and its `mise.lock`, where the repository has them | at each session start, by `.claude/hooks/cloud-tools.sh` |
| Instructions, skills, hooks, MCP servers | `CLAUDE.md`, `.claude/`, `.mcp.json` | with the clone |

Each repository has its own environment on claude.ai, which keeps its own copy of the declaration: only the owner changes it there. A session cannot change it, and names what it lacks instead: a session stopped by a host or a package opens a pull request on the declaration, and `cloud-tools.sh` runs the clone's setup script at the start of a session whose environment ran another one. A secret's value never enters `environment.json`: `check.ts` refuses any value but `<redacted>` on a variable whose name has a word ending in `secret`, `token`, `password`, `credential` or `key`.

## Labels

| Label | On | Set by | Meaning |
|-------|----|--------|---------|
| `ready` | issue | the owner, without an app; `trunk-red.yml` and `renovate-red.yml` on their own issues | Start a Worker on it |
| `in-progress` | issue | the Worker; removed by `unclaim.yml` when the issue closes | Claimed |
| `needs-human` | issue and pull request | the round cap, the conflict bound, the trunk bound, the Renovate bound; the Worker, on an issue something outside it stops; removed from an issue by `dispatch.yml` on the owner's `ready` | The factory stopped: the owner's turn |
| `trunk-red` | issue | `trunk-red.yml` | The repair issue of a red default branch |
| `renovate-red` | issue | `renovate-red.yml` | The repair issue of a Renovate update that turned `test` red |
| `tier:low`, `tier:human` | pull request | the owner gate | Shows the tier of the head commit; no check reads it |
| `human-approved` | pull request; a brief | the owner, without an app | Approval of the head commit, or of each pull request the brief lists; removed by any push. On a `tier:low` pull request a revert undid, put on after that revert merged: what it touched passes the floor again |
| `brief-approved` | pull request | the factory's App, from the owner's `ok`, there or on his brief | Starts the owner gate, which reads that `ok`; removed by any push |

## Skill

| Skill | Invocation | What it does |
|-------|------------|--------------|
| `install` | `/factory:install [owner/name]` | Creates the routine and versions it where the owner keeps his routines, writes the declaration of its cloud environment and the factory's files into the current repository, records its `verify` recipe, writes its tier rules and validates its tier cases with the owner, takes every GitHub step a script can (`github.ts apply`), guides the owner through each gesture only he can make, with its link and its reason (`github.ts guide`), and ends with `check.ts`, which says what is still missing. Asks the owner before every change outside the working tree. |

## Templates

`templates/` holds the files proven in the trial repositories, but for the trial's own path in `deep-review-paths` and five parameters:

| Parameter | Flag | Value |
|-----------|------|-------|
| `{{OWNER}}` | `--owner` | the owner's GitHub login |
| `{{REPO}}` | `--repo` | `owner/name` |
| `{{ROUTINE_ID}}` | `--routine` | the routine's `trig_…` id |
| `{{BRANCH}}` | `--branch` | the repository's default branch, a git branch name |
| `{{CI}}` | `--ci` | the name of the repository's CI workflow, which `trunk-red.yml` listens to |

```
templates/
├── repo/                          lands at the same paths in the target repository
│   ├── .github/
│   │   ├── CODEOWNERS             the judge and the rights: .github/, .claude/
│   │   ├── deep-review-paths
│   │   ├── factory/
│   │   │   ├── environment.json   the cloud environment's network, variables and setup script
│   │   │   ├── bootstrap.sh       the setup script claude.ai keeps: runs the clone's setup.sh
│   │   │   ├── setup.sh           what the environment installs before Claude Code starts
│   │   │   ├── tier.ts            the floor, the Renovate update rule, the call to the classifier, the replay of the cases
│   │   │   ├── signed-check.ts    signs the owner gate's verdict as the factory's App: `owner-gate (signed)`
│   │   │   ├── review-relaunch.ts runs again, as the factory's App, a review that failed before its verdict
│   │   │   ├── tier.json          the line cap, the paths that always wait for the owner, the tests that do not, what a release ships
│   │   │   ├── tier-prompt.md     the classifier's question
│   │   │   ├── tier-cases.json    the cases, and the model and prompt they validated
│   │   │   └── worker.md          the Worker's instructions, which the routine reads on the default branch
│   │   └── workflows/             dispatch, review, review-relaunch, owner-gate, conflict, trunk-red, unclaim
│   └── .claude/
│       ├── commands/pr-review.md
│       └── hooks/
│           ├── require-verify.sh  sends a session back to verify what it changed
│           └── cloud-tools.sh     installs a session's tools, and names an environment that is behind
├── settings.json                  the factory's hooks, its deny rules and the github-flow plugin, merged into .claude/settings.json
├── routine/prompt.md              the routine's prompt: read worker.md on the default branch, follow it
└── claude-md-sections.md          the CLAUDE.md sections the session and the review follow
```

`owner-gate.yml` signs its verdict as the factory's App. GitHub Actions writes `owner-gate`, and so does any workflow a pull request adds, under the same name: its job, given `actions: write`, can delete the run of the real gate, whose check run goes with it, and leave a green one of its own (proven on a trial repository, `bengous-labs/factory-native-trial#115`). So the gate's job opens `owner-gate (signed)` as the App first, with `.github/factory/signed-check.ts`, and closes it with the job's status; the ruleset requires that check pinned to the App, which no workflow of a pull request can write. The App's key lives in the environment `factory`, whose deployment branch is the default branch alone: a `pull_request_target` run, on the default branch, reads it, and a pull request's own workflow, on `refs/pull/<n>/merge`, does not. The job names the environment with `deployment: false`, so no deployment lands on the pull request. The key is never a repository secret, which every workflow reads. A merge group runs on its own branch, which the environment refuses: the factory runs with no merge queue.

`review.yml` runs on `pull_request_target`, as the default branch holds it: a pull request that changes `review.yml` is judged by the default branch's review, like any other, and stays one pull request. The default branch is checked out at the root and runs; the pull request's head is checked out in `pr-head/`, with no credential, as text the reviewer reads: nothing of it runs, its `CLAUDE.md` and rules load as no instruction, and its `.claude/` skills, commands and agents stay out of the checkout, read in the diff alone. claude-code-action gets the job's own token, since Anthropic's token exchange refuses the OIDC token of a `pull_request_target` run, so the reviewer's inline comments are `github-actions[bot]`'s. The job that holds the token runs for a pull request of the repository alone; one from a fork stays red, unreviewed. The cost: a broken `review.yml` on the default branch judges its own fix, so repairing it can need the owner to lift the ruleset for one merge, as for `owner-gate.yml`. From 2026-12-02 GitHub blocks `pull_request_target` in a public repository unless an Actions policy of the repository or its owner allows it (Settings → Actions → Policies); `review.yml`, `owner-gate.yml` and `conflict.yml` need it.

`review.yml` runs the reviewer with the repository's hooks off and its web and run tools denied, holds a draft red until it is marked ready, counts a red `review` as a failed round only when its run read the commit, and writes what each round read, the issue it judged against and whether it was a first round to the run's summary. `pr-review.md` judges each situation of the issue's *Done when*, those of its HTML artifacts included, judges a pull request that closes no issue against its own title and body, and exempts from a test only workflows and the text of a skill, a command, a rule or a prompt.

The `pr` and `issue` skills, with their checks, come from the `github-flow` plugin, never from a copy. `settings.json` turns it on with its marketplace, at `main`, for a local session; a cloud session installs none of the plugins a repository turns on, so `setup.sh` installs it before Claude Code starts. The checks' caps, in `.github/github-flow.json`, are the repository's own: the install never writes that file.

The routine's prompt holds no instruction of its own: it names the repository, the branch and the file to read, and the Worker reads `worker.md` from `origin/<branch>` at the start of each run, not from its working tree. A change to the instructions is a pull request on `worker.md`, which `CODEOWNERS` gives the owner, and it reaches the next Worker once it merges, with no change to the routine. A routine installed before `worker.md` carries the old instructions in its prompt: once `worker.md` is on the default branch, the owner replaces that prompt with the one `install.ts prompt` renders, once, with `RemoteTrigger` `update` from his machine or from the routine's page; a cloud session cannot update a routine created through the API.

`.claude/skills/verify/SKILL.md`, the repository's own verify recipe, has no template: the install records it. `environment.json` and `setup.sh` are adapted to each repository by the install, which may add `.github/factory/mise.toml` and its lockfile beside them. `tier.json`, `tier-prompt.md` and `tier-cases.json` are rewritten for each repository by the install; until a replay validated the cases, the floor runs alone and every change that passes it waits for the owner.

A template changes only after the same change has run in a trial repository. A package rule in `renovate.json` turns Renovate off under `templates/`, so an action or dependency update reaches the templates through the trial alone.

## Scripts

| Script | What it does |
|--------|--------------|
| `scripts/install.ts environment [--target] [--force]` | Writes the declaration of the repository's cloud environment, `.github/factory/environment.json`, `bootstrap.sh` and `setup.sh`, into a working tree: the environment exists before the routine that runs in it. |
| `scripts/install.ts repo --owner --repo --routine --branch --ci [--target] [--force]` | Renders `templates/repo/` into a working tree, but for the declaration `environment` writes, and merges the factory's hooks and deny rules into its `.claude/settings.json`, keeping what the file holds. Refuses to overwrite a file that differs unless `--force`; prints `wrote`, `identical`, `overwrote` or `refused` per file, `merged`, `identical` or `refused` for the settings. No GitHub call, no commit. |
| `scripts/install.ts prompt --repo --branch --dir [--force]` | Renders the routine's `prompt.md` into a directory: the fixed prompt that has the Worker read `.github/factory/worker.md` on the branch and follow it. |
| `scripts/github.ts plan\|apply\|guide --repo <owner/name> [--app-id <id>]` | `plan` reads, through `gh`, what the factory sets on GitHub by itself and prints each step it would take; `apply` takes them: the labels, auto-merge and squash merge, on a public repository GitHub's interaction limit to collaborators for six months, set again in its last 30 days, one ruleset on the default branch (the checks `test`, `review`, `owner-gate` from GitHub Actions, resolved threads, squash, no bypass actor), created or completed in place with every rule it holds kept, and the protected environment `factory` whose deployment branch is the default one alone. With `--app-id`, once that environment holds `AGENTS_APP_ID` and `AGENTS_APP_KEY`, it adds to the ruleset the check `owner-gate (signed)` from that App alone. A step in place prints `identical`: a second run writes nothing. `guide` prints each gesture only the owner can make, with a link that opens the page, the value to type, why it matters and what it unlocks: the Claude GitHub App, the factory's App through GitHub's registration form filled by URL parameters, its id and key into the environment `factory`, `CLAUDE_CODE_OAUTH_TOKEN`, the cloud environment, the routine's trigger and `ROUTINE_FIRE_TOKEN`, and on a public repository the Actions policy for `pull_request_target`. No secret's value passes through it. |
| `scripts/check.ts --repo <owner/name>` | Reads, through `gh`, the labels, the files on the default branch, a workflow's script where that workflow runs it from, and what the gate, the review, `CODEOWNERS`, the verify skill, `CLAUDE.md` and the environment's declaration say, the hooks and the deny rules of its `.claude/settings.json`, a hook counted too when a script the settings run on the same event runs it, the CI workflow `trunk-red.yml` names (a job that reports the check `test` on pull requests and on pushes to the default branch, with no paths filter), the ruleset (required checks from GitHub Actions, `owner-gate (signed)` from the factory's App, resolved threads, merge queue, no bypass actor but one App on a ruleset whose one rule requires signed commits, as the agents' App), the environment `factory` and its deployment branches, the auto-merge and squash merge settings, on a public repository the interaction limit, `missing` when there is none, when it lets more than collaborators in and from 30 days before its end, with the date, whether GitHub Actions runs the workflows' actions, and the secret names, the repository's and the environment's: `AGENTS_APP_KEY` as a repository secret is reported, since any workflow a pull request adds reads one; one line per item, `ok`, `missing` with its fix, or `not visible` with the reason when the token cannot read it, and a last line that counts the items by kind: automatic (`github.ts apply`), guided (`github.ts guide`) and owner's (what the install writes and he lands). Exit 1 while one is missing or not visible. On a private repository it prints what a workflow's token may do by default. Never reads a secret's value. |

In the target repository:

| Script | What it does |
|--------|--------------|
| `.github/factory/tier.ts gate --repo --pr --head [--owner] [--ask] [--renovate]` | The tier of a pull request's head commit, run by `owner-gate.yml` from the base branch. Reads the change through GitHub's API, never from a checkout, and the base branch's tree through git, for the files a sensitive file imports. Any failure answers `human`. `--owner` names the login whose `human-approved` label, put on a reverted `tier:low` pull request after its revert merged, lifts it off the floor: without it, none does. `--renovate`, which the workflow passes for a dependency update it vouches for, makes a change past the floor `low` with no classifier. A change inside what `released` names is `low` past the floor whatever the classifier answers. |
| `.github/factory/tier.ts replay --repo [--record]` | Judges each case of `tier-cases.json` three times and reports agreement and every false `low`. `--record` writes the model and the prompt a clean run validated. |
| `.github/factory/review-relaunch.ts --repo <owner/name> --base <branch>` | Run by `review-relaunch.yml` from the default branch once a review run ends green or `review.yml` changes there. Each ready pull request against `--base` whose newest `review` is red without the `::error::` line of a verdict (a finding, the third round, a stop, `needs-human`) or of a hold failed before its verdict: the factory's App turns it into a draft and marks it ready again, which starts a run of `review.yml` as the default branch holds it. Such a failure counts no round. |

Each subject of `install.ts` takes exactly the parameter flags its templates name and refuses any other, and an empty path.

## Requirements

- `bun`
- `gh`, signed in as the owner
- The Claude GitHub App on the repository, a claude.ai routine with an API trigger, and the secrets `CLAUDE_CODE_OAUTH_TOKEN` and `ROUTINE_FIRE_TOKEN`, and the factory's GitHub App, with *Checks* and *Pull requests* on *Read and write*, the second to turn a pull request into a draft and back, and its secrets `AGENTS_APP_ID` and `AGENTS_APP_KEY` in the environment `factory`, whose deployment branch is the default branch alone: `github.ts guide` gives each gesture
- A public repository, or a private one on GitHub Pro, Team or Enterprise: on GitHub Free a private repository has neither ruleset nor protected environment
- No merge queue: the App's key is out of reach of a merge group's branch, so `owner-gate (signed)` never reports there
- A CI workflow with a job that reports the check `test` (its id `test` with no `name:`, or its `name:` `test`; no matrix), with no `paths` filter, that runs on `pull_request` and on `push` to the default branch
- On a public repository, a GitHub Actions policy that allows the `pull_request_target` event, which `owner-gate.yml` and `conflict.yml` run on: GitHub blocks it there by default since 2026-12-02. The install skill gives the steps; a private repository needs none

## License

MIT

## Author

Augustin BENGOLEA (bengous@protonmail.com)
