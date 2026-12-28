import { describe, expect, test } from "bun:test";

import type { On } from "claude-code";

import { type Body, hiddenRequest, hideInRequests, textOf, valuesIn } from "./request.ts";
import { createVault, type Vault } from "./vault.ts";

const PAT = "github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz";

function vaultOf(value = PAT) {
  const vault = createVault();

  return { tag: vault.tagOf("PAT", value, 7), hide: vault.hide };
}

const thinking = (signature: string) => ({ type: "thinking", thinking: "", signature });

const text = (words: string) => ({ type: "text", text: words });

/** A request with a text at each place a person or a tool can put one. */
function everywhere(value: string) {
  return {
    model: "m",
    messages: [
      { role: "user", content: value },
      {
        role: "user",
        content: [
          { type: "document", source: { type: "text", media_type: "text/plain", data: value } },
          { type: "tool_result", tool_use_id: "t", content: [text(value)] },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "t", name: "x", input: { [value]: { type: value } } }],
      },
    ],
    system: [text(value)],
    tools: [{ name: "x", description: value }],
  };
}

const said = (word: string) =>
  JSON.stringify({ messages: [{ role: "assistant", content: [text(`the ${word}`)] }] });

/** The end of a conversation alone, as Claude Code sends it once the API keeps the rest. */
const rest = JSON.stringify({
  messages: [{ role: "user", content: [text("go on")] }],
  thread: { type: "continue", previous_message_id: "msg_1" },
});

describe("valuesIn", () => {
  test("counts each value that stands in a JSON text, a quote and a new line of it escaped", () => {
    const value = 'pass "word"\nline two';
    const body = JSON.stringify({ a: value, b: `${value} ${PAT}` });

    expect([...valuesIn(body, [value, PAT, "never-there"])]).toEqual([
      [value, 2],
      [PAT, 1],
    ]);
  });

  test("a value in bytes that are no UTF-8 is found", () => {
    const bytes = new Uint8Array([0xff, ...new TextEncoder().encode(PAT), 0xfe]);

    expect(valuesIn(textOf({ base64: bytes.toBase64() }), [PAT]).get(PAT)).toBe(1);
  });
});

describe("hiddenRequest", () => {
  test("hides a value in the system prompt, a tool's description and any block of a message", () => {
    const { tag, hide } = vaultOf();

    expect(hiddenRequest(JSON.stringify(everywhere(PAT)), hide)).toBe(
      JSON.stringify(everywhere(tag)),
    );
  });

  test("a value holding quotes and new lines is hidden, and the body stays JSON", () => {
    const value = 'pass "word"\nline two';
    const { tag, hide } = vaultOf(value);
    const body = JSON.stringify({ messages: [{ role: "user", content: `A=${value}\n` }] });

    expect(JSON.parse(hiddenRequest(body, hide) ?? "")).toEqual({
      messages: [{ role: "user", content: `A=${tag}\n` }],
    });
  });

  test("an escape that reads as a value's first letter is no value", () => {
    const { hide } = vaultOf("nabcdefgh");
    const body = JSON.stringify({ messages: [{ role: "user", content: "\nabcdefgh" }] });

    expect(valuesIn(body, ["nabcdefgh"]).size).toBe(1);
    expect(hiddenRequest(body, hide)).toBeNull();
  });

  test("a value that is one of the API's own words leaves the request's structure alone", () => {
    const { tag, hide } = vaultOf("assistant");

    expect(hiddenRequest(said("assistant"), hide)).toBe(said(tag));
    expect(hiddenRequest(said("helper"), hide)).toBeNull();
  });

  test("the thinking after the first place goes, the thinking before it stays", () => {
    const { tag, hide } = vaultOf();

    const body = JSON.stringify({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [thinking("1"), text("a")] },
        { role: "user", content: [text(PAT)] },
        { role: "assistant", content: [thinking("2"), text("b")] },
        { role: "assistant", content: [{ type: "redacted_thinking", data: "x" }] },
        { role: "user", content: "go on" },
      ],
    });

    expect(JSON.parse(hiddenRequest(body, hide) ?? "")).toEqual({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [thinking("1"), text("a")] },
        { role: "user", content: [text(tag)] },
        { role: "assistant", content: [text("b")] },
        { role: "user", content: "go on" },
      ],
    });
  });

  test("a value in the system prompt takes every thinking block, though the body names it last", () => {
    const { hide } = vaultOf();

    const body = JSON.stringify({
      messages: [{ role: "assistant", content: [thinking("1"), text("a")] }],
      system: PAT,
    });

    expect(hiddenRequest(body, hide)).not.toContain("signature");
  });

  test("a longer conversation keeps the bytes of the one before it, for the prompt cache", () => {
    const { hide } = vaultOf();

    const rows = [
      { role: "user", content: [text(PAT)] },
      { role: "assistant", content: [thinking("1"), text("a")] },
      { role: "user", content: [text("b")] },
    ];

    const before = hiddenRequest(JSON.stringify({ messages: rows.slice(0, 1) }), hide) ?? "";
    const after = hiddenRequest(JSON.stringify({ messages: rows }), hide) ?? "";

    expect(after.startsWith(before.slice(0, -"]}".length))).toBe(true);
  });
});

