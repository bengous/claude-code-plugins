import { expect, test } from "bun:test";

import { decide, stopHolds, type ApiIssueEvent, type ApiPull } from "./arm-auto-merge.ts";
import { isOwners, type ApiDecisionComment } from "./owner-decision.ts";
import { closedByOwner, commentedByOwner, released, type ApiEvent } from "./report-hold.ts";

/**
 * The identity the owner's agents write under, as GitHub reports it: its own bot login, and its App behind each write.
 * None of its moves is the owner's, whatever the move.
 */
const OWNER = "bengous";

const AGENT = { login: "bengous-local-agents[bot]" } as const;

const APP = { slug: "bengous-local-agents" } as const;

const STOPPED: ApiIssueEvent = {
  event: "labeled",
  created_at: "2026-12-06T10:00:00Z",
  label: { name: "needs-human" },
};

const agentComment = {
  created_at: "2026-12-06T11:00:00Z",
  user: AGENT,
  performed_via_github_app: APP,
};

test("the agents' comment restarts no pull request the factory stopped", () => {
  expect(stopHolds([STOPPED], [agentComment], OWNER)).toBe(true);
  expect(
    stopHolds(
      [STOPPED],
      [{ ...agentComment, user: { login: OWNER }, performed_via_github_app: null }],
      OWNER,
    ),
  ).toBe(false);
});

test("the agents' comment decides no brief", () => {
  const comment: ApiDecisionComment = {
    ...agentComment,
    id: 1,
    html_url: "https://github.com/bengous/claude-code-plugins/issues/9#issuecomment-1",
    issue_url: "https://api.github.com/repos/bengous/claude-code-plugins/issues/9",
    body: "ok",
  };

  expect(isOwners(comment, OWNER)).toBe(false);
});

test("the agents' merge-report, close or comment releases and closes no report", () => {
  const add: ApiEvent = {
    event: "labeled",
    created_at: "2026-12-06T11:00:00Z",
    actor: AGENT,
    label: { name: "merge-report" },
    performed_via_github_app: APP,
  };

  const closed: ApiEvent = {
    event: "closed",
    created_at: "2026-12-06T12:00:00Z",
    actor: AGENT,
    performed_via_github_app: APP,
  };

  expect(released([add], OWNER)).toBe(false);
  expect(closedByOwner([closed], OWNER)).toBe(false);
  expect(commentedByOwner([agentComment], [], OWNER)).toBe(false);
});

test("the agents' pull request is armed like the owner's", () => {
  const pull: ApiPull = {
    node_id: "PR_1",
    state: "open",
    draft: false,
    user: AGENT,
    labels: [],
    head: { ref: "fix/thing", repo: { full_name: "bengous/claude-code-plugins" } },
    auto_merge: null,
  };

  expect(decide(pull, "bengous/claude-code-plugins")).toEqual(
    decide({ ...pull, user: { login: OWNER } }, "bengous/claude-code-plugins"),
  );
});
