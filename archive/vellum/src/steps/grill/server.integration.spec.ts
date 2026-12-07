import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ChannelLine, ReviewView } from "../../runtime/protocol.ts";
import { readPlugin, startServer } from "../../runtime/server/http/serve.ts";
import type { Started } from "../../runtime/server/http/serve.ts";
import { Queue } from "../../runtime/server/queue.ts";
import { serverExtension } from "../../runtime/server/slice.ts";
import { serverExtensions } from "../../runtime/server/slices.ts";
import { parseWipDir } from "../../workshop/paths.ts";
import type { BodyOf, PostOf } from "../../workshop/plugs.ts";
import type { GrillPlugs, Waited } from "./contract.ts";
import { server, toHtml } from "./server.ts";

const plugin = await readPlugin();

type Routes = GrillPlugs["server"];

/** The body each `POST /api/x/grill/<name>` takes, by route name. */
type GrillPosts = {
  readonly [Route in PostOf<Routes> as Route extends `POST ${infer Name}` ? Name : never]: BodyOf<
    Routes,
    Route
  >;
};

const WIP = "plans/2026-09-17/wip-c95eaf71/";

const NOTE = {
  id: "a",
  doc: `${WIP}plan.md`,
  anchor: { kind: "global" },
  mark: { kind: "comment", body: "no" },
};

const HELD = "grill 1 is open: plan.md waits; you are told when it ends";

const TYPED = { general: "", composer: {}, grill: {}, editor: null };

/** A Send as the bar asks it once the reviewer agreed to leave every open question to its recommendation. */
const EVERY_QUESTION = ["Q1", "Q2", "Q3", "Q4", "Q5"];

/** What the page's draft holds for a transcript, `grill-1.md` unless named, and the comments beside it. */
type Typing = {
  readonly answers?: Readonly<Record<string, string>>;
  readonly note?: string;
  readonly file?: string;
  readonly comments?: readonly (typeof NOTE)[];
};

/** What a Send names beyond the draft's comments, which it takes by default. */
type Asking = {
  readonly parts?: boolean;
  readonly takeDefaults?: readonly string[];
  readonly annotations?: readonly string[];
};

const running: Started[] = [];

type Grilling = {
  readonly dir: string;
  readonly get: (name: string) => Promise<Response>;
  /** `POST /api/gate`, then `POST /api/decision` with an approval: the two calls the core takes. */
  readonly gate: () => Promise<Response>;
  readonly approve: () => Promise<Response>;
  /** The draft as the page saves it, then `POST /api/send`: the defaults taken unless said otherwise. */
  readonly send: (typing?: Typing, request?: Asking) => Promise<Response>;
  /** The draft alone, as the page saves it before End grill. */
  readonly save: (typing: Typing) => Promise<Response>;
  /** Every entry of the channel. */
  readonly lines: () => Promise<readonly ChannelLine[]>;
  /** A core route, as the page calls it. */
  readonly core: (path: string, body: string, method?: "POST" | "PUT") => Promise<Response>;
  /** A grill of the reviewer's own, opened from the "Next step" window as `step` answers it. */
  readonly open: (subject: string) => Promise<Response>;
  readonly view: () => Promise<ReviewView>;
  /** What the channel told Claude of the grill, each text in order. */
  readonly told: () => Promise<readonly string[]>;
  readonly post: <Name extends keyof GrillPosts>(
    name: Name,
    body: GrillPosts[Name],
  ) => Promise<Response>;
};