type Init = { readonly body?: Body; readonly headers?: Record<string, string> };

type Event = { readonly url: string; readonly init?: Init };

type Answered = {
  readonly value: { readonly status: number; readonly ok: boolean; readonly text: string };
};

type Answer = Answered | { readonly deny: string };

const went: Answered = { value: { status: 200, ok: true, text: "" } };

const refused: Answered = { value: { status: 400, ok: false, text: "" } };

type Hook = (
  $: { readonly ui: { readonly toast: (text: string) => void } },
  e: Event,
  next: ((e: Event) => Promise<Answer>) & { origin: { plugin: string }; called: boolean },
) => Answer | Promise<Answer>;

/** The mod's hook as the engine runs it, its `.catch` included: `claude plugin test` raises no request of the engine's. */
function guard(vault: Vault, answer: Answered = went) {
  const hooks: Hook[] = [];
  const sent: (Body | undefined)[] = [];
  const urls: string[] = [];
  const toasts: string[] = [];

  const on = (_name: string, hook: Hook) => {
    hooks.push(hook);

    return { catch: (handler: Hook) => hooks.push(handler) };
  };

  // SAFETY: `hideInRequests` registers one hook on `http.fetch` with its `.catch`, and nothing else.
  /* oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unnecessary-type-assertion -- a two-member stand-in for the engine's registrar, whose overloads no plain function matches. */
  hideInRequests(on as unknown as On, vault);

  const send = async (
    body: Body | undefined,
    { headers = {}, plugin = "engine", url = "https://a.example/v1/messages" } = {},
  ) => {
    const next = Object.assign(
      (e: Event): Promise<Answer> => {
        next.called = true;
        sent.push(e.init?.body);
        urls.push(e.url);

        return Promise.resolve(answer);
      },
      { origin: { plugin }, called: false },
    );

    const $ = { ui: { toast: (line: string) => toasts.push(line) } };
    const e = { url, init: { headers, ...(body && { body }) } };

    try {
      return await hooks[0]?.($, e, next);
    } catch {
      return await hooks[1]?.($, e, next);
    }
  };

  return { send, sent, urls, toasts };
}

