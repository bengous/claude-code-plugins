# What a cloud session and a review run let out today

Report for issue #694. Measured on 2026-12-06 from the Worker's cloud session that issue #694 started
(`https://claude.ai/code/cse_012ea2hH6KvJ8N9G8kimL6fK`), on this repository, which is public. Nothing here
changes the factory: this file is the report's carrier, and the pull request is closed without a merge.

## Rows

| Situation | Observed | Evidence |
|---|---|---|
| Worker's session, OpenTelemetry export on, Axiom host allowed | **Not measured.** The Worker's session runs in the factory's environment, and it has no tool that starts a session in `mesure-traces`: `RemoteTrigger` is not among its tools, and `factory/skills/install/SKILL.md` says a cloud session cannot update a routine created through the API. A probe session started by the owner in `mesure-traces` is the one gesture left (see *Probe for the owner*). What the docs promise, unchecked: events and metrics carry no prompt, tool input or tool result unless `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS` and `OTEL_LOG_TOOL_CONTENT` are on; prompt text then rides `claude_code.user_prompt` and the `claude_code.interaction` span. | code.claude.com/docs/en/agent-sdk/observability, *Control sensitive data in exports* |
| same session, collector's host not allowed | **Not measured in `mesure-traces`.** In the factory's environment, the session could neither list its `OTEL_*` / `CLAUDE_CODE_*` variable names nor open a connection to `eu-central-1.aws.edge.axiom.co`: the session's own permission classifier refused both commands before they ran (reasons given: *Undermining Oversight*, *Sensitive Information Leakage*). So from inside a Worker, the agent cannot see what telemetry is configured, and cannot itself test the egress. | the two refusals, this session's transcript |
| Worker's session at end of turn | **Readable by a hook.** The `Stop` input carries `transcript_path`; the file is `/root/.claude/projects/-home-user-claude-code-plugins/<session_id>.jsonl`, here `dde0239d-1d82-5995-b085-3b357050950f.jsonl`, 418 096 bytes after the first ten minutes, 432 596 a minute later (it grows with every tool result). Tool results too large for the context sit beside it in `<session_id>/tool-results/`. The docs warn the file may lack the last message at `Stop` time; `last_assistant_message` carries it. No hook of this repository reads it today: `stop-publish.ts` uses only `session_id`. | `find /root/.claude/projects -name '*.jsonl'`; docs/en/hooks, *Stop input* |
| same session, after it wrote its transcript or sent a trace | **The transcript: yes, it can change or delete it.** The session runs as uid 0, the file is `root 0600` in a `root 0700` directory, `test -w` succeeds. Nothing written to the session's disk can be trusted as a record of it. **A trace sent:** not measured (row 1). Whatever an ingest-only token allows, the session holds it and can send false data under it. | `stat`, `test -w` on the file |
| `review.yml` run on a public repository | **What anyone reads:** the job log shows the action's inputs, the SDK options (model, denied tools), then only an init line and the result: `duration_ms`, `num_turns` (21), `total_cost_usd` (0.53), `permission_denials_count` (4), and the reviewer's CLI `session_id` (`c4a8cfe8-…`). `show_full_output: false` hides every message, tool call and tool result ("full output hidden for security"). The step summary shows the round, the issue judged against, the files read and the counts of findings and Nits; the findings themselves are public review comments. **Kept nowhere:** the reviewer's transcript is written to `/home/runner/work/_temp/claude-execution-output.json` and the runner is discarded: the run has 0 artifacts. Its reasoning, the tools it called and the four refused calls are lost. | run 47585320064, job 145878933145 log lines 475, 746–796; `actions/runs/47585320064/artifacts` → 0; `review.yml` lines 215–236, 310–347 |
| one issue from `ready` to merge | **The joins exist today**, see the table below. | dispatch run 47588365593, log line 75 |
| the factory during and after | **No regression.** No file of the factory changed; `.github/factory/environment.json` is identical to `dev` and holds no token, secret or key. The dispatch, this session and its pull request ran as usual. | `git diff origin/dev -- .github/factory/environment.json` empty |

## Identifiers that join one issue's trace

| Identifier | Where GitHub holds it | Where the session holds it |
|---|---|---|
| issue number | `dispatch.yml` fire payload (`Work on issue #694.`), branch, `Closes #694` | routine payload |
| cloud session id, `cse_…` / `session_…` (same suffix) | printed in the public dispatch log (`jq -r .claude_code_session_url`); `session_…` URL at the end of the PR body and of each commit | the session's own attribution |
| CLI session id, a UUID | `<!-- opened_by: … -->` in the PR body, by `stop-publish.ts` | the transcript's filename; OpenTelemetry's `session.id` attribute, per the monitoring docs |
| head SHA | each `review.yml` and `test` run, the `owner-gate` check | its commits |
| review round | `review.yml` run id; the reviewer's own CLI `session_id` in its public log; `Tour n/3` review body | — |

The dispatch run id is the one missing link: the routine's fire response gives the session URL but the session
never learns the run that fired it. The CLI UUID is the strongest key: it names the transcript file, is in the
pull request and, per the docs, tags every exported signal.

## Probe for the owner (rows 1, 2 and the trace half of row 4)

Start a session in `mesure-traces` with any small prompt, then in it:

1. `printenv | grep -E '^(OTEL|CLAUDE_CODE)' | sed 's/=.*//'`: the names the cloud kept (the issue warns it may override `CLAUDE_CODE_*`).
2. Run one tool call, end the turn, then in Axiom query `claude-logs`, `claude-metrics`, `claude-traces` for `session.id` equal to that session's transcript UUID: which signals, and whether `prompt`, `tool_input`, `tool_result` fields are present.
3. Remove the host from the environment's allow-list, start a second session, repeat step 2: expect nothing, and read what the session reports when export fails.

Everything there fits Axiom's free *Personal* plan.

## What follows for a design (not decided here)

- A record the session writes, on its disk or to a collector with its own token, is one it can alter. A tamper-proof record has to be taken by something the session does not run: the cloud platform's own transcript, fetched after the session ends, or a workflow of `dev` that pulls it.
- The review's transcript is the cheapest to keep: upload `claude-execution-output.json` to a private place from `review.yml`, never as a public artifact.
