import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

import { APP_ROUTES, ENV, github, type Routes } from "./fake-github.ts";
import {
  type ApiListedPull,
  type ApiPullState,
  GRACE_MS,
  MERGE_AT_HEAD,
  net,
  parseArgs,
} from "./merge-net.ts";

const REPO = "o/r";

const HEAD = "be91b83";

const LIST = "GET https://api.test/repos/o/r/pulls?state=open&base=dev&per_page=100";

const PULL = "GET https://api.test/repos/o/r/pulls/7";

function listed(fields: Partial<ApiListedPull> = {}): ApiListedPull {
  return {
    number: 7,
    node_id: "PR_node",
    draft: false,
    head: { sha: HEAD },
    auto_merge: { merge_method: "squash" },
    ...fields,
  };
}

function state(fields: Partial<ApiPullState> = {}): ApiPullState {
  return {
    state: "open",
    merged: false,
    head: { sha: HEAD },
    auto_merge: { merge_method: "squash" },
    mergeable_state: "clean",
    ...fields,
  };
}

/** Each read of pull request 7 answers the next state, the last one once they run out. */
function reads(...states: readonly ApiPullState[]): Routes[string] {
  let at = 0;

  return () => {
    const answer = states[Math.min(at, states.length - 1)];

    at += 1;

    return Response.json(answer);
  };
}

function graphql(errors: readonly string[] = []): Routes[string] {
  return () =>
    Response.json(
      errors.length === 0
        ? { data: { mergePullRequest: { clientMutationId: null } } }
        : { data: null, errors: errors.map((message) => ({ message })) },
    );
}

/** A sleep that records how long it was asked to wait. */
function clock() {
  const waits: number[] = [];

  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
      await Promise.resolve();
    },
  };
}

