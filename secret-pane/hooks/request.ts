import type { On } from "claude-code";

import { nameOf, PLUGIN, type Vault } from "./vault.ts";

/** The body as the engine sends it: text, or bytes that are no UTF-8. */
export type Body = string | { readonly base64: string };

/** The keys whose text is the API's own word or a name it matches, never a text someone wrote. */
const STRUCTURE = new Set([
  "type",
  "role",
  "model",
  "id",
  "tool_use_id",
  "name",
  "tool_name",
  "media_type",
]);

/** The body's text; bytes that are no UTF-8 are read all the same, for a search alone. */
export function textOf(body: Body): string {
  /* oxlint-disable-next-line anti-slop/no-runtime-typeof -- the engine's own union, which no field tells apart. */
  if (typeof body === "string") return body;

  return new TextDecoder().decode(Uint8Array.fromBase64(body.base64));
}

/** How many times each value stands in a JSON text, for those that do; an escape before a value's first letters may read as one. */
export function valuesIn(json: string, values: readonly string[]): ReadonlyMap<string, number> {
  const found = new Map<string, number>();

  for (const value of values) {
    const count = json.split(JSON.stringify(value).slice(1, -1)).length - 1;

    if (count > 0) found.set(value, count);
  }

  return found;
}

type Json = string | number | boolean | null | Json[] | JsonObject;

type JsonObject = { [key: string]: Json };

/* oxlint-disable anti-slop/no-runtime-typeof -- a request's body is parsed JSON, whatever shape the engine gave it; these reads ARE the boundary. */
function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every text of an object rewritten but its structure; a tool call's input is data throughout, its keys included. */
function rewrittenObject(
  value: JsonObject,
  rewrite: (text: string) => string,
  isData: boolean,
): JsonObject {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (isData) return [rewrite(key), rewritten(item, rewrite, true)];

      return typeof item === "string" && STRUCTURE.has(key)
        ? [key, item]
        : [key, rewritten(item, rewrite, key === "input")];
    }),
  );
}

function rewritten(value: Json, rewrite: (text: string) => string, isData = false): Json {
  if (typeof value === "string") return rewrite(value);

  if (Array.isArray(value)) return value.map((item) => rewritten(item, rewrite, isData));

  return isObject(value) ? rewrittenObject(value, rewrite, isData) : value;
}
/* oxlint-enable anti-slop/no-runtime-typeof */

function isThinking(block: Json): boolean {
  return isObject(block) && (block["type"] === "thinking" || block["type"] === "redacted_thinking");
}

/**
 * The body with every kept value hidden, or nothing when no text of it holds one. The thinking
 * after the first place a value stood goes: it is signed over what came before it, and may repeat
 * the value where nothing can read it. The same body always gives the same text.
 */
export function hiddenRequest(body: string, hide: (text: string) => string): string | null {
  // SAFETY: `JSON.parse` answers JSON or throws.
  const request = JSON.parse(body) as Json;
  let isFound = false;

  const rewrite = (text: string) => {
    const out = hide(text);

    if (out !== text) isFound = true;

    return out;
  };

  const message = (row: Json): Json[] => {
    if (!isObject(row) || !Array.isArray(row["content"])) return [rewritten(row, rewrite)];

    const content = row["content"].flatMap((block) => {
      const out = rewritten(block, rewrite);

      return isFound && isThinking(block) ? [] : [out];
    });

    return content.length === 0 && row["content"].length > 0 ? [] : [{ ...row, content }];
  };

  if (!isObject(request) || !Array.isArray(request["messages"])) {
    const out = rewritten(request, rewrite);

    return isFound ? JSON.stringify(out) : null;
  }

  const { messages, ...rest } = request;
  // The system prompt and the tools stand before every message, wherever the body puts them.
  const head = rewrittenObject(rest, rewrite, false);
  const kept = messages.flatMap((row) => message(row));

  // `request` spread first keeps the body's own order of keys.
  return isFound ? JSON.stringify({ ...request, ...head, messages: kept }) : null;
}

const NOT_SENT = `${PLUGIN}: could not check this request for a kept value, so it was not sent. Try again, or start over with /clear.`;

function signedRefusal(names: string): string {
  return `${PLUGIN}: not sent: this conversation holds the value kept as ${names}, and a request signed for AWS cannot be rewritten. Go back to before it came in with /rewind, or start over with /clear.`;
}

/**
 * Where every door ends: a value still standing in a request of the engine is hidden there. A
 * refusal would come back on every later turn, the conversation holding the value, so it is kept
 * for a request that cannot be rewritten.
 */
export function hideInRequests(on: On, vault: Vault): void {
  /** The placeholders the person was told were hidden in a request. */
  const told = new Set<string>();

  on("http.fetch", ($, e, next) => {
    const body = e.init?.body;

    if (next.origin.plugin !== "engine" || body === undefined || vault.isEmpty()) return next(e);
    const text = textOf(body);
    const found = valuesIn(text, vault.values());

    if (found.size === 0) return next(e);

    // The body was bytes: its text is read for the search, and would not send them back as they were.
    if (text !== body) return { deny: NOT_SENT };
    const out = hiddenRequest(text, vault.hide);

    if (out === null) return next(e);
    // A kept value hidden whole is its own placeholder.
    const hits = [...found].map(([value, count]) => ({ tag: vault.hide(value), count }));

    if (Object.keys(e.init?.headers ?? {}).some((name) => name.toLowerCase() === "x-amz-date")) {
      return { deny: signedRefusal(hits.map(({ tag }) => nameOf(tag)).join(", ")) };
    }

    for (const { tag, count } of hits) {
      if (told.has(tag)) continue;
      told.add(tag);
      $.ui.toast(
        `${PLUGIN}: hid ${nameOf(tag)} in what Claude is sent (${count} ${count === 1 ? "place" : "places"}); this session's file may still hold it`,
        { timeoutMs: 10_000 },
      );
    }

    return next({ ...e, init: { ...e.init, body: out } });
  }).catch((_$, e, next) =>
    next.called || next.origin.plugin !== "engine" || vault.isEmpty()
      ? next(e)
      : { deny: NOT_SENT },
  );
}