/** A server on a fresh working directory, its grill routes behind the token. */
async function grilling(): Promise<Grilling> {
  const dir = mkdtempSync(join(tmpdir(), "vellum-grill-"));
  const workdir = parseWipDir(WIP);

  if (!workdir.ok) throw new Error(workdir.error);
  const started = await startServer({ project: dir, workdir: workdir.value, port: 0, plugin });
  running.push(started);
  const headers = { "x-vellum-token": started.token, "content-type": "application/json" };

  const url = (name: string): string =>
    `http://127.0.0.1:${started.server.port}/api/x/grill/${name}`;

  const core = (path: string, body: string, method: "POST" | "PUT" = "POST"): Promise<Response> =>
    fetch(`http://127.0.0.1:${started.server.port}/api/${path}`, { method, headers, body });

  const save = (typing: Typing): Promise<Response> => {
    const file = `${WIP}${typing.file ?? "grill-1.md"}`;
    const grill = { [file]: { answers: typing.answers ?? {}, note: typing.note ?? "" } };
    const draft = { annotations: typing.comments ?? [], edit: null, typed: { ...TYPED, grill } };

    return core("draft", JSON.stringify(draft), "PUT");
  };

  const lines = async (): Promise<readonly ChannelLine[]> => {
    const channel = await fetch(`http://127.0.0.1:${started.server.port}/api/channel?after=0`, {
      headers,
    });

    // SAFETY: the server's own `ChannelLine[]`, serialized by `Response.json` in routes.ts.
    return (await channel.json()) as readonly ChannelLine[];
  };

  return {
    dir,
    gate: () => core("gate", "{}"),
    // The grill's hold confirmed, as the page's Approve anyway does (P4); it names no other.
    approve: () =>
      core(
        "decision",
        JSON.stringify({ kind: "approve", edit: null, notes: "", confirmed: "grill 1 is open" }),
      ),
    send: async (typing = {}, request = {}) => {
      await save(typing);
      const annotations = (typing.comments ?? []).map(({ id }) => id);

      const asked = {
        annotations,
        edit: null,
        choices: [],
        parts: true,
        takeDefaults: EVERY_QUESTION,
        ...request,
      };

      return await core("send", JSON.stringify(asked));
    },
    save,
    core,
    open: (subject) => {
      const answer = { kind: "move", move: { kind: "grill", subject, choices: [] } };

      return core("x/proposal/answer", JSON.stringify({ id: null, answer }));
    },
    lines,
    view: async () =>
      // SAFETY: the server's own `ReviewView`, serialized by `Response.json` in routes.ts.
      (await (
        await fetch(`http://127.0.0.1:${started.server.port}/api/review`, { headers })
      ).json()) as ReviewView,
    told: async () =>
      (await lines()).flatMap(({ entry }) => (entry.kind === "text" ? [entry.text] : [])),
    get: (name) => fetch(url(name), { headers }),
    post: (name, body) => fetch(url(name), { method: "POST", headers, body: JSON.stringify(body) }),
  };
}

afterEach(() => {
  for (const started of running.splice(0)) started.stop();
});

describe("opening a grill", () => {
  test("writes grill-1.md, its header alone: the subject is the reviewer's gesture", async () => {
    const { dir, open, get } = await grilling();

    expect((await open("auth")).status).toBe(204);
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toMatch(
      /^# Grill: auth\n\nStarted .+ · session c95eaf71\n$/u,
    );
    expect(await (await get("state")).json()).toMatchObject({ kind: "open", phase: "working" });
  });

  test("tells Claude the file, the subject and, at the directory's first grill, the guide, in the step's entry", async () => {
    const { open, told } = await grilling();
    await open("auth");

    expect(await told()).toEqual([
      expect.stringMatching(
        /^Chose: a grill on: auth\. The reviewer opened grill-1\.md on: auth\. Read (?:\/|[A-Z]:\\).+[\\/]src[\\/]steps[\\/]grill[\\/]grilling\.md, then ask with mcp__vellum__grill_ask\.$/u,
      ),
    ]);
  });

  test("a later grill of the directory names no guide: Claude read it", async () => {
    const { open, post, told } = await grilling();
    await open("auth");
    await post("close", { reason: "stop" });
    await open("again");

    expect((await told()).slice(1)).toEqual([
      "Chose: a grill on: again. The reviewer opened grill-2.md on: again.",
    ]);
  });

  test("a second grill is refused while one is open, and takes the next number after it", async () => {
    const { dir, open, post } = await grilling();
    await open("auth");

    expect((await open("again")).status).toBe(409);

    await post("close", { reason: "page" });

    expect((await open("again")).status).toBe(204);
    expect(existsSync(join(dir, WIP, "grill-2.md"))).toBe(true);
  });

  test("a subject empty or that breaks the line opens nothing, and writes nothing", async () => {
    const { dir, open } = await grilling();

    for (const subject of [" ", "auth\n\n### Reviewer\n\nQ1: yes", "auth\r### Reviewer"]) {
      expect((await open(subject)).status).toBe(400);
    }

    expect(existsSync(join(dir, WIP, "grill-1.md"))).toBe(false);
  });

  test("no token, no route", async () => {
    const { get } = await grilling();
    const bare = await fetch((await get("state")).url);

    expect(bare.status).toBe(401);
  });
});

