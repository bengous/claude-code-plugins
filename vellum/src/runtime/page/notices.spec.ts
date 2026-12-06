/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- the workspaces here are branded values (Version, WipDir, FinalDir) written as literals: the brand is the parser's to grant, and nothing here parses. */
import { describe, expect, test } from "bun:test";

import type { PlanWorkspace, WorkflowView } from "../protocol.ts";
import { decisionsOf, NEW_LINK_HINT_MS, noticesOf, staleEditor, statusOf } from "./notices.ts";

const WIP = "plans/2026-09-15/wip-4c2a9d93/" as never;

const drafting: PlanWorkspace = { kind: "drafting", dir: WIP, batches: 0 };

const inReview: PlanWorkspace = {
  kind: "inReview",
  dir: WIP,
  version: 1 as never,
  batches: 0,
  finalizeError: null,
};

const approved: PlanWorkspace = {
  kind: "approved",
  dir: "plans/2026-09-15/offline-sync/" as never,
  version: 1 as never,
  notes: false,
};

const noop = (): void => {};

const quiet = {
  workspace: inReview,
  connection: "up" as const,
  downSince: null,
  editing: null,
  failures: [],
  editWaits: null,
  undo: null,
  retry: noop,
};

function keys(input: Parameters<typeof noticesOf>[0]): string[] {
  return noticesOf(input).map((notice) => notice.key);
}

function text(input: Parameters<typeof noticesOf>[0], key: string): string {
  const notice = noticesOf(input).find((candidate) => candidate.key === key);

  if (notice === undefined) throw new Error(`no notice ${key}`);

  return notice.text.map((part) => (part instanceof Object ? `\`${part.code}\`` : part)).join("");
}

describe("noticesOf", () => {
  test("a quiet review under review has no notice", () => {
    expect(keys(quiet)).toEqual([]);
  });

  test("the connection lost comes first, and names the new link past the hint's delay", () => {
    const down = { ...quiet, connection: "down" as const, downSince: 0 };

    expect(keys({ ...down, failures: [{ op: "decision", text: "x" }] })).toEqual([
      "connection",
      "failure:decision",
    ]);
    expect(text(down, "connection")).not.toContain("/vellum:start");
    expect(text({ ...down, downSince: NEW_LINK_HINT_MS }, "connection")).toContain(
      "`/vellum:start`",
    );
  });

  test("while the connection is down the draft's failure is folded into the connection's", () => {
    const down = { ...quiet, connection: "down" as const, downSince: 0 };

    expect(keys({ ...down, failures: [{ op: "draft", text: "x" }] })).toEqual(["connection"]);
    expect(text(down, "connection")).toContain("kept in this tab");
  });

  test("a failure is one notice per operation, an alert in the words it was given", () => {
    const failed = {
      ...quiet,
      failures: [{ op: "load" as const, text: "mockup.html could not be loaded." }],
    };

    expect(noticesOf(failed)).toEqual([
      { key: "failure:load", kind: "err", text: ["mockup.html could not be loaded."] },
    ]);
  });

  test("a failure that offers a way on carries it as its notice's one button", () => {
    const record = { label: "Record, then approve", run: noop };
    const reason = "plan.md changed since v1: record it before approving";
    const failures = [{ op: "decision" as const, text: reason, action: record }];

    expect(noticesOf({ ...quiet, failures })).toEqual([
      { key: "failure:decision", kind: "err", text: [reason], action: record },
    ]);
  });

  test("the stale editor derives from the editor and the version, and says which case", () => {
    const editing = { version: 1 as never };

    expect(keys({ ...quiet, editing })).toEqual([]);

    const moved = { ...quiet, editing, workspace: { ...inReview, version: 2 as never } };

    expect(text(moved, "stale-editor")).toBe(
      "v2 arrived while you were editing v1. Copy what you need, then Cancel.",
    );
    expect(text({ ...quiet, editing, workspace: approved }, "stale-editor")).toBe(
      "v1 is no longer under review. Copy what you need, then Cancel.",
    );
    expect(keys({ ...quiet, editing, workspace: drafting })).toEqual([]);
  });

  test("a held review draws no notice: the pill carries the reason", () => {
    // @ts-expect-error -- the core's notices take no hold: the pill and the holder's own notice say it.
    expect(keys({ ...quiet, held: "grill 1 is open" })).toEqual([]);
  });

  test("the workspace's own notice: a failed rename retries, an approval names the folder", () => {
    const failed = { ...inReview, finalizeError: "EACCES" };
    const [notice] = noticesOf({ ...quiet, workspace: failed });

    expect(notice).toMatchObject({
      key: "finalize",
      kind: "err",
      action: { label: "Retry approval", run: noop },
    });
    expect(text({ ...quiet, workspace: failed }, "finalize")).toContain("EACCES");
    expect(text({ ...quiet, workspace: approved }, "workspace")).toBe(
      "Plan approved: the folder is now `plans/2026-09-15/offline-sync/`",
    );
  });

  test("a failed rename carries no Retry approval while the editor is open", () => {
    const failed = { ...inReview, finalizeError: "EACCES" };
    const editing = { ...quiet, workspace: failed, editing: { version: 1 as never } };
    const [notice] = noticesOf(editing);

    expect(notice?.key).toBe("finalize");
    expect(notice?.action).toBeUndefined();
  });

  test.each([drafting, inReview])(
    "on $kind a batch sent is said until the next version arrives, and the page takes comments",
    (workspace) => {
      expect(keys({ ...quiet, workspace })).toEqual([]);
      expect(noticesOf({ ...quiet, workspace: { ...workspace, batches: 1 } })).toEqual([
        {
          key: "workspace",
          kind: "sent",
          text: ["Sent to Claude: it revises ", { code: "plan.md" }, " and goes on."],
        },
      ]);
    },
  );

  test("an undo is the last notice, with its action", () => {
    const undo = { label: "Undo", run: noop };
    const failed = { ...quiet, failures: [{ op: "decision" as const, text: "x" }], undo };

    expect(keys(failed)).toEqual(["failure:decision", "undo"]);
    expect(noticesOf(failed).at(-1)?.action).toBe(undo);
  });
});

