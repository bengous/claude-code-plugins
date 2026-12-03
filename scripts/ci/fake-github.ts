/**
 * A fake GitHub for the tests of the scripts that act as the factory's App (`arm-auto-merge.ts` and
 * `owner-decision.ts`): an App key, an `Env` that points at it, and a `fetch` that records each call.
 */

import { generateKeyPairSync } from "node:crypto";

import type { Env, Fetch } from "./arm-auto-merge.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

export const { publicKey } = keys;

export const PEM = keys.privateKey.export({ type: "pkcs1", format: "pem" }).toString();

export const ENV: Env = {
  api: "https://api.test",
  graphql: "https://api.test/graphql",
  githubToken: "actions-token",
  appId: "42",
  appPrivateKey: PEM,
  nowSeconds: 1_000_000,
};

export interface Call {
  readonly method: string;
  readonly url: string;
  readonly auth: string;
  readonly body: unknown;
}

/** GitHub's answers, keyed by `METHOD url`. */
export type Routes = Readonly<Record<string, (body: string) => Response>>;

export interface FakeGithub {
  readonly fetch: Fetch;
  readonly calls: Call[];
}

/** A GitHub that records each call and answers from `routes`, 404 where none answers. */
export function github(routes: Routes): FakeGithub {
  const calls: Call[] = [];

  const fetch: Fetch = (url, init) => {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);

    calls.push({
      method,
      url,
      auth: headers.get("authorization") ?? "",
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });

    const answer = routes[`${method} ${url}`];

    return Promise.resolve(
      answer === undefined
        ? new Response("not found", { status: 404 })
        : answer(String(init.body ?? "")),
    );
  };

  return { fetch, calls };
}

/** The routes where the App is installed on `o/r`, mints `app-token` and revokes it. */
export const APP_ROUTES = {
  "GET https://api.test/repos/o/r/installation": () => Response.json({ id: 99 }),
  "POST https://api.test/app/installations/99/access_tokens": () =>
    Response.json({ token: "app-token" }, { status: 201 }),
  "DELETE https://api.test/installation/token": () => new Response(null, { status: 204 }),
} satisfies Routes;