describe("hideInRequests", () => {
  test("a value standing in the engine's requests is hidden in each, and the person is told once", async () => {
    const vault = createVault();
    const tag = vault.tagOf("PAT", PAT, 7);
    const { send, sent, toasts } = guard(vault);

    expect([await send(said(`${PAT} ${PAT}`)), await send(said(PAT))]).toEqual([went, went]);
    expect(sent).toEqual([said(`${tag} ${tag}`), said(tag)]);
    expect(toasts).toEqual([
      "secret-pane: hid PAT in what Claude is sent (2 places); this session's file may still hold it",
    ]);
  });

  test("a request with no kept value, another plugin's, or one while none is kept goes as it was written", async () => {
    const vault = createVault();
    const { send, sent, toasts } = guard(vault);
    const spaced = String.raw`{ "messages": [ {"role": "user", "content": "caf\u00e9"} ] }`;

    await send(said(PAT));
    await send(rest);
    vault.tagOf("PAT", PAT, 7);
    await send(spaced);
    await send(undefined);
    await send(said(PAT), { plugin: "another-mod" });
    await send(rest, { plugin: "another-mod" });

    expect(sent).toEqual([said(PAT), rest, spaced, undefined, said(PAT), rest]);
    expect(toasts).toEqual([]);
  });

  test("the person is told a value was hidden only once the API took the rewritten request", async () => {
    const vault = createVault();

    vault.tagOf("PAT", PAT, 7);
    const { send, toasts } = guard(vault, refused);

    expect(await send(said(PAT))).toEqual(refused);
    expect(toasts).toEqual([]);
  });

  test("a request that leaves the conversation's start on the API's side goes with none of its words, to a thread the API does not hold, while a value is kept", async () => {
    const vault = createVault();

    vault.tagOf("PAT", PAT, 7);
    const { send, sent, urls, toasts } = guard(vault, refused);
    const threads = "https://a.example/v1/messages/threads";
    const lost = `msg_01${"0".repeat(22)}`;

    const continued = JSON.stringify({
      model: "m",
      system: PAT,
      tools: [{ name: "Bash", description: PAT }],
      safeguards: { claude_md: PAT },
      messages: [{ role: "user", content: [text(`go on ${PAT}`)] }],
      thread: { type: "continue", previous_message_id: "msg_1" },
      stream: true,
    });

    expect([
      await send(continued),
      await send(said(PAT), { url: `${threads}/msg_1/messages?beta=true` }),
    ]).toEqual([refused, refused]);
    expect(sent).toEqual([
      JSON.stringify({
        model: "m",
        stream: true,
        messages: [{ role: "user", content: "." }],
        thread: { type: "continue", previous_message_id: lost },
      }),
      JSON.stringify({ messages: [{ role: "user", content: "." }] }),
    ]);
    expect(urls).toEqual([
      "https://a.example/v1/messages",
      `${threads}/${lost}/messages?beta=true`,
    ]);
    expect(toasts).toEqual([]);
  });

  test("a request that starts a thread, or whose text quotes one, goes on", async () => {
    const vault = createVault();

    vault.tagOf("PAT", PAT, 7);
    const { send, sent } = guard(vault);

    const starts = JSON.stringify({
      thread: { type: "create" },
      diagnostics: { previous_message_id: "msg_1" },
      messages: [],
    });

    await send(starts);
    await send(said(rest));

    expect(sent).toEqual([starts, said(rest)]);
  });

  test("a request that cannot be rewritten is refused only when it holds a kept value", async () => {
    const vault = createVault();

    vault.tagOf("PAT", PAT, 7);
    const { send, sent } = guard(vault);
    const signed = { headers: { "X-Amz-Date": "20261221T000000Z" } };
    const unchecked = { deny: expect.stringContaining("could not check this request") };

    expect(await send(said(PAT), signed)).toEqual({
      deny: "secret-pane: not sent: this conversation holds the value kept as PAT, and a request signed for AWS cannot be rewritten. Go back to before it came in with /rewind, or start over with /clear.",
    });
    expect(await send(rest, signed)).toEqual({
      deny: expect.stringContaining("Start Claude Code again with CLAUDE_CODE_TETHER_LIVE=0"),
    });
    expect(await send(`not JSON ${PAT}`)).toEqual(unchecked);
    expect(await send({ base64: new Uint8Array([0xff, ...Buffer.from(PAT)]).toBase64() })).toEqual(
      unchecked,
    );
    expect(sent).toEqual([]);

    expect(await send(said("no value"), signed)).toEqual(went);
    expect(await send({ base64: "/w==" })).toEqual(went);
  });
});