describe("net", () => {
  test.each(["clean", "unstable"])(
    "merges, as the App and at the head it read, an armed pull request still %s after the grace",
    async (mergeable) => {
      const { fetch, calls } = github({
        ...APP_ROUTES,
        [LIST]: () => Response.json([listed()]),
        [PULL]: reads(state({ mergeable_state: mergeable })),
        "POST https://api.test/graphql": graphql(),
      });

      const { waits, sleep } = clock();

      expect(await net(fetch, ENV, REPO, "dev", sleep)).toEqual([
        `#7: green and armed, still open after 60 s, merged by the App at ${HEAD}`,
      ]);
      expect(waits).toEqual([GRACE_MS]);

      const mutation = calls.find((call) => call.url === "https://api.test/graphql");

      expect(mutation?.auth).toBe("Bearer app-token");
      expect(mutation?.body).toEqual({
        query: MERGE_AT_HEAD,
        variables: { id: "PR_node", head: HEAD },
      });
      expect(MERGE_AT_HEAD).toContain("expectedHeadOid: $head");
      expect(MERGE_AT_HEAD).toContain("mergeMethod: SQUASH");
      expect(calls.at(-1)?.method).toBe("DELETE");
    },
  );

  test("a state GitHub had not computed yet at the first read counts once it reads clean", async () => {
    const { fetch, calls } = github({
      ...APP_ROUTES,
      [LIST]: () => Response.json([listed()]),
      [PULL]: reads(state({ mergeable_state: "unknown" }), state()),
      "POST https://api.test/graphql": graphql(),
    });

    expect(await net(fetch, ENV, REPO, "dev", clock().sleep)).toHaveLength(1);
    expect(calls.some((call) => call.url === "https://api.test/graphql")).toBe(true);
  });

  test.each<[string, Partial<ApiListedPull>]>([
    ["a draft", { draft: true }],
    ["one nothing armed", { auto_merge: null }],
  ])("%s is not read further, and nothing waits", async (_, fields) => {
    const { fetch, calls } = github({ [LIST]: () => Response.json([listed(fields)]) });
    const { waits, sleep } = clock();

    expect(await net(fetch, ENV, REPO, "dev", sleep)).toEqual([
      "no armed pull request against dev that GitHub can merge now",
    ]);
    expect(waits).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  test.each(["blocked", "behind", "dirty", "draft"])(
    "an armed pull request GitHub reports %s mints no token and waits for nothing",
    async (mergeable) => {
      const { fetch, calls } = github({
        [LIST]: () => Response.json([listed()]),
        [PULL]: reads(state({ mergeable_state: mergeable })),
      });

      const { waits, sleep } = clock();

      expect(await net(fetch, ENV, REPO, "dev", sleep)).toEqual([
        "no armed pull request against dev that GitHub can merge now",
      ]);
      expect(waits).toEqual([]);
      expect(calls.some((call) => call.url.includes("installation"))).toBe(false);
    },
  );

  test.each<[string, ApiPullState, string]>([
    [
      "merged by GitHub meanwhile",
      state({ state: "closed", merged: true }),
      "#7: merged by GitHub's auto-merge",
    ],
    ["pushed to meanwhile", state({ head: { sha: "c0ffee1" } }), "#7: left as it is, open, clean"],
    ["disarmed meanwhile", state({ auto_merge: null }), "#7: left as it is, open, clean"],
    [
      "blocked meanwhile",
      state({ mergeable_state: "blocked" }),
      "#7: left as it is, open, blocked",
    ],
    [
      "still unknown after the grace",
      state({ mergeable_state: "unknown" }),
      "#7: left as it is, open, unknown",
    ],
  ])("one %s is left to GitHub, with no token minted", async (_, after, line) => {
    const { fetch, calls } = github({
      [LIST]: () => Response.json([listed()]),
      [PULL]: reads(state(), after),
    });

    expect(await net(fetch, ENV, REPO, "dev", clock().sleep)).toEqual([line]);
    expect(calls.some((call) => call.url.includes("installation"))).toBe(false);
  });

  test("GitHub's own merge landing before the App's refusal is no failure", async () => {
    const { fetch } = github({
      ...APP_ROUTES,
      [LIST]: () => Response.json([listed()]),
      [PULL]: reads(state(), state(), state({ state: "closed", merged: true })),
      "POST https://api.test/graphql": graphql(["Pull request is not mergeable"]),
    });

    expect(await net(fetch, ENV, REPO, "dev", clock().sleep)).toEqual([
      "#7: merged by GitHub's auto-merge",
    ]);
  });

  test("a refusal with the pull request still open fails with GitHub's message, and the token is revoked", async () => {
    const { fetch, calls } = github({
      ...APP_ROUTES,
      [LIST]: () => Response.json([listed()]),
      [PULL]: reads(state()),
      "POST https://api.test/graphql": graphql(["Head branch was modified"]),
    });

    await expect(net(fetch, ENV, REPO, "dev", clock().sleep)).rejects.toThrow(
      "GitHub refused to merge #7: Head branch was modified",
    );
    expect(calls.at(-1)?.method).toBe("DELETE");
  });
});

describe("parseArgs", () => {
  test("reads the repository and the base", () => {
    expect(parseArgs(["--repo", "o/r", "--base", "dev"])).toEqual({ repo: "o/r", base: "dev" });
  });

  test.each([
    [[]],
    [["--repo", "o/r"]],
    [["--repo", "or", "--base", "dev"]],
    [["--repo", "o/r", "--base", "dev; rm"]],
    [["--repo", "o/r", "--base", "dev", "--x"]],
  ])("refuses %j", (args) => {
    expect(parseArgs(args)).toBeNull();
  });
});

interface Workflow {
  readonly on: {
    readonly workflow_run?: {
      readonly workflows?: readonly string[];
      readonly types?: readonly string[];
    };
  };
  readonly jobs: Readonly<
    Record<
      string,
      {
        readonly environment?: { readonly name: string };
        readonly permissions?: Readonly<Record<string, string>>;
        readonly env?: Readonly<Record<string, string>>;
        readonly steps?: readonly {
          readonly uses?: string;
          readonly with?: Readonly<Record<string, string | boolean>>;
          readonly env?: Readonly<Record<string, string>>;
          readonly run?: string;
        }[];
      }
    >
  >;
}

describe("merge-net.yml", () => {
  test("runs the script from dev, with the App's secrets, each time CI, the review or the owner gate ends", async () => {
    const workflow: Workflow = parse(
      await Bun.file(join(import.meta.dir, "../../.github/workflows/merge-net.yml")).text(),
    );

    expect(workflow.on).toEqual({
      workflow_run: { workflows: ["CI", "Code Review", "Owner gate"], types: ["completed"] },
    });

    const job = workflow.jobs["merge"];

    expect(job?.environment?.name).toBe("factory");
    expect(job?.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(job?.env?.["BASE"]).toBe("dev");

    const steps = job?.steps ?? [];

    expect(steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with).toMatchObject({
      ref: "dev",
      "sparse-checkout": "scripts/ci/merge-net.ts\nscripts/ci/arm-auto-merge.ts\n",
    });
    expect(steps.at(-1)?.env).toEqual({
      APP_ID: "${{ secrets.AGENTS_APP_ID }}",
      APP_PRIVATE_KEY: "${{ secrets.AGENTS_APP_KEY }}",
    });
    expect(steps.at(-1)?.run).toBe('bun ./scripts/ci/merge-net.ts --repo "$REPO" --base "$BASE"');
  });
});
