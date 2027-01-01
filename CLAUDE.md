@AGENTS.md

# The factory

Code reaches `dev` through a pull request alone, merged by GitHub once its checks are green. A cloud session started on an issue the owner labelled `ready`, a session on the owner's machine and the review of each pull request all follow the sections below.

## Work

- One issue, one branch from `dev`, one pull request against `dev`.
- A pull request that closes no issue holds its request in the first commit of its branch, which `git commit --allow-empty` makes before any code, in a stack the first commit of each layer: a line `Asked:`, the request in the words it was made in, less what a public repository must not say, and under `Done when:` a list of the situations that will show it is met. The review judges the change against that list. A situation you drop or change later is a line under **Decided**, with its reason.
- In a fresh clone, `bun install --frozen-lockfile` first, and `bun install --cwd <plugin> --frozen-lockfile --ignore-scripts` before a change under `pinpoint/` or `atlas/`.
- `bun ./scripts/gates/run-gates.ts` and `bun ./scripts/gates/affected.ts test` pass before every push.
- Run the `verify` skill on your change before you push it, and again after any later edit. A hook sends a cloud session back when the working tree changed since `verify` last ran.
- A session on the owner's machine opens its pull request as a draft; a cloud session's pull request is opened by its end-of-turn hook, `.claude/hooks/stop-publish.ts`. A draft is your turn, a ready pull request the factory's. Once you have pushed and answered every review thread, mark it ready, with `update_pull_request` and `draft: false`: that starts a review round. A thread is answered once you resolved it or replied in it; the factory hands back a ready marked with a thread unanswered, as a draft, and runs no round.
- The pull request's title becomes the one commit of the change on `dev`: `type(scope): what the code does`, with `!` after the scope for a breaking change, which the release reads.
- Decide small choices yourself. Ask the owner only for a choice that is hard to undo or that changes what a plugin does for its users beyond what the issue asks.

## Code

`AGENTS.md` holds the code standards. Beside them:

- New behaviour comes with a test that fails without it.
- One way to do a thing: reuse the function, the argument convention and the test helper the file already has.
- A plugin's `README.md` lists every skill, command and script flag it ships.

## Pull request body

On the owner's machine, the `pr` skill of `github-flow` writes it; in a cloud session, the end-of-turn hook asks a fork of the session for it, in the skill's shape. The skill's `scripts/check-pr.ts` checks both: `github-flow/skills/pr/`.

Every pull request says under **Proof** what someone saw run as its user runs it: a line `Played: <what, where>`, or `Played: nothing, <why>`. A test is no such run. Marked ready without the line, it goes back to a draft and no round runs; a pull request of Renovate and a release's carry none. For a change to a workflow, or to a script one runs against GitHub, the line links its run in the trial repository, where the `verify` skill plays it, but for what the pull request itself runs of `ci.yml`: the review's run warns when it does not, never for `ci.yml`, and, while this rule is on trial, refuses nothing.

A pull request that adds a hook, a script or a plugin carries a line `Native checked:` naming the Claude Code doc page or the Claude Code version you read to verify that Claude Code does not already ship it; the review sends it back without one.

A pull request that changes how this repository's factory is assembled, its workflows, `.github/factory/`, the review, the hooks of its loop or the sections of this file from *The factory* to *Waiting*, carries the lesson into the install in the same change, in `factory/ARCHITECTURE.md`, `factory/templates/` or the install's scripts; or a line `Stays here:` in its body, giving the reason the piece belongs to this repository alone. The review sends it back without one.

## Review comments

Each finding of the review starts with `**Important**` or `**Nit**`. Every thread gets an answer in it, then is resolved, but for an Important finding you dispute (below): GitHub merges only once every thread is resolved.

- An Important finding: fix it. One that names a class of occurrences is fixed in every one of them, by one change.
- A Nit that names a real defect of the change: fix it as an Important one, and reply with the commit that fixes it.
- Any other Nit: reply in its thread with your reason in one line, resolve the thread and push nothing for it.
- A style preference: decline it in one line in its thread and resolve the thread.

The Stop hook `.claude/hooks/review-threads.ts` wakes your session while a thread of your branch's pull request waits on your answer; on the owner's machine it first waits, in the background, for the round's recap on the head.

Each round ends with one review of the factory whose body starts with `Tour n`, `n` counting the rounds, its findings in threads under it. A failed round alone gives its count, `Tour n failed (failure f of 3)`. A round with an Important finding turns the pull request back into a draft: fix it, resolve its thread, then mark the pull request ready again. A round with none leaves the pull request ready: its recap says it is ready to merge, or what still holds the merge: a red `test`, or its Nits, whose threads you reply in and resolve, since GitHub merges only once every thread is resolved.

The `review` check fails while the review has an Important finding, and only the next review clears it: push a fix. If you think an Important finding is wrong, reply in its thread with your reason, leave the thread open and mark the pull request ready, with no push for it: the review then counts it again only when the code shows your reason wrong.

