import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EMPTY_TYPED } from "../../review/review.ts";
import { readPlugin, startServer } from "../../runtime/server/http/serve.ts";
import type { Started } from "../../runtime/server/http/serve.ts";
import { Queue } from "../../runtime/server/queue.ts";
import { serverExtension } from "../../runtime/server/slice.ts";
import { serverExtensions } from "../../runtime/server/slices.ts";
import { parseWipDir } from "../../workshop/paths.ts";
import type { BodyOf, PostOf } from "../../workshop/plugs.ts";
import { held } from "../../workshop/workflow.ts";
import type { Closed, Requested, AgentReviewPlugs, ReviewState } from "./contract.ts";
import { server } from "./server.ts";

const plugin = await readPlugin();

type Routes = AgentReviewPlugs["server"];

/** The body each `POST /api/x/agent-review/<name>` takes, by route name. */
type ReviewPosts = {
  readonly [Route in PostOf<Routes> as Route extends `POST ${infer Name}` ? Name : never]: BodyOf<
    Routes,
    Route
  >;
};

const WIP = "plans/2026-09-25/wip-c95eaf71/";

const OPUS = "claude-opus-5-5";

const VERDICT = "## Plan review\n\nStatus: Approved\n\nVerdict: right - one slice per concern";

const HELD = "plan review 1 of v1 is running";

const EDITED = "# Plan\n\n## Decisions\n\n1. One, edited.\n";

/** A proposal of `step`'s, whose grill holds the review once picked; the plan step is done once plan.md exists. */
const GRILL = { kind: "grill", subject: "auth", choices: ["Sessions"] } as const;

const PROPOSAL = {
  reason: "An open choice.",
  moves: [GRILL, { kind: "mockup", screen: "login" }],
  recommended: 0,
};

const running: Started[] = [];

type Reviewing = {
  readonly dir: string;
  /** Any route under `/api/`, a POST of the JSON `body` when it is given. */
  readonly api: (path: string, body?: string) => Promise<Response>;
  readonly post: <Name extends keyof ReviewPosts>(
    name: Name,
    body: ReviewPosts[Name],
  ) => Promise<Response>;
  readonly state: () => Promise<ReviewState>;
  /** `POST request` on `version`, answered with the number the run took. */
  readonly request: (version?: number) => Promise<number>;
  /** A run asked, then launched as the hooks module does, on `version`. */
  readonly launch: (version?: number, model?: string) => Promise<number>;
  /** `POST /api/gate`: `plan.md` recorded as the next version. */
  readonly gate: () => Promise<Response>;
  /** The approval, the hold of a run under way confirmed (P4). */
  readonly approve: () => Promise<Response>;
  /** The files of the working directory's `reviews/`, sorted. */
  readonly reviews: () => readonly string[];
  readonly read: (name: string) => string;
  /** The server on the same directory, stopped and started again. */
  readonly restart: () => Promise<Reviewing>;
};

async function serving(dir: string): Promise<Reviewing> {
  const workdir = parseWipDir(WIP);

  if (!workdir.ok) throw new Error(workdir.error);
  const started = await startServer({ project: dir, workdir: workdir.value, port: 0, plugin });
  running.push(started);
  const headers = { "x-vellum-token": started.token, "content-type": "application/json" };
  const base = `http://127.0.0.1:${started.server.port}/api/`;

  const api: Reviewing["api"] = (path, body) =>
    body === undefined
      ? fetch(`${base}${path}`, { headers })
      : fetch(`${base}${path}`, { method: "POST", headers, body });

  const post: Reviewing["post"] = (name, body) =>
    api(`x/agent-review/${name}`, JSON.stringify(body));

  const request = async (version = 1): Promise<number> => {
    const response = await post("request", { version });

    if (!response.ok) throw new Error(`request answered ${response.status}`);

    // SAFETY: the server's own `Requested`, serialized by `Response.json` from the server half.
    return ((await response.json()) as Requested).seq;
  };

  const reviewsDir = join(dir, WIP, "reviews");

  return {
    dir,
    api,
    post,
    // SAFETY: the server's own `ReviewState`, serialized by `Response.json` from the server half.
    state: async () => (await (await api("x/agent-review/state")).json()) as ReviewState,
    request,
    launch: async (version = 1, model = OPUS) => {
      const seq = await request(version);
      await post("launched", { seq, agentId: `agent-${seq}`, model });

      return seq;
    },
    gate: () => api("gate", "{}"),
    approve: () =>
      api("decision", JSON.stringify({ kind: "approve", edit: null, notes: "", confirmed: HELD })),
    reviews: () => (existsSync(reviewsDir) ? readdirSync(reviewsDir).toSorted() : []),
    read: (name) => readFileSync(join(reviewsDir, name), "utf8"),
    restart: async () => {
      started.stop();

      return await serving(dir);
    },
  };
}