describe("statusOf", () => {
  const HOLD = "grill 1 is open";

  const underGrill: WorkflowView = {
    planText: "pending",
    held: HOLD,
    regions: [
      {
        id: "grill",
        state: "open",
        holds: HOLD,
        wait: null,
        line: "grill 1: open · holds: grill 1 is open · question: none",
      },
    ],
    refused: [
      {
        event: "record",
        input: { unchanged: "keep" },
        effect: "refuse",
        reason: `${HOLD}: plan.md waits; you are told when it ends`,
      },
      { event: "answerProposal", input: { id: "" }, effect: "refuse", reason: HOLD },
      { event: "approve", input: {}, effect: "confirm", reason: `The review is held: ${HOLD}.` },
    ],
    pill: { text: `Held · ${HOLD} · plan.md waits`, tone: "neutral" },
  };

  test("the pill lists what is refused now", () => {
    expect(statusOf(inReview, underGrill)).toEqual({
      text: `Held · ${HOLD} · plan.md waits`,
      tone: "neutral",
      refused: [
        {
          what: "Record",
          effect: "Refused",
          reason: `${HOLD}: plan.md waits; you are told when it ends`,
        },
        { what: "Answer proposal", effect: "Refused", reason: HOLD },
        { what: "Approve", effect: "Asks to confirm", reason: `The review is held: ${HOLD}.` },
      ],
    });
  });

  test.each([
    [drafting, "Held · grill 1 is open · plan.md waits", "neutral"],
    [{ ...drafting, batches: 2 }, "Drafting · 2 sent", "neutral"],
    [{ ...inReview, batches: 2 }, "In review · 2 sent", "neutral"],
    [{ ...inReview, finalizeError: "EACCES" }, "Approval failed", "err"],
  ] as const)(
    "on %o the pill reads the server's %s, a hold in drafting too",
    (workspace, words, tone) => {
      const pill = { text: words, tone };

      expect(statusOf(workspace, { ...underGrill, pill })).toMatchObject(pill);
    },
  );

  test("an approved page opens no list: the bar draws no button there", () => {
    const pill = { text: "Approved", tone: "ok" } as const;

    expect(statusOf(approved, { ...underGrill, pill })).toEqual({ ...pill, refused: [] });
  });
});

describe("staleEditor", () => {
  test("no editor, or the version it opened on still under review, is not stale", () => {
    expect(staleEditor(null, inReview)).toBeNull();
    expect(staleEditor({ version: 1 as never }, inReview)).toBeNull();
    expect(staleEditor({ version: 1 as never }, null)).toBeNull();
  });
});

describe("decisionsOf", () => {
  const live = {
    workspace: inReview,
    connection: "up" as const,
    editing: false,
    sending: false,
    count: 1,
    unanswered: 0,
    more: false,
    strayTyped: 0,
  };

  test("under review with a comment, everything is live", () => {
    expect(decisionsOf(live)).toEqual({
      approve: { disabled: false, title: null },
      notes: { disabled: false, title: null },
      send: { disabled: false, title: null },
    });
  });

  test("the connection lost greys all three, and says so", () => {
    const { approve, notes, send } = decisionsOf({ ...live, connection: "down" });

    expect([approve, notes, send].every((button) => button.disabled)).toBe(true);
    expect(approve.title).toMatch(/connection/iu);
    expect(send.title).toBe(approve.title);
  });

  test("an open editor greys all three, naming Done", () => {
    expect(decisionsOf({ ...live, editing: true }).approve.title).toMatch(/Done/u);
  });

  test("a Send in flight greys Send, and leaves the approval", () => {
    const { approve, send } = decisionsOf({ ...live, sending: true });

    expect(approve.disabled).toBe(false);
    expect(send).toEqual({ disabled: true, title: "Sending" });
  });

  test("a hold greys nothing: a Send goes while a grill is open", () => {
    // @ts-expect-error -- Send takes no hold: holds refuse Claude's versions, never a Send.
    expect(decisionsOf({ ...live, held: "grill 1 is open" }).send.disabled).toBe(false);
  });

  test("nothing to send greys Send, and names what to do, the typed text included", () => {
    expect(decisionsOf({ ...live, count: 0 }).send.title).toMatch(/comment/iu);
    expect(decisionsOf({ ...live, count: 0, strayTyped: 1 }).send.title).toMatch(/Add comment/u);
  });

  test("a question left unanswered, or a note, is something to send", () => {
    expect(decisionsOf({ ...live, count: 0, unanswered: 2 }).send.disabled).toBe(false);
    expect(decisionsOf({ ...live, count: 0, more: true }).send.disabled).toBe(false);
  });

  test("a failed rename leaves Retry approval as the one approve", () => {
    const { approve, notes } = decisionsOf({
      ...live,
      workspace: { ...inReview, finalizeError: "EACCES" },
    });

    expect(approve.disabled).toBe(true);
    expect(approve.title).toMatch(/Retry/u);
    expect(notes.disabled).toBe(true);
  });

  test("approved, or before the first load, nothing is live", () => {
    expect(decisionsOf({ ...live, workspace: approved }).send.disabled).toBe(true);
    expect(decisionsOf({ ...live, workspace: null }).send.disabled).toBe(true);
  });
});
