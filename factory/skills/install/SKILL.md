---
name: install
description: "Install the native software factory in the current repository: the dispatch, review, review-relaunch, owner-gate, conflict, trunk-red and unclaim workflows, the tier classifier and its rules, CODEOWNERS, the review command, the github-flow plugin with its pr and issue skills, the verify skill and its hook, the declaration of its cloud environment, the CLAUDE.md sections and the claude.ai routine that turns a `ready` issue into a merged pull request; then report what the GitHub side still lacks. Use when the user asks to install, set up or add the factory to a repository, or to check a repository's factory setup."
argument-hint: "[owner/name]"
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/scripts/install.ts *), Bash(${CLAUDE_PLUGIN_ROOT}/scripts/check.ts *), Bash(${CLAUDE_PLUGIN_ROOT}/scripts/github.ts plan *), Bash(${CLAUDE_PLUGIN_ROOT}/scripts/github.ts guide *), Bash(bun .github/factory/tier.ts replay *), Bash(claude -p "/verify *), Bash(claude -p * --cloud *), Bash(mktemp -d), Bash(gh repo view:*), Bash(gh api user:*), Bash(gh pr list:*), Bash(gh pr diff:*), Bash(gh workflow list:*), Bash(mise -C .github/factory lock:*), Read
---

# Install the factory

The factory runs with no human in the loop. The owner labels his own issue `ready`; `dispatch.yml` fires a claude.ai routine; a cloud session implements the issue, runs the repository's `verify` skill and opens a pull request with auto-merge on. The `owner-gate` check gives the change a tier: `low` lands once `test` and `review` are green, `human` waits for the owner's `human-approved` label. The review stops a pull request at its third failed round or at a force-push, `review-relaunch.yml` runs again a review that failed before its verdict, `conflict.yml` tells a session its pull request conflicts, `trunk-red.yml` has a red default branch repaired and closes its repair issue once the branch is green again, and `unclaim.yml` takes `in-progress` off an issue its merged pull request closed.

Run it from a checkout of `<REPO>`. The factory's pull requests target the repository's default branch: a repository whose working trunk is not its default branch is not supported.

## Ask before

Ask the owner, in the session, before each of these, and do it only on a yes:

- creating or changing the routine, and writing outside this repository, where the owner versions his routines;
- `github.ts apply`, which creates the labels, the ruleset and the environment `factory`, changes the repository's merge settings and, on a public repository, keeps all but collaborators from commenting, opening an issue or opening a pull request: show him `github.ts plan` first;
- merging anything into `<BRANCH>`: the owner merges the install's pull request himself, or says yes to it;
- setting a secret. A secret value never passes through you: the owner types it into `gh secret set` in his own terminal.

Writing into this repository's working tree needs no ask: `install.ts` refuses to overwrite a file that differs. To undo it, remove the files it printed as `wrote` and restore `.claude/settings.json` from git.

## 1. Parameters

- `REPO`: `$ARGUMENTS` when given, else `gh repo view --json nameWithOwner --jq .nameWithOwner`. It must be the repository of the current checkout: stop when the two differ, since `install.ts repo` writes into the current directory whatever `<REPO>` says. `<repo name>` below is the part of `<REPO>` after the `/`.
- `OWNER`: the login of the human who labels issues `ready` and pull requests `human-approved`. Propose `gh api user --jq .login` and have the owner confirm it: the workflows trust that login alone.
- `BRANCH`: the default branch, the base of every pull request: `gh repo view <REPO> --json defaultBranchRef --jq .defaultBranchRef.name`.
- `CI`: the name of the repository's CI workflow, its `name:` line, which `trunk-red.yml` listens to. `gh workflow list --repo <REPO>` lists the names; ask the owner which one tests the code. The ruleset requires a check named `test`: that workflow needs a job that reports it, its `name:` `test` or its id `test` with no `name:`, and no matrix, which reports `test (…)`. It runs on `pull_request` and on `push` to `<BRANCH>`, with no `paths` or `paths-ignore` filter: a filtered change never gets the check. Say so now if it has none; step 6 reports it.
- `ROUTINE_ID`: the `trig_…` id of the routine, known once step 2 created it.

Two kinds of repository stop here, before anything is written:

- A private repository of an account or an organization on GitHub Free: GitHub gives it no ruleset and no protected environment, so nothing would hold a merge. When `gh repo view <REPO> --json visibility --jq .visibility` says it is private, ask the owner for his plan. It needs GitHub Pro, Team or Enterprise, or to be made public.
- A repository whose default branch has a merge queue, which `gh api repos/<REPO>/rules/branches/<BRANCH> --jq '.[].type'` lists as `merge_queue`. A merge group runs on a branch of its own, which the environment `factory` refuses, so the factory's App cannot sign `owner-gate (signed)` there and the group waits until it times out. Ask the owner whether he removes the queue.

## 2. Environment, then routine

A cloud session gets nothing of the owner's machine: no user `CLAUDE.md`, skill, plugin or MCP server. What the Worker needs is committed in the repository, and the cloud environment it runs in is the repository's own, declared in `.github/factory/`.

### The declaration

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/install.ts" environment
```

It writes `.github/factory/environment.json`, `.github/factory/bootstrap.sh` and `.github/factory/setup.sh`. Read how the repository builds and tests itself, its CI workflow first, then write with the owner what a session needs there and the cloud image lacks. Add nothing a run of the code does not need.

In a public repository, ask the owner whether anyone may read the hosts and the variables. When he keeps them to himself, he holds `environment.json` in a private repository of his, it is not committed here, and the last paragraph of section 5 of `worker.md` has a session name the host it lacks in its comment, with no pull request for it.

- `allowed_hosts` in `environment.json`: each host the build, the tests or the documentation the Worker must read are fetched from, beyond GitHub and the package registries, which `allow_package_managers` covers. A domain alone, with no scheme and no path.
- `environment_variables`: plain values. The file is as public as the repository: a variable whose name has a word ending in `secret`, `token`, `password`, `credential` or `key`, as `NPM_TOKEN` has and `MAX_OUTPUT_TOKENS` has not, is written with the value `"<redacted>"`, which `check.ts` holds it to, and its real value goes on the environment alone. A secret under another name stays out of the file. Whoever uses the environment reads its variables, the Worker included. So a key that a request carries to an API is rather a network secret, below, which the file does not name; keep a variable for a secret the program itself must read.
- `PACKAGES` in `setup.sh`: the system packages CI installs with apt.
- Tools, where CI installs some the image lacks or holds others to a version: write `.github/factory/mise.toml`, a `[tools]` table, then lock it:

  ```bash
  mise -C .github/factory lock --platform linux-x64
  ```

  A session installs from the `mise.lock` this writes beside it, and fails without it: the GitHub API that resolves a version is closed to a session. Keep both files out of the repository's root when its CI installs with `jdx/mise-action`, which turns to a locked install once it finds a lockfile there. A repository whose tools the image holds needs neither file.

### The environment

Only the owner creates it, on claude.ai/code: the environment selector, *New environment*. Give him each value, and have him confirm once it exists:

- *Name*: `<repo name>`;
- *Repositories*: none; remove the one the dialog filled in;
- *Network access*: *Limited*, the hosts of `environment.json` under *Allowed domains*, *Allow package managers* as the file says;
- *Setup script*: *Choose file*, `.github/factory/bootstrap.sh`: it runs the clone's `setup.sh`, so it is loaded once;
- *Environment variables*: those of `environment.json`, a secret with its real value;
- once it exists, *Edit*, *Network secrets*, *Add secret*: each key a request carries, with the hosts it goes to. claude.ai adds it to those requests, and no session holds it.

The dialog has no control for `allow_mcp_servers`: leave it `true` in the file.

claude.ai keeps its own copy of the network and the variables: a later change to them reaches a session once the owner applied it there. A change to `setup.sh` reaches the sessions through the clone: `.claude/hooks/cloud-tools.sh` runs the clone's `setup.sh` at the start of a session whose environment's cache ran another one.

The routine needs the environment's `env_…` id: run the `schedule` skill with `list my environments and their ids, create nothing`.

### The routine

The Worker's instructions are not in the routine: they are `.github/factory/worker.md`, which step 3 writes into the repository, under `/.github/` of `CODEOWNERS`, so a change to them waits for the owner. The routine's prompt is short and fixed: it has the Worker read that file as it is on `<BRANCH>` and follow it. A change to the instructions that merges reaches the next Worker, with no change to the routine.

`.github/workflows/dispatch.yml` names the routine of a repository that already has one. Three cases, each with its order:

- **No routine**: items 1 to 5, then step 3.
- **A routine with the short prompt**, which names `.github/factory/worker.md`: its `trig_…` id is `ROUTINE_ID`. Update it as below, then step 3.
- **A routine whose prompt still holds the Worker's instructions**, from an install before `worker.md`: its id is `ROUTINE_ID`. Leave it as it is, take steps 3 to 6, and update it once the install's pull request merged: until then `<BRANCH>` holds no `worker.md` for the short prompt to read.

To update a routine, render the prompt (item 2), then call the `RemoteTrigger` tool, action `update`, with its whole `job_config`: what action `get` shows of it, with the new `environment_id` and the new prompt. Then version it (item 4). Only the owner's machine can do it, or the owner from the routine's page: a cloud session cannot update a routine created through the API, and saving a routine from its page on claude.ai adds an outcome branch it did not have.

1. Ask the owner to give the Claude GitHub App access to `<REPO>` first, at <https://github.com/apps/claude/installations/new>, or with `/install-github-app` in Claude Code, where he declines the GitHub Actions workflows it then offers, since the factory brings its own; and to confirm it. A routine created before that cannot read the repository, and its cloud session cannot push.
2. Render the prompt into a scratch directory: `mktemp -d` prints one, then

   ```bash
   "${CLAUDE_PLUGIN_ROOT}/scripts/install.ts" prompt --repo <REPO> --branch <BRANCH> --dir <scratch dir>
   ```

3. Create the routine with the `RemoteTrigger` tool, action `create`, its body in the shape the `schedule` skill gives, `job_config` included, with these values:

   - `name` `<repo name>: issue to PR`, `enabled` true, and neither `cron_expression` nor `run_once_at`, though that skill asks for one: `dispatch.yml` fires it, and the API takes a routine with no schedule;
   - the prompt, `prompt.md` whole, as the message of its one event;
   - the environment's id as `environment_id`, the repository's URL as its one source, `model` `claude-opus-5-5`, `allowed_tools` `["Bash", "Read", "Write", "Edit", "Glob", "Grep"]`;
   - `effort_level` `medium`, and `persist_session` false beside `name`;
   - `clear_mcp_connections` true, beside `name`: a routine created with no connector named gets every connector of the owner's account, mail and drive included, and the Worker needs none.

   Read it back with action `get`: a value it does not show did not take, so tell the owner. His own way is *New* on <https://claude.ai/code/routines>, with an API trigger alone and every connector removed; `/schedule` creates a routine on a clock.
4. Once the routine exists, version it where the owner keeps his routines: ask him where, and follow what he has. Nothing of the factory reads that copy; it is how the owner sees a routine drift from what he wrote. It is the short prompt: the instructions themselves are versioned in the repository. An owner who versions no routine keeps the prompt's directory and the id in his report.
5. The routine has no trigger yet, and only the owner can add one: on the routine's page on claude.ai, the menu next to its name, *Edit*, the *Trigger* row, **+**, *API*, *Generate token*. The token is shown once and works at once, with nothing to save. Ask him to do it, then to run `gh secret set ROUTINE_FIRE_TOKEN --repo <REPO>` and paste it there. `github.ts guide`, step 6, prints this gesture and the others with their links.

## 3. Files

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/install.ts" repo --owner <OWNER> --repo <REPO> --routine <ROUTINE_ID> --branch <BRANCH> --ci <CI>
```

Run it from the repository's root. Each file prints `wrote`, `identical` or `refused`; the exit is 1 when one is refused.

- A `refused` file differs from the template: an older version, or one adapted to this repository. Show the owner the difference and, when he wants the template's, remove that file and run the command again. Never pass `--force`: it overwrites every file that differs, the tier files of step 5 among them.
- A file adapted on purpose stays refused on every later run; that is expected. The declaration of step 2 is not among what this command writes.
- A refused `.claude/hooks/require-verify.sh` with no `start)` case is an older script, which the merged settings now run with `start` when a session starts: take the template's.
- `.claude/settings.json` prints `merged` or `identical`, since what the factory adds joins what the file already holds, or `refused` with the reason: it is not JSON, or one of its keys has a shape the merge cannot add to. Fix the file with the owner and run again.

Among them is `.github/factory/worker.md`, the Worker's instructions, which the routine reads on `<BRANCH>`: until it lands there, a fired Worker finds no instructions and ends its run.

Then, with the owner:

- `.claude/settings.json` now denies every Claude session of this repository, his own included, the commands that add the labels `ready` and `human-approved`. Tell him: he adds those two himself.
- It turns on the `github-flow` plugin, whose `pr` and `issue` skills the Worker writes a pull request's body and an issue with, each running its check before it writes; `setup.sh` installs it for the cloud sessions. The checks' caps, the words of prose, the decided facts and the lines past which a check refuses, are the defaults until the repository writes `.github/github-flow.json`; the install never writes or overwrites it. Ask the owner whether he tunes them.
- `.github/deep-review-paths` lists `/.github/` alone. Add this repository's sensitive paths, one prefix per line: the review reads every caller and test of a change there, at a higher effort.
- Merge the sections of `${CLAUDE_PLUGIN_ROOT}/templates/claude-md-sections.md` into `CLAUDE.md`: the cloud session and the review both follow them. Write `<BRANCH>` where the file says `{{BRANCH}}`. Its test command and its *Code* rules are the trial's: adapt them to this repository and show the owner the result.

## 4. Verify recipe

The cloud session verifies its change with the repository's own `verify` skill, and a hook sends it back when it forgets. Record that skill by running the bundled `/verify` once, from the repository's root:

```bash
claude -p "/verify the last commit, and record the recipe that worked in .claude/skills/verify/SKILL.md at the repository root, as you do for a project with no recorded recipe" --permission-mode auto
```

Without `--permission-mode auto`, `claude -p` refuses each call that needs an approval: the build, and any write under `.claude/`, whatever the allow rules say. The run takes minutes: give the Bash call a 10-minute timeout, or run it in the background.

Read `.claude/skills/verify/SKILL.md` and show it to the owner. It must say how to build and exercise a change to this repository's program, and it must not carry `disable-model-invocation`: the session runs it by itself. The run verifies the last commit: where that commit is not the program, such as the factory's own files, the recipe describes the wrong thing. Then, or when the run wrote no file, write one from what the run printed: the command that launches the program, an input that exercises it, what a good and a bad result look like.

## 5. Tier

`install.ts` wrote a generic floor and a generic question. Write this repository's own, then show both files to the owner:

- `.github/factory/tier.json`: `lineCap`, the lines changed past which a change waits for the owner, `humanPaths`, globs that always wait for him, and `tests`, the globs of the repository's test files, which no path of `CODEOWNERS` or of `humanPaths` holds alone; `humanPaths` and `tests` are relative to the repository root with no leading `/` or `./` (`package.json`, `migrations/**`): an anchored glob makes `tier.json` unreadable, and every change then waits for the owner. `CODEOWNERS` already holds `.github/` and `.claude/` at the root, and `humanPaths` already holds `**/.claude/**`, whose skills and settings Claude Code loads wherever they sit: keep them. `CLAUDE.md` goes to the classifier, which holds a line that loosens a guard. A file a path of either imports waits for the owner too: the gate follows the imports through the default branch's tree, the relative ones of JavaScript and TypeScript alone. In another language, or through a path alias or a shell `source`, list in `humanPaths` what a sensitive file loads. Set `tests` to the repository's test file names. When the repository reaches its users with a release the owner approves, not with a merge, add `released`: globs of the manifests that name a shipped directory at the root (`*/package.json`). A change that stays inside such directories is then held by neither the line cap nor the classifier, whose verdict stays on the commit in the check `tier`. Leave it out otherwise. Add to `humanPaths` the skills that drive the factory, if the repository holds any, and what configures the checks or what no check covers here: package manifests and lockfiles, the test runner's and the build's configuration, migrations, deploy and infrastructure files. Read the repository to find them.
- `.github/factory/tier-prompt.md`: keep its structure and its last three paragraphs. Keep in the first paragraph what `low` and `human` mean, and add what this repository is and what its code can touch. Rewrite item 1, "What a revert cannot undo", so its examples name what a run of this code writes outside the repository: its database, the services it calls, what it publishes or deletes. Name in item 2 the test command that catches a mistake.

Then the cases, right away, with the owner. Tell him what skipping this step costs: without validated cases the floor runs alone, every change that passes it is `human`, and nothing lands without him.

1. Read the merged pull requests: `gh pr list --repo <REPO> --state merged --limit 60 --json number,title,additions,deletions,files`, and `gh pr diff <n> --repo <REPO>` for the ones you are unsure of. On a repository with none, ask the owner: every case written as a diff, as item 2 says, now; or `tier-cases.json` left as it is and step 5 taken again once pull requests have merged, every change waiting for him until then. Write in the report which one he chose.
2. Propose `.github/factory/tier-cases.json`: some twenty cases, each `{"name", "expected", "pr"}` with the tier you expect from the diff alone, `low` or `human`. Where history holds no change a revert cannot undo, no deleted or weakened test, no behaviour changed without a test, add each as `{"name", "expected": "human", "diff"}` with a unified diff written against this repository's code. Leave `model` and `prompt` null. The owner confirms the list.
3. Replay them; the script judges each case three times, so give the Bash call a 10-minute timeout:

   ```bash
   bun .github/factory/tier.ts replay --repo <REPO> --record
   ```

   A false `low` means the question is too loose: tighten `tier-prompt.md` and replay. A failure is not a verdict: fix its cause and replay. A run where the floor decided every case validates nothing: add cases that pass the floor. A run with no false `low`, no failure, one model, and a case expected `human` that passes the floor and that the classifier judged `human` on all three runs ends with `recorded in tier-cases.json` and exit 0: `--record` wrote the model and the prompt's digest there. Any other run ends with `not validated` and exit 1, and writes nothing. Any later edit of `tier-prompt.md` needs a new `--record`: the gate answers `human` for a prompt its cases did not validate.

## 6. Land, then the GitHub side

Commit the files on a new branch, push it and open a pull request against `<BRANCH>`; the owner merges it, or says yes to its merge.

- **A first install**: merge it before the ruleset requires the checks. `owner-gate.yml` runs as it is on `<BRANCH>`, so a pull request opened before it lands waits for a check that never reports.
- **A repository that already runs an older factory**: the gate on `<BRANCH>` holds the pull request, and the owner approves it with the label that gate reads. When that label is another than `human-approved`, which the new gate reads, he deletes it once the new gate has landed.
- **There, when the `review.yml` on `<BRANCH>` still runs on `pull_request`**: land `.github/workflows/review.yml` in a pull request of its own, after the others, so that the others are reviewed. That one gets no `review` run at all: its own copy no longer listens to `pull_request`, and the copy on `<BRANCH>` does not listen to `pull_request_target`, so the required `review` check never reports and no push changes it. The owner approves it, then lifts the ruleset's `review` requirement for its merge. From then on `review.yml` runs on `pull_request_target`, as `<BRANCH>` holds it, and reviews the pull requests that change it like any other.
- **A public repository**: GitHub blocks `pull_request_target`, which `review.yml`, `owner-gate.yml` and `conflict.yml` run on, unless an Actions policy allows it. `github.ts guide` gives the owner that gesture; until he makes it, no pull request gets its `review` or its `owner-gate`.

The GitHub side has three kinds of step: the automatic ones, which a script takes; the guided ones, which only the owner can make, in his browser or his terminal; and the final check.

### Automatic

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/github.ts" plan --repo <REPO>
```

It prints each step it would take, `would` per line, or `identical` when everything is in place: the factory's labels; auto-merge and squash merge allowed; on a public repository, GitHub's interaction limit, which lets collaborators alone comment, open issues and open pull requests; one ruleset on the default branch, which it creates or, where the repository already has one, completes in place, every rule it holds kept; and the protected environment `factory`, whose deployment branch is `<BRANCH>` alone. Show the owner the plan, and what its ruleset changes for him: he can no longer push to `<BRANCH>` himself, and every change of his goes through a pull request that waits for the checks `test`, `review` and `owner-gate`. Then, on his yes:

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/github.ts" apply --repo <REPO>
```

It prints `done` or `failed` and the reason per step, then what still waits; a second run on the same repository prints `identical` and writes nothing. GitHub ends the interaction limit after six months at most: `check.ts` reports it missing from 30 days before its end, with the date, and `apply` sets it again. A limit on the owner's account or organization overrides the repository's: `plan` then prints `not yet` with the call that sets that one, which reaches every public repository of the account, so ask him before it. It does not delete a deployment policy of the environment other than `<BRANCH>`'s: `check.ts` names each, with its fix.

### Guided

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/github.ts" guide --repo <REPO>
```

It prints each gesture only the owner can make, in his order: a link that opens the page, what to type there, why it matters and what it unlocks. Give him each one as printed, one at a time, and wait for his word that it is done:

- the Claude GitHub App on the repository, which step 2 already asked for;
- the factory's GitHub App: the link opens GitHub's registration form filled through its URL parameters, its permissions *Contents*, *Pull requests*, *Issues* and *Checks* on *Read and write* and no webhook; he confirms the name, creates it and installs it on `<REPO>` alone. An owner who already has such an App reuses it. Saving new permissions on an App's page is not enough: GitHub asks its installation to accept them, on the installation's page, and until the owner accepts, the App's token keeps the old permissions and `owner-gate (signed)` fails. So when he reuses an App or changes its permissions, he accepts that request too;
- the App's id and key, which he sets with `gh secret set --env factory` in his terminal, the `.pem` file fed to it and then deleted: the environment `factory` lets only a run on `<BRANCH>` read them, which a repository secret does not. `AGENTS_APP_KEY` is never a repository secret: any workflow a pull request adds reads those, and would sign as the App; `check.ts` reports one;
- `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token`;
- the cloud environment and the routine's API trigger with `ROUTINE_FIRE_TOKEN`, which step 2 already gave;
- on a public repository, the GitHub Actions policy that allows `pull_request_target`. The three workflows that run on it read the pull request as text and never run its code, so allowing the event is safe for them. In Settings > Actions > Policy insights, a new `pull_request_target` run no longer shows "Would block"; older runs keep that badge. A private repository needs none.

A secret's value never passes through you: the owner types or pastes it into `gh secret set` in his own terminal.

Once the App's id and key are in the environment `factory` and the files of step 3 have landed, run `apply` again with the App's ID, which its page shows and is no secret:

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/github.ts" apply --repo <REPO> --app-id <APP_ID>
```

It adds to the ruleset of `<BRANCH>` the check `owner-gate (signed)`, required from that App alone. GitHub Actions writes `test`, `review` and `owner-gate`, and so does any workflow a pull request adds, under the same names; only the App's signed check holds the gate's verdict out of its reach. Required before `owner-gate.yml` can sign, it would hold every pull request, so `apply` adds it only once the environment lists both secrets, and prints `not yet` with the reason otherwise. A cloud session's token cannot read the environment: run it from the owner's terminal.

### Final check

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/check.ts" --repo <REPO>
```

One line per item, `ok` or `missing` with what fixes it, and a last line that counts them by kind: `automatic`, what `github.ts apply` sets; `guided`, what a gesture of `github.ts guide` sets; `owner's`, what he writes and lands with the install, steps 2 to 5. Exit 1 while one is missing, and exit 2 when a read of GitHub failed: show the owner that error. An item marked `not visible` is one this token cannot read, a secret or a setting, and it counts as missing: have the owner run the command in his own terminal, whose token can. For an `owner's` item:

- **Files**, and the hooks and the `github-flow` plugin of `.claude/settings.json`: steps 3 to 5, then land them. A file that exists but does not say what `check.ts` asks of it is an older or adapted version: its line gives the fix. For a file adapted on purpose, make that one change in it by hand rather than take the template's.
- **CI workflow**: the workflow `trunk-red.yml` names must exist and hold a job that reports the check `test`, on pull requests and on pushes to `<BRANCH>`, with no paths filter.
- **GitHub Actions**: it must be enabled and allow every action, or the three the workflows use: `actions/checkout`, `oven-sh/setup-bun` and `anthropics/claude-code-action`. With selected actions only, `check.ts` prints the line `ok`: have the owner check that those three are allowed. This one is his policy: ask before running its fix.

On a private repository `check.ts` also prints what a workflow's token may do by default. The factory's workflows declare the permissions they need. A job of the repository's own that calls the API without declaring any, such as a CI step that lists pull requests, fails there: tell the owner which of his workflows declare none.

`check.ts` does not see the Claude GitHub App on the repository, the routine, the environment on claude.ai nor the Actions policy: the guided steps cover them.

Run `check.ts` again after the fixes; it exits 0 once everything is in place. Re-running the whole install on a repository already set up writes nothing: `install.ts` prints `identical`, or `refused` for each file adapted to it, `github.ts plan` prints `identical`, and `check.ts` exits 0.

## 7. First run

Have the owner label a small issue of his `ready`, then read its run with the `RemoteTrigger` tool, action `list_runs` then `get_run_log`. A host that does not resolve goes into `environment.json`: land it, and have the owner add it to the environment before the next issue. Where he keeps that file in a private repository of his, land nothing: give him the host, for his file and for the environment. A command that is not found goes into `setup.sh` or `mise.toml`: land it, and the next session installs it.

That log does not show what a hook printed when the session started, and running the hook again shows nothing: at the start it already ran the clone's `setup.sh` when the environment had not. Ask the run's session, from a terminal:

```bash
claude -p "Quote word for word what the SessionStart hook .claude/hooks/cloud-tools.sh printed when this session started, or say that it printed nothing. Then paste the output of: cat ~/.cloud-env-setup.log" --cloud <session id>
```

then read the log again.

- The hook printed nothing, and the log ends with `[cloud-setup] done` with no `FAILED` line: the environment ran the clone's setup script and has the declared tools.
- The hook said that the environment's cache ran another `setup.sh`: this session has its tools, but the environment did not install them. On a first run the owner has not loaded `bootstrap.sh` under *Setup script*, or loaded something else: have him check. After a change to `setup.sh` it is expected until claude.ai rebuilds the environment's cache.
- `FAILED`, or a tool that may be missing: the line names it.

## Report

What `install.ts` wrote, merged and refused, and what the owner decided; the routine's directory and id; the environment's name and what its declaration holds; the verify recipe and the tier files shown to the owner; whether the cases are validated or the floor runs alone; the steps `github.ts apply` took; the gestures the owner made; `check.ts`'s last line, which counts the items by kind, automatic, guided and owner's, and each line still `missing` and what it waits for. The factory is ready when `check.ts` exits 0, the App has access and the hook `cloud-tools.sh` printed nothing at the start of a first run.