/** A server on a fresh working directory whose `plan.md` is recorded as v1. */
async function reviewing(): Promise<Reviewing> {
  const dir = mkdtempSync(join(tmpdir(), "vellum-review-"));
  mkdirSync(join(dir, WIP), { recursive: true });
  writeFileSync(join(dir, WIP, "plan.md"), "# Plan\n\n## Decisions\n\n1. One.\n");
  const served = await serving(dir);
  await served.gate();

  return served;
}

afterEach(() => {
  for (const started of running.splice(0)) started.stop();
});

describe("a review asked from the page", () => {
  test("takes a number and waits to be launched", async () => {
    const { request, state } = await reviewing();

    expect(await request(1)).toBe(1);
    expect(await state()).toEqual({
      run: { kind: "requested", seq: 1, version: 1 },
      failed: null,
      stopping: [],
    });
  });

  test("is refused while drafting, on another version, and while a run is under way", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-review-"));
    const drafting = await serving(dir);

    expect((await drafting.post("request", { version: 1 })).status).toBe(409);

    const { post, request } = await reviewing();

    expect((await post("request", { version: 2 })).status).toBe(409);

    await request(1);

    expect((await post("request", { version: 1 })).status).toBe(409);
  });

  test("that is not one is a bad request", async () => {
    const { post, state } = await reviewing();

    expect((await post("request", { version: 0 })).status).toBe(400);
    expect((await state()).run).toBeNull();
  });
});

describe("a run launched", () => {
  test("runs under its agent and model", async () => {
    const { launch, state } = await reviewing();
    await launch(1, OPUS);

    expect((await state()).run).toEqual({
      kind: "running",
      seq: 1,
      version: 1,
      agentId: "agent-1",
      model: OPUS,
    });
  });

  test("launched or ended under another number is refused and changes nothing", async () => {
    const { post, request, state } = await reviewing();
    const seq = await request(1);
    const before = await state();

    expect((await post("launched", { seq: seq + 1, agentId: "a", model: OPUS })).status).toBe(409);
    expect(
      (await post("ended", { seq: seq + 1, outcome: { kind: "failed", why: "error" } })).status,
    ).toBe(409);
    expect(await state()).toEqual(before);
  });

  test("a launch refused ends the run as failed, with no model", async () => {
    const { post, request, state } = await reviewing();
    const seq = await request(1);
    await post("ended", { seq, outcome: { kind: "failed", why: "no such agent" } });

    expect(await state()).toEqual({
      run: null,
      failed: { seq, version: 1, model: null, why: "no such agent" },
      stopping: [],
    });
  });

  test("a run that ends without a verdict leaves the failure and no file", async () => {
    const { post, launch, state, reviews } = await reviewing();
    const seq = await launch(1, OPUS);
    await post("ended", { seq, outcome: { kind: "failed", why: "aborted" } });

    expect(await state()).toEqual({
      run: null,
      failed: { seq, version: 1, model: OPUS, why: "aborted" },
      stopping: [],
    });
    expect(reviews()).toEqual([]);
  });

  test("the next request clears the last failure", async () => {
    const { post, request, state } = await reviewing();
    const seq = await request(1);
    await post("ended", { seq, outcome: { kind: "failed", why: "error" } });
    await request(1);

    expect((await state()).failed).toBeNull();
  });
});

