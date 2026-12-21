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

type Answer = "went" | { readonly deny: string };

type Hook = (
  $: { readonly ui: { readonly toast: (text: string) => void } },
  e: Event,
  next: ((e: Event) => Answer) & { origin: { plugin: string }; called: boolean },
) => Answer;

/** The mod's hook as the engine runs it, its `.catch` included: `claude plugin test` raises no request of the engine's. */
function guard(vault: Vault) {
  const hooks: Hook[] = [];
  const sent: (Body | undefined)[] = [];
  const toasts: string[] = [];

  const on = (_name: string, hook: Hook) => {
    hooks.push(hook);

    return { catch: (handler: Hook) => hooks.push(handler) };
  };

  // SAFETY: `hideInRequests` registers one hook on `http.fetch` with its `.catch`, and nothing else.
  /* oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unnecessary-type-assertion -- a two-member stand-in for the engine's registrar, whose overloads no plain function matches. */
  hideInRequests(on as unknown as On, vault);

  const send = (body: Body | undefined, headers = {}, plugin = "engine") => {
    const next = Object.assign(
      (e: Event): Answer => {
        next.called = true;
        sent.push(e.init?.body);

        return "went";
      },
      { origin: { plugin }, called: false },
    );

    const $ = { ui: { toast: (line: string) => toasts.push(line) } };
    const e = { url: "https://a.example/v1/messages", init: { headers, ...(body && { body }) } };

    try {
      return hooks[0]?.($, e, next);
    } catch {
      return hooks[1]?.($, e, next);
    }
  };

  return { send, sent, toasts };
}

describe("hideInRequests", () => {
  test("a value standing in the engine's requests is hidden in each, and the person is told once", () => {
    const vault = createVault();
    const tag = vault.tagOf("PAT", PAT, 7);
    const { send, sent, toasts } = guard(vault);

    expect([send(said(`${PAT} ${PAT}`)), send(said(PAT))]).toEqual(["went", "went"]);
    expect(sent).toEqual([said(`${tag} ${tag}`), said(tag)]);
    expect(toasts).toEqual([
      "secret-pane: hid PAT in what Claude is sent (2 places); this session's file may still hold it",
    ]);
  });

  test("a request with no kept value, another plugin's, or one while none is kept goes as it was written", () => {
    const vault = createVault();
    const { send, sent, toasts } = guard(vault);
    const spaced = String.raw`{ "messages": [ {"role": "user", "content": "caf\u00e9"} ] }`;

    send(said(PAT));
    vault.tagOf("PAT", PAT, 7);
    send(spaced);
    send(undefined);
    send(said(PAT), {}, "another-mod");

    expect(sent).toEqual([said(PAT), spaced, undefined, said(PAT)]);
    expect(toasts).toEqual([]);
  });

  test("a request that cannot be rewritten is refused only when it holds a kept value", () => {
    const vault = createVault();

    vault.tagOf("PAT", PAT, 7);
    const { send, sent } = guard(vault);
    const signed = { "X-Amz-Date": "20261221T000000Z" };
    const unchecked = { deny: expect.stringContaining("could not check this request") };

    expect(send(said(PAT), signed)).toEqual({
      deny: "secret-pane: not sent: this conversation holds the value kept as PAT, and a request signed for AWS cannot be rewritten. Go back to before it came in with /rewind, or start over with /clear.",
    });
    expect(send(`not JSON ${PAT}`)).toEqual(unchecked);
    expect(send({ base64: new Uint8Array([0xff, ...Buffer.from(PAT)]).toBase64() })).toEqual(
      unchecked,
    );
    expect(sent).toEqual([]);

    expect(send(said("no value"), signed)).toBe("went");
    expect(send({ base64: "/w==" })).toBe("went");
  });
});