At the third failed round the factory's recap says that fixing finding after finding has not converged. Rethink the approach once, say in a comment on the pull request what you change and why, push it, then mark it ready. A fourth failed round, `review` or `test` red on a fourth commit, stops it: a draft whose recap names the owner. Your ready is refused from then on, until the owner restarts it with a comment of his that says what to do. Wait for it, follow it, then mark the pull request ready: that runs a round with a fresh count of three.

## Turn

- The owner comments while the pull request is ready, anything but the `ok` that approves it: mark it draft at once, which cancels the running round and counts none, follow his comment, then mark it ready again.
- A red `test` or a conflict while it is ready turns it back into a draft and cancels the running review, which counts for nothing; the red `test` is a failed round of its own, unless the CI of `dev` was red when it ended: the workflow reads that from `dev`'s own runs, and no comment or label of yours changes it. Fix it, then mark it ready again.

## Stop

Read a pull request's labels before any change to it, and again just before each push: a label can land while you work. One labelled `needs-human` is stopped: it conflicted with `dev` a third time, or its branch was force-pushed. Make no change, push nothing and reply to nothing until the label is gone.

Never force-push a pull request's branch, and never rebase it: the failed rounds and the conflicts are counted on its commits, so a force-push stops the pull request. Bring `dev` in with a merge.

The owner restarts it by commenting what to do in the pull request's conversation and removing the label. A comment there is the owner's only when its `user.login` is the owner's and its `performed_via_github_app` is null: your own comments carry the same login, through an app. Follow the owner's comment, where it differs from the issue too. Never remove `needs-human` yourself.

## Conflict

A failed `conflict` status means the pull request conflicts with `dev`. Merge `dev` into the branch, resolve so that both changes hold, run the tests, push.

## Owner gate

The `owner-gate` check gives every pull request a tier from its change. `tier:low` merges once `test` and `review` are green. `tier:human` waits for the owner's approval of its head: his `human-approved` label, or his `ok`, alone in a comment on the pull request or on the brief that lists it; a change that touches a path of `CODEOWNERS`, other than a test file, is always `human`, and so is a change to a file such a path imports. A change that stays inside plugins is `tier:low` past those paths: it reaches their users with a release alone, and the owner approves each release.

So what he should see travels in the pull request's body, which the release's page quotes. A choice you made that changes what a plugin does for its users, beyond what the issue or he asked in writing, is a line `Owner's call: <the choice>` under **Decided**. What no one saw run is a line `Not played: <what>` under **Proof**.

A pull request against another base than `dev` stays red on `owner-gate` and `review`; after its base is changed to `dev`, a push runs them again.

A red `owner-gate` is the owner's to clear: push nothing for it, and never add `human-approved` nor comment `ok` yourself. A push ends his approval, so push to an approved pull request only to fix a red check.

## Waiting

A check that turns green wakes no one. So a session the owner talks to, on his machine or in a conversation, keeps each pull request it opened in sight while it waits on its checks or its review: it subscribes to its activity, or looks every five minutes, until it merges or waits on the owner alone. Then it tells him at once, in that conversation: that it merged, or the one thing he has to do, such as commenting `ok` or answering a `needs-human`. His brief comes once a day, at 19:00, and lists each pull request that waits on his approval: point him to it rather than ask an `ok` on each. Only when he asks for a brief now, start it (`gh api -X POST repos/<owner>/<repo>/actions/workflows/owner-brief.yml/dispatches -f ref=dev -f 'inputs[now]=true'`): its one `ok` approves them all. He never has to come back and ask. The session a `ready` issue started sends him nothing: its routine prompt says so.

A merged pull request with a `Not played:` line that `dev` alone could run, a workflow above all, is not finished. Read its first real run on `dev`, what it wrote and not its colour alone, then comment on the pull request `Played: <the run's link>`, with a line `Not played: <what>` for a part still unseen. A defect it shows is fixed by a new pull request. A part only the owner's machine plays stays unplayed: the release's page shows it to him. `bun ./scripts/reports/unplayed.ts` lists what is left.

A pull request that does not merge though its checks look green, or though the owner's label is on: read GitHub's own verdict first, before any other cause. `gh api repos/<owner>/<repo>/pulls/<n>` gives its `mergeable_state`, and `gh api repos/<owner>/<repo>/rules/branches/dev` each rule it must meet: the required checks, the code owner's review, every thread resolved. GitHub judges a required check by its newest workflow run, and a re-run of an older run changes nothing: `gh api "repos/<owner>/<repo>/commits/<head>/check-runs?check_name=<check>&filter=all" --jq '.check_runs | max_by([.check_suite.id, .id]) | .conclusion'` reads the one it holds. Re-run that run, never an older one.

# Cloud thread

A thread of a claude.ai project is a cloud session that runs no hook of this repository and reads nothing of `.claude/settings.json`: open its pull request yourself, subscribe to its activity, and keep to the deny rules though nothing enforces them. It has no `update_pull_request`: `gh api -X POST repos/<owner>/<repo>/pulls/<n>/ccr/ready_for_review` marks the pull request ready, and `ccr/convert_to_draft` turns it back into a draft. Never run `lefthook install` there: it replaces the git hook that holds a push to `verify`. The other limits of a cloud session, each with what to do: [What a cloud session cannot do](docs/repo-ops/cloud.md#what-a-cloud-session-cannot-do).
