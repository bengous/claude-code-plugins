# Write the prompt and stop

Write the prompt in one fenced block, as the user's instruction to an agent that has not
seen this conversation and does not know this skill's terms:

- the goal at the target rung, as the whole outcome, not a first safe slice; give the
  goal, guardrails and definition of done, not implementation steps, because scripted
  steps hold the agent to human pace;
- first, the checks and sandboxes to build or confirm green before shipping;
- guardrails: what must not break, flag or rollback, success threshold and kill date if
  experimental, and which irreversible actions wait for the user's approval;
- definition of done as objective evidence (tests, screenshots, benchmarks, telemetry),
  kept as a checklist the agent updates;
- persistence: do not end on a summary that announces the next step, an offer to wait, or
  a milestone report; work through ordinary errors; stop when no step can advance without
  the user's input or a blocker is deliberate;
- the wall: after working through ordinary obstacles, if a part can pass only by
  weakening, skipping, editing or re-baselining a check, or by hard-coding results, leave
  it unshipped, log it to `IMPOSSIBLE.md` with its cause (underspecified, missing check or
  model ceiling), and continue with the rest;
- final report: each done criterion with its evidence, every change outside the goal, and
  what remains.

Then offer in one line to run it, starting with the missing checks, or to adjust the rung
or constraints first. Run it only after the user confirms, under the run rules of
`SKILL.md`.