describe("the verdict", () => {
  test("is written under the version and the model, the agent's text under vellum's header", async () => {
    const { post, launch, state, reviews, read } = await reviewing();
    const seq = await launch(1, OPUS);

    expect((await post("ended", { seq, outcome: { kind: "answer", text: VERDICT } })).status).toBe(
      204,
    );
    expect(reviews()).toEqual(["v1-claude-opus-5-5.md"]);
    expect(read("v1-claude-opus-5-5.md")).toMatch(
      /^# Plan review · v1\n\n`vellum:plan-reviewer` · `claude-opus-5-5` · \d\d:\d\d\n\n## Plan review\n\nStatus: Approved\n\nVerdict: right - one slice per concern\n$/u,
    );
    expect(await state()).toEqual({ run: null, failed: null, stopping: [] });
  });

  test("a second review by the same model on the same version writes -2 and leaves the first", async () => {
    const { post, launch, reviews, read } = await reviewing();
    const first = await launch(1, OPUS);
    await post("ended", { seq: first, outcome: { kind: "answer", text: "first" } });
    const kept = read("v1-claude-opus-5-5.md");
    const second = await launch(1, OPUS);
    await post("ended", { seq: second, outcome: { kind: "answer", text: "second" } });

    expect(reviews()).toEqual(["v1-claude-opus-5-5-2.md", "v1-claude-opus-5-5.md"]);
    expect(read("v1-claude-opus-5-5.md")).toBe(kept);
    expect(read("v1-claude-opus-5-5-2.md")).toEndWith("\n\nsecond\n");
  });

  test("a model id with a bracket is named without it", async () => {
    const { post, launch, reviews } = await reviewing();
    const seq = await launch(1, "claude-opus-5-5[1m]");
    await post("ended", { seq, outcome: { kind: "answer", text: "ok" } });

    expect(reviews()).toEqual(["v1-claude-opus-5-51m.md"]);
  });

  test("an empty answer is a bad request, and the run goes on", async () => {
    const { post, launch, state } = await reviewing();
    const seq = await launch(1, OPUS);

    expect((await post("ended", { seq, outcome: { kind: "answer", text: " \n" } })).status).toBe(
      400,
    );
    expect((await state()).run?.kind).toBe("running");
  });

  test("an answer to a run never launched is refused", async () => {
    const { post, request, reviews } = await reviewing();
    const seq = await request(1);

    expect((await post("ended", { seq, outcome: { kind: "answer", text: "x" } })).status).toBe(409);
    expect(reviews()).toEqual([]);
  });
});

describe("a run given up", () => {
  test("forgotten from the page: its late answer is refused and writes nothing", async () => {
    const { post, launch, state, reviews } = await reviewing();
    const seq = await launch(1, OPUS);

    expect((await post("forget", { seq })).status).toBe(204);
    expect(await state()).toEqual({
      run: null,
      failed: null,
      stopping: [{ seq, agentId: "agent-1" }],
    });
    expect((await post("ended", { seq, outcome: { kind: "answer", text: "x" } })).status).toBe(409);
    expect(reviews()).toEqual([]);
  });

  test("closed by /vellum:stop: its late answer is refused and writes nothing", async () => {
    const { post, launch, state, reviews } = await reviewing();
    const seq = await launch(1, OPUS);

    const closed = await post("close", {});

    expect(closed.status).toBe(200);
    // SAFETY: the server's own `Closed`, serialized by `Response.json` from the server half.
    expect((await closed.json()) as Closed).toEqual({ stopping: [{ seq, agentId: "agent-1" }] });
    expect((await state()).run).toBeNull();
    expect((await post("ended", { seq, outcome: { kind: "answer", text: "x" } })).status).toBe(409);
    expect(reviews()).toEqual([]);
  });

  test("dropped by the approval: its late answer is refused and writes nothing", async () => {
    const { post, launch, approve, state } = await reviewing();
    const seq = await launch(1, OPUS);

    expect((await approve()).status).toBe(200);
    expect(await state()).toMatchObject({ run: null, stopping: [{ seq, agentId: "agent-1" }] });
    expect((await post("ended", { seq, outcome: { kind: "answer", text: "x" } })).status).toBe(409);
  });

  test("forget under another number is refused", async () => {
    const { post, request } = await reviewing();
    const seq = await request(1);

    expect((await post("forget", { seq: seq + 1 })).status).toBe(409);
  });
});

