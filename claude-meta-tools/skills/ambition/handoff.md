# Write the prompt and stop

Write the prompt in one fenced block, as the user's instruction to an agent that has not
seen this conversation and does not know this skill's terms:

- the goal at the target rung, as the whole outcome, not a first safe slice; give the
  goal, guardrails and definition of done, not implementation steps, because scripted
  steps hold the agent to human pace;
- the user's answers from step 1, as their decisions; a question they could not settle, as an
  open point; an answer you assumed, as an assumption;
- first, the checks and sandboxes to build or confirm green before shipping;
- guardrails: what must not break, flag or rollback, success threshold and kill date if
  experimental, and which irreversible actions wait for the user's approval;
- definition of done as objective evidence (tests, screenshots, benchmarks, telemetry),
  kept as a checklist the agent updates;
- persistence, the wall and the final report, from the run rules of `SKILL.md`, written out
  in full because the agent cannot read them; the wall names the three causes of an
  `IMPOSSIBLE.md` entry.

Then offer in one line to run it, starting with the missing checks, or to adjust the rung
or constraints first. Run it only after the user confirms, under the run rules of
`SKILL.md`.