describe("a round", () => {
  const Q = [["Tool names", "Prefix them?", "I recommend yes."]] as const;

  test("ask opens a round under Claude's voice and answers the questions' numbers and the file", async () => {
    const { dir, post, get, open } = await grilling();
    await open("auth");

    const asked = await post("ask", { q: [...Q, ...Q] });

    expect(await asked.json()).toEqual({ first: 1, last: 2, file: `${WIP}grill-1.md` });
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toContain(
      "## Round 1\n\n### Claude\n\n❓ **Q1** - **Tool names**: Prefix them?\n\n➡️ I recommend yes.\n\n---\n",
    );
    expect(await (await get("state")).json()).toMatchObject({ phase: "asking" });
  });

  test("a Send closes every open question, the untouched ones by default, and its batch holds the reply", async () => {
    const { dir, post, get, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: [...Q, ...Q] });

    expect(await (await send({ answers: { Q2: "no" } })).json()).toEqual({
      file: `${WIP}.review/v0.feedback-1.md`,
      seq: 2,
      editKept: null,
    });
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toEndWith(
      "### Reviewer\n\nQ1: As recommended, by default.\n\nQ2: no\n",
    );
    expect(readFileSync(join(dir, WIP, ".review/v0.feedback-1.md"), "utf8")).toBe(
      "# Drafting feedback 1\n\n## Grill\n\n`grill-1.md`\n\nReviewer: Q2: no\n",
    );
    expect(await (await get("state")).json()).toMatchObject({ phase: "working" });
  });

  test("a Send that leaves a question unanswered is refused with the count, until it takes the defaults", async () => {
    const { dir, post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: [...Q, ...Q] });
    const refused = await send({ answers: { Q2: "no" } }, { takeDefaults: [] });

    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ reason: "unanswered", ids: ["Q1"] });
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).not.toContain("### Reviewer");
  });

  test("a question asked after the reviewer agreed to the defaults refuses the Send, every id named, and writes nothing", async () => {
    const { dir, post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    await post("ask", { q: [...Q, ...Q] });
    const refused = await send({}, { takeDefaults: ["Q1"] });

    expect(await refused.json()).toEqual({ reason: "unanswered", ids: ["Q1", "Q2", "Q3"] });
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).not.toContain("### Reviewer");
  });

  test("a Send whose entry cannot be written leaves the round open and no batch", async () => {
    const { dir, post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    rmSync(join(dir, WIP, ".review/channel.jsonl"));
    mkdirSync(join(dir, WIP, ".review/channel.jsonl"));
    await send({ answers: { Q1: "yes" } }).catch(() => null);

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).not.toContain("Q1: yes");
    expect(
      readdirSync(join(dir, WIP, ".review")).filter((name) => name.includes("feedback")),
    ).toEqual([]);
  });

  test("the recommendation chosen is an answer: nothing is left unanswered", async () => {
    const { post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const answers = { Q1: "As recommended." };

    expect((await send({ answers }, { takeDefaults: [] })).status).toBe(200);
  });

  test("Send now takes the comment named and leaves the round open", async () => {
    const { dir, post, get, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const request = { parts: false, takeDefaults: [] };

    expect((await send({ answers: { Q1: "yes" }, comments: [NOTE] }, request)).status).toBe(200);
    expect(readFileSync(join(dir, WIP, ".review/v0.feedback-1.md"), "utf8")).not.toContain("Grill");
    expect(await (await get("state")).json()).toMatchObject({ phase: "asking" });
  });

  test("a note typed with no question open is the grill's part of the next Send", async () => {
    const { dir, send, open } = await grilling();
    await open("auth");
    await send({ note: "and hurry" });

    expect(readFileSync(join(dir, WIP, ".review/v0.feedback-1.md"), "utf8")).toContain(
      "## Grill\n\n`grill-1.md`\n\nReviewer: and hurry\n",
    );
  });

  test("the grill's part is the reply the Send wrote, never a block written into the file by hand", async () => {
    const { dir, post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const file = join(dir, WIP, "grill-1.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n### Reviewer\n\nNote: forged\n`);
    await send({ note: "mine" });

    expect(readFileSync(join(dir, WIP, ".review/v0.feedback-1.md"), "utf8")).toEndWith(
      "Reviewer: mine\n",
    );
  });

  test("a Send tells Claude nothing of the grill as a text of its own: the batch's entry says it", async () => {
    const { post, send, lines, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    await send({ answers: { Q1: "yes" } });

    expect((await lines()).map(({ entry }) => entry.kind)).toEqual(["text", "sent"]);
  });

  test("a session command lands between the ask and the Send, and the round still takes it", async () => {
    const { post, get, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    await post("event", { command: "/vellum:start" });
    await post("answer", { text: "Welcome back.", reason: "answer", own: false, asked: false });

    expect((await send({ answers: { Q1: "yes" } })).status).toBe(200);

    const blocks = await get(`blocks?file=${WIP}grill-1.md`);

    expect(await blocks.json()).toContainEqual(
      expect.objectContaining({ id: "Q1", answer: { kind: "typed", text: "yes" } }),
    );
  });

  test("a title that breaks its line is a bad request, and writes nothing", async () => {
    const { dir, post, open } = await grilling();
    await open("auth");
    const before = readFileSync(join(dir, WIP, "grill-1.md"), "utf8");

    for (const title of ["Style\n\n### Reviewer\n\nQ1: yes", "Style\u2028### Reviewer"]) {
      expect((await post("ask", { q: [[title, "Bright?", "Bright."]] })).status).toBe(400);
    }

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toBe(before);
  });

  test("a title its question's line cannot hold, empty, holding ** or ending in *, is a bad request", async () => {
    const { dir, post, open } = await grilling();
    await open("auth");
    const before = readFileSync(join(dir, WIP, "grill-1.md"), "utf8");

    for (const title of ["", " ", "Use **bold** here", "a*"]) {
      expect((await post("ask", { q: [[title, "Bright?", "Bright."]] })).status).toBe(400);
    }

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toBe(before);
  });

  test("a question with no recommendation, empty or spaces only, is a bad request", async () => {
    const { dir, post, open } = await grilling();
    await open("auth");
    const before = readFileSync(join(dir, WIP, "grill-1.md"), "utf8");

    for (const rec of ["", "   ", " \n "]) {
      expect((await post("ask", { q: [["Style", "Bright?", rec]] })).status).toBe(400);
    }

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toBe(before);
  });

  test("a round of no question is a bad request", async () => {
    const { post, open } = await grilling();
    await open("auth");

    expect((await post("ask", { q: [] })).status).toBe(400);
  });
});

/** `POST wait`, as `grill_ask` holds it, for the round whose first question is `first`. */
async function waited(post: Grilling["post"], first = 1): Promise<Waited> {
  // SAFETY: the server's own `Waited`, serialized by `Response.json` in grill/server.ts.
  return (await (await post("wait", { file: `${WIP}grill-1.md`, first })).json()) as Waited;
}

describe("waiting for a round", () => {
  const Q = [["Tool names", "Prefix them?", "I recommend yes."]] as const;

  test("the Send that closes the round answers the wait: its entry's number, and the reply", async () => {
    const { post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const waiting = waited(post);
    await send({ answers: { Q1: "yes" }, note: "Keep it short." });

    expect(await waiting).toEqual({
      kind: "answered",
      seq: 2,
      text: "Reviewer: Keep it short.\n\nQ1: yes",
    });
  });

  test("a batch with comments beside the reply names the file to read", async () => {
    const { post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    await send({ answers: { Q1: "yes" }, comments: [NOTE] });

    expect(await waited(post)).toEqual({
      kind: "answered",
      seq: 2,
      text: `Reviewer: Q1: yes\n\nComments and choices: read ${WIP}.review/v0.feedback-1.md.`,
    });
  });

  test("Send now answers no wait; the Send that closes the round does", async () => {
    const { post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const waiting = waited(post);
    const request = { parts: false, takeDefaults: [] };
    await send({ comments: [NOTE] }, request);
    const early = await Promise.race([waiting, Bun.sleep(300).then(() => "still waiting")]);
    await send({});

    expect(early).toBe("still waiting");
    expect(await waiting).toMatchObject({ kind: "answered", seq: 3 });
  });

  test("a round End grill closed answers ended: its answers go to Claude as texts", async () => {
    const { post, open } = await grilling();
    await open("auth");
    await post("ask", { q: Q });
    const waiting = waited(post);
    await post("close", { reason: "page" });

    expect(await waiting).toEqual({ kind: "ended" });
  });

  test("a wait names a transcript and the number of a question, or is a bad request", async () => {
    const { post } = await grilling();

    // @ts-expect-error -- the round is named by its first question.
    expect((await post("wait", { file: `${WIP}grill-1.md` })).status).toBe(400);
    expect((await post("wait", { file: "/etc/passwd", first: 1 })).status).toBe(400);
  });
});

describe("what the transcript keeps", () => {
  test("Claude's text under the opening, a session command as an event, in the order they came", async () => {
    const { dir, post, open } = await grilling();
    await open("auth");

    await post("answer", { text: "Two facts first.", reason: "answer", own: true, asked: false });
    await post("event", { command: "/compact" });

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toEndWith(
      "### Claude\n\nTwo facts first.\n\n_(session: /compact)_\n",
    );
  });

  test("a round asked, Claude's text and a session command tell Claude nothing: none is news to it", async () => {
    const { post, told, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await post("answer", { text: "Asked.", reason: "answer", own: true, asked: true });
    await post("event", { command: "/compact" });

    expect(await told()).toHaveLength(1);
  });

  test("the asking turn's text goes with its round, before a reply sent meanwhile, and Claude is still working", async () => {
    const { dir, post, get, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await send({});
    await post("answer", { text: "Asked.", reason: "answer", own: true, asked: true });

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toEndWith(
      "---\n\nAsked.\n\n### Reviewer\n\nQ1: As recommended, by default.\n",
    );
    expect(await (await get("state")).json()).toMatchObject({ phase: "working" });
  });

  test("an asking turn that ends after End grill and a new Start writes nothing into the new grill", async () => {
    const { dir, post, send, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await post("close", { reason: "page" });
    await open("storage");
    await send({ note: "Start with the cache.", file: "grill-2.md" });
    const before = readFileSync(join(dir, WIP, "grill-2.md"), "utf8");
    await post("answer", { text: "Asked.", reason: "answer", own: false, asked: true });

    expect(readFileSync(join(dir, WIP, "grill-2.md"), "utf8")).toBe(before);
  });

  test("an answer that does not say whether its turn asked a round is refused", async () => {
    const { post, open } = await grilling();
    await open("auth");

    // @ts-expect-error -- `asked` is part of every answer: the route cannot place the text without it.
    expect((await post("answer", { text: "Asked.", reason: "answer", own: true })).status).toBe(
      400,
    );
  });

  test("with no grill open nothing is written", async () => {
    const { dir, post } = await grilling();

    expect((await post("event", { command: "/clear" })).status).toBe(204);
    expect(
      (await post("answer", { text: "hi", reason: "answer", own: true, asked: false })).status,
    ).toBe(204);
    expect(existsSync(join(dir, WIP, "grill-1.md"))).toBe(false);
  });
});

describe("closing a grill", () => {
  test("is journaled as the page's reviewer's, or as the engine's from `/vellum:stop`", async () => {
    const { dir, post, open } = await grilling();
    await open("auth");
    await post("close", { reason: "stop" });
    await open("auth");
    await post("close", { reason: "page" });

    const ends = readFileSync(join(dir, WIP, ".review/events.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.includes('"event":"endGrill"'))
      .map((line) => /"actor":"(\w+)"/u.exec(line)?.[1]);

    expect(ends).toEqual(["engine", "reviewer"]);
  });

  test("writes the footer with its reason, the state reads none, and Claude is told the file", async () => {
    const { dir, post, get, told, open } = await grilling();
    await open("auth");

    expect((await post("close", { reason: "page" })).status).toBe(204);
    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toMatch(/\nClosed .+ · page\n$/u);
    expect(await (await get("state")).json()).toEqual({ kind: "none" });
    expect((await told()).slice(1)).toEqual(["The reviewer ended grill-1.md."]);
  });

  test("a question still open takes the recommendation by default, above the footer, told before the end", async () => {
    const { dir, post, told, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await post("close", { reason: "page" });

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toMatch(
      /### Reviewer\n\nQ1: As recommended, by default\.\n\n---\n\nClosed .+ · page\n$/u,
    );
    expect((await told()).slice(1)).toEqual([
      "Reviewer: all open questions as recommended.",
      "The reviewer ended grill-1.md.",
    ]);
  });

  test("End grill takes the answers the draft holds for the round, and tells them before the end", async () => {
    const { dir, post, save, told, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await save({ answers: { Q1: "no" }, note: "Done." });
    await post("close", { reason: "page" });

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8")).toMatch(
      /### Reviewer\n\nQ1: no\n\nNote: Done\.\n\n---\n\nClosed .+ · page\n$/u,
    );
    expect((await told()).slice(1)).toEqual([
      "Reviewer: Done.\n\nQ1: no",
      "The reviewer ended grill-1.md.",
    ]);
  });

  test("End grill racing a Send writes the note once: the close reads the draft in its own step", async () => {
    const { dir, post, save, core, open } = await grilling();
    await open("auth");
    await save({ note: "N-note" });
    const asked = { annotations: [], edit: null, parts: true, takeDefaults: EVERY_QUESTION };
    await Promise.all([post("close", { reason: "page" }), core("send", JSON.stringify(asked))]);

    expect(readFileSync(join(dir, WIP, "grill-1.md"), "utf8").split("N-note")).toHaveLength(2);
  });

  test("an end the session caused itself tells Claude nothing", async () => {
    const { post, told, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Tool names", "Prefix them?", "I recommend yes."]] });
    await post("close", { reason: "stop" });

    expect(await told()).toHaveLength(1);
  });

  test("with none open it answers 204 and writes nothing", async () => {
    const { dir, post } = await grilling();

    expect((await post("close", { reason: "stop" })).status).toBe(204);
    expect(existsSync(join(dir, WIP, "grill-1.md"))).toBe(false);
  });
});

describe("an open grill holds the review", () => {
  test("a gate is refused with the reason, at the turn's end and from submit alike", async () => {
    const { dir, gate, view, open } = await grilling();
    writeFileSync(join(dir, WIP, "plan.md"), "# Auth plan\n");
    await open("auth");
    const refused = await gate();

    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: HELD });
    expect(existsSync(join(dir, WIP, ".review/v1.md"))).toBe(false);
    expect((await view()).workflow.held).toBe("grill 1 is open");
  });

  test("each grill holds it under its own number, so the page can tell a second hold from the first", async () => {
    const { post, view, open } = await grilling();
    await open("auth");
    await post("close", { reason: "page" });
    await open("again");

    expect((await view()).workflow.held).toBe("grill 2 is open");
  });

  test("a Send goes, while drafting and under review alike", async () => {
    const { dir, post, gate, send, open } = await grilling();
    writeFileSync(join(dir, WIP, "plan.md"), "# Auth plan\n");
    await open("auth");

    expect((await send({ comments: [NOTE] })).status, "drafting").toBe(200);

    await post("close", { reason: "page" });
    await gate();
    await open("again");

    expect((await send({ comments: [NOTE], file: "grill-2.md" })).status, "under review").toBe(200);
  });

  test("a gate and an open launched together never leave a version the grill did not see", async () => {
    const { dir, gate, open } = await grilling();
    writeFileSync(join(dir, WIP, "plan.md"), "# Auth plan\n");
    const [opened, gated] = await Promise.all([open("auth"), gate()]);

    expect(opened.status).toBe(204);
    expect(existsSync(join(dir, WIP, ".review/v1.md"))).toBe(gated.status === 200);
  });
});

describe("the approval", () => {
  test("with no module alive, the server ends the grill: defaults and the footer, in the renamed directory", async () => {
    const { dir, post, gate, approve, told, open } = await grilling();
    writeFileSync(join(dir, WIP, "plan.md"), "# Auth plan\n");
    await gate();
    await open("auth");
    await post("ask", { q: [["Store", "Which store?", "Redis"]] });

    expect((await approve()).status).toBe(200);
    expect(readdirSync(join(dir, "plans/2026-09-17"))).toEqual(["auth-plan"]);
    expect(readFileSync(join(dir, "plans/2026-09-17/auth-plan/grill-1.md"), "utf8")).toMatch(
      /Q1: As recommended, by default\.\n\n---\n\nClosed .+ · approved\n$/u,
    );
    expect(
      await told(),
      "the approval says it all: the defaults it took are not told",
    ).toHaveLength(1);
  });

  test("`approved` is the server's reason alone: the close route refuses it", async () => {
    const { post, open } = await grilling();
    await open("auth");

    // @ts-expect-error -- the route's body names `page` and `stop` only.
    expect((await post("close", { reason: "approved" })).status).toBe(400);
  });

  test("no grill opens on an approved plan", async () => {
    const { dir, gate, approve, open } = await grilling();
    writeFileSync(join(dir, WIP, "plan.md"), "# Auth plan\n");
    await gate();
    await approve();

    expect((await open("late")).status).toBe(409);
  });
});

describe("the blocks the page draws", () => {
  test("the transcript comes rendered, under the name of a transcript alone", async () => {
    const { get, open } = await grilling();
    await open("auth");

    const blocks = await get(`blocks?file=${encodeURIComponent(`${WIP}grill-1.md`)}`);

    expect(await blocks.json()).toEqual([
      { kind: "opened", subject: "auth", at: expect.any(String) },
    ]);
    expect((await get("blocks?file=../../../etc/passwd")).status).toBe(404);
    expect((await get("blocks?file=grill-9.md")).status).toBe(404);
  });

  test("a card's question and recommendation come rendered too, backticks as code", async () => {
    const { post, get, open } = await grilling();
    await open("auth");
    await post("ask", { q: [["Store", "Which store: `redis` or `pg`?", "`redis`, for the TTL."]] });

    const blocks = await get(`blocks?file=${encodeURIComponent(`${WIP}grill-1.md`)}`);

    expect(await blocks.json()).toContainEqual({
      kind: "question",
      id: "Q1",
      title: "Store",
      ask: "<p>Which store: <code>redis</code> or <code>pg</code>?</p>\n",
      rec: "<p><code>redis</code>, for the TTL.</p>\n",
      round: 1,
      answer: { kind: "open" },
    });
  });

  test("raw HTML stays text and a link that would run code is cut", () => {
    const html = toHtml(
      "<script>x</script>\n\n[a](javascript:alert(1)) [b](https://x.dev) [c](./d.md)",
    );

    expect(html).not.toContain("<script>");
    expect(html).toContain('<a href="#">a</a>');
    expect(html).toContain('href="https://x.dev"');
    expect(html).toContain('href="./d.md"');
  });
});

describe("names from outside", () => {
  test("a transcript named with a leading zero is not one, so it hides no open grill", async () => {
    const { dir, get, open } = await grilling();
    await open("auth");
    writeFileSync(join(dir, WIP, "grill-02.md"), "# Grill: stray\n");

    expect(await (await get("state")).json()).toMatchObject({
      kind: "open",
      file: `${WIP}grill-1.md`,
    });
  });

  // In this process, with no server and no channel opened: Windows refuses to rename a folder
  // while a file under it is open, and there `Bun.write` resolves before it closes the file, so
  // `openChannel` can leave `.review/channel.id` open; whether the server's watcher holds the
  // folder yet is a race too.
  test("with the plan's directory gone the routes refuse, they do not fail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-grill-"));
    mkdirSync(join(dir, WIP, ".review"), { recursive: true });
    const workdir = parseWipDir(WIP);

    if (!workdir.ok) throw new Error(workdir.error);

    const review = new Queue({
      project: dir,
      workdir: workdir.value,
      extensions: serverExtensions,
    });

    const routes = serverExtension(server).routes?.(review.context);
    renameSync(join(dir, WIP), join(dir, "plans/2026-09-17/elsewhere"));
    const ask = new Request("http://grill/", { method: "POST", body: '{"q":[["T","A?","R"]]}' });

    expect((await routes?.["GET state"]?.(new Request("http://grill/")))?.status).toBeLessThan(500);
    expect((await routes?.["POST ask"]?.(ask))?.status).toBe(409);
  });
});