describe("what the server keeps", () => {
  test("a restarted server knows the run and the numbers it gave", async () => {
    const { launch, restart } = await reviewing();
    await launch(1, OPUS);
    const again = await restart();

    expect((await again.state()).run?.kind).toBe("running");
    expect((await again.post("forget", { seq: 1 })).status).toBe(204);
    expect(await again.request(1)).toBe(2);
  });

  test("no route writes the reviewer's draft", async () => {
    const { dir, post, launch } = await reviewing();
    const draft = join(dir, WIP, ".review/draft.json");
    writeFileSync(draft, '{"annotations":[],"edit":null}');
    const seq = await launch(1, OPUS);
    await post("ended", { seq, outcome: { kind: "answer", text: "x" } });
    const other = await launch(1, OPUS);
    await post("forget", { seq: other });
    await post("close", {});

    expect(readFileSync(draft, "utf8")).toBe('{"annotations":[],"edit":null}');
  });

  test("a read of the state waits for a write under way", async () => {
    const { dir } = await reviewing();
    const workdir = parseWipDir(WIP);

    if (!workdir.ok) throw new Error(workdir.error);

    const review = new Queue({
      project: dir,
      workdir: workdir.value,
      extensions: serverExtensions,
    });

    const write = Promise.withResolvers<void>();

    void review.context.inOrder(() => write.promise);
    const state = serverExtension(server).routes?.(review.context)["GET state"];
    const read = state?.(new Request("http://127.0.0.1/"));

    expect(await Promise.race([read, Bun.sleep(100).then(() => "waited")])).toBe("waited");

    write.resolve();

    expect((await read)?.status).toBe(200);
  });
});

describe("a run holds the review", () => {
  test("from its request to its end: no version of Claude's is recorded, and no step proposed", async () => {
    const { dir, api, post, request, gate } = await reviewing();
    const seq = await request(1);
    writeFileSync(join(dir, WIP, "plan.md"), EDITED);

    const refusal = { error: `${HELD}: plan.md waits; you are told when it ends` };

    expect(await (await gate()).json()).toEqual(refusal);

    await post("launched", { seq, agentId: "agent-1", model: OPUS });

    expect(await (await gate()).json()).toEqual(refusal);
    expect(await (await api("x/proposal/propose", JSON.stringify(PROPOSAL))).json()).toEqual({
      error: `${HELD}: no step is proposed until it ends`,
    });
    expect(existsSync(join(dir, WIP, ".review/v2.md"))).toBe(false);

    await post("ended", { seq, outcome: { kind: "answer", text: VERDICT } });

    expect((await gate()).status).toBe(200);
    expect(existsSync(join(dir, WIP, ".review/v2.md"))).toBe(true);
  });

  test("a Send with an edit leaves the edit in the draft, writes no version, and sends the comments", async () => {
    const { dir, api, launch } = await reviewing();
    await launch(1, OPUS);

    const comment = {
      id: "c1",
      doc: `${WIP}notes.md`,
      anchor: { kind: "global" },
      mark: { kind: "comment", body: "Say why." },
    };

    const edit = { version: 1, text: EDITED };
    const draft = { annotations: [comment], edit, choices: {}, typed: EMPTY_TYPED };
    writeFileSync(join(dir, WIP, ".review/draft.json"), JSON.stringify(draft));

    const sent = await api(
      "send",
      JSON.stringify({
        annotations: ["c1"],
        edit: 1,
        choices: [],
        parts: true,
        takeDefaults: [],
      }),
    );

    expect(await sent.json()).toEqual({
      file: `${WIP}.review/v1.feedback-1.md`,
      seq: 1,
      editKept: { reason: HELD, annotations: [] },
    });
    expect(existsSync(join(dir, WIP, ".review/v2.md"))).toBe(false);
    expect(readFileSync(join(dir, WIP, ".review/v1.feedback-1.md"), "utf8")).toContain("Say why.");
    expect(JSON.parse(readFileSync(join(dir, WIP, ".review/draft.json"), "utf8"))).toMatchObject({
      annotations: [],
      edit,
    });
  });

  test("an open grill refuses a review: one hold at a time", async () => {
    const { api, post } = await reviewing();
    const proposed = await api("x/proposal/propose", JSON.stringify(PROPOSAL));
    // SAFETY: the step server's own `Proposed`, serialized by `Response.json` from its server half.
    const { id } = (await proposed.json()) as { readonly id: string };
    await api("x/proposal/answer", JSON.stringify({ id, answer: { kind: "move", move: GRILL } }));
    const refused = await post("request", { version: 1 });

    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "grill 1 is open" });
  });

  test("holds nothing once its directory is gone", async () => {
    const { dir } = await reviewing();
    const workdir = parseWipDir(WIP);

    if (!workdir.ok) throw new Error(workdir.error);

    const review = new Queue({
      project: dir,
      workdir: workdir.value,
      extensions: serverExtensions,
    });

    rmSync(join(dir, WIP), { recursive: true });

    expect(held(await review.context.workflow())).toBeNull();
  });
});

describe("the agents to stop", () => {
  test("a forgotten run's agent stays listed through a new request, until its stop is confirmed", async () => {
    const { post, launch, request, state } = await reviewing();
    const seq = await launch(1, OPUS);
    await post("forget", { seq });
    await request(1);

    expect((await state()).stopping).toEqual([{ seq, agentId: "agent-1" }]);
    expect((await post("stopped", { seq })).status).toBe(204);
    expect((await state()).stopping).toEqual([]);
    expect((await post("stopped", { seq })).status).toBe(409);
  });

  test("a run forgotten before its launch leaves no agent to stop", async () => {
    const { post, request, state } = await reviewing();
    const seq = await request(1);
    await post("forget", { seq });

    expect(await state()).toMatchObject({ stopping: [] });
  });

  test("the approval gives up the run's agent: the mode closes", async () => {
    const { launch, approve, state } = await reviewing();
    const seq = await launch(1, OPUS);
    await approve();

    expect(await state()).toMatchObject({ stopping: [{ seq, agentId: "agent-1" }] });
  });

  test("once approved, a close is refused and still answers the agent to stop (F7)", async () => {
    const { launch, approve, post } = await reviewing();
    const seq = await launch(1, OPUS);
    await approve();
    const closed = await post("close", {});

    // SAFETY: the server's own `Closed`, serialized by `Response.json` from the server half.
    expect((await closed.json()) as Closed).toEqual({ stopping: [{ seq, agentId: "agent-1" }] });
  });
});

describe("the notice (A5)", () => {
  test("a run that ends with plan.md changed tells Claude once, without a verdict", async () => {
    const { dir, api, post, launch } = await reviewing();
    const seq = await launch(1, OPUS);
    writeFileSync(join(dir, WIP, "plan.md"), EDITED);
    await post("ended", { seq, outcome: { kind: "failed", why: "aborted" } });

    expect(await (await api("channel?after=0")).json()).toEqual([
      {
        seq: 1,
        entry: {
          kind: "text",
          from: "core",
          text: `plan.md changed while plan review 1 of v1 was running, which ended without a verdict: check plan.md, then end your turn.`,
        },
      },
    ]);
  });

  test("a verdict with plan.md unchanged tells Claude nothing (P15)", async () => {
    const { api, post, launch } = await reviewing();
    const seq = await launch(1, OPUS);
    await post("ended", { seq, outcome: { kind: "answer", text: VERDICT } });

    expect(await (await api("channel?after=0")).json()).toEqual([]);
  });
});
