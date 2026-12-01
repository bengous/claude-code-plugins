import { describe, expect, test } from "bun:test";

import {
  arm,
  type Gh,
  type GhResult,
  type Method,
  methodOf,
  parseTarget,
} from "./arm-auto-merge.ts";

const TARGET = { host: "github.com", repo: "o/r", number: 7 };

/** What GitHub's REST API answers in JSON: the fields read by the script, in the shape it documents. */
type Json = Readonly<Record<string, string | boolean | null | Readonly<Record<string, string>>>>;

const ok = (value: Json): GhResult => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });

const refused = (stderr: string): GhResult => ({ ok: false, stdout: "", stderr });

const OPEN = { node_id: "PR_kw7", state: "open", auto_merge: null };

const ALLOWED = { allow_auto_merge: true, allow_squash_merge: true, allow_merge_commit: true };

interface Answers {
  readonly pull?: GhResult;
  readonly repo?: GhResult;
  readonly graphql?: GhResult;
  readonly rest?: GhResult;
}

interface FakeGh {
  readonly gh: Gh;
  readonly calls: string[][];
}

/** A gh that answers each call by its kind, and records every call. */
function fakeGh(answers: Answers): FakeGh {
  const calls: string[][] = [];

  const gh: Gh = (args) => {
    calls.push([...args]);

    if (args.includes("graphql")) return answers.graphql ?? ok({ data: {} });

    if (args.includes("PUT")) return answers.rest ?? ok({});

    if (args.some((arg) => arg.includes("/pulls/"))) return answers.pull ?? ok(OPEN);

    return answers.repo ?? ok(ALLOWED);
  };

  return { gh, calls };
}

describe("arm", () => {
  test("an open pull request with nothing armed is armed through GraphQL, by squash", () => {
    const { gh, calls } = fakeGh({});

    expect(arm(gh, TARGET)).toBe("auto-merge armed: squash");

    const mutation = calls.find((call) => call.includes("graphql")) ?? [];

    expect(mutation).toContain("id=PR_kw7");
    expect(mutation).toContain("method=SQUASH");
    expect(mutation.find((arg) => arg.startsWith("query="))).toContain(
      "enablePullRequestAutoMerge",
    );
    expect(calls.some((call) => call.includes("PUT"))).toBe(false);
  });

  test("GraphQL refused, as in a cloud session: armed through the session's REST route", () => {
    const { gh, calls } = fakeGh({ graphql: refused("gh: GraphQL is not available (HTTP 403)") });

    expect(arm(gh, TARGET)).toBe("auto-merge armed: squash");
    expect(calls.at(-1)).toEqual([
      "api",
      "-X",
      "PUT",
      "repos/o/r/pulls/7/ccr/auto_merge",
      "-f",
      "merge_method=squash",
    ]);
  });

  test("GitHub refuses to arm it: one line with GitHub's reason, not the route's 404", () => {
    const { gh } = fakeGh({
      graphql: refused(
        "gh: Pull request Pull request is in clean status (enablePullRequestAutoMerge)\n",
      ),
      rest: refused("gh: Not Found (HTTP 404)"),
    });

    expect(arm(gh, TARGET)).toBe(
      "auto-merge not armed: Pull request Pull request is in clean status (enablePullRequestAutoMerge)",
    );
  });

  test("the session's route refuses it too: its reason, on one line", () => {
    const { gh } = fakeGh({
      graphql: refused("gh: GraphQL is not available (HTTP 403)"),
      rest: refused("gh: Pull request is in draft state (HTTP 422)\nmore"),
    });

    expect(arm(gh, TARGET)).toBe("auto-merge not armed: Pull request is in draft state (HTTP 422)");
  });

  test("a repository whose settings disallow auto-merge: said, and nothing is tried", () => {
    const { gh, calls } = fakeGh({ repo: ok({ allow_auto_merge: false }) });

    expect(arm(gh, TARGET)).toBe(
      "auto-merge not armed: o/r does not allow auto-merge in its settings",
    );
    expect(calls).toHaveLength(2);
  });

  test("already armed: said, and nothing is armed again", () => {
    const { gh, calls } = fakeGh({ pull: ok({ ...OPEN, auto_merge: { merge_method: "rebase" } }) });

    expect(arm(gh, TARGET)).toBe("auto-merge already armed: rebase");
    expect(calls).toHaveLength(1);
  });

  test("a closed pull request is not armed", () => {
    const { gh } = fakeGh({ pull: ok({ ...OPEN, state: "closed" }) });

    expect(arm(gh, TARGET)).toBe("auto-merge not armed: the pull request is closed");
  });

  test("a pull request gh cannot read: its reason", () => {
    const { gh } = fakeGh({ pull: refused("gh: Not Found (HTTP 404)") });

    expect(arm(gh, TARGET)).toBe("auto-merge not armed: Not Found (HTTP 404)");
  });

  test("a host other than github.com is passed to every call", () => {
    const { gh, calls } = fakeGh({});

    arm(gh, { ...TARGET, host: "ghe.example.com" });

    expect(calls.every((call) => call[1] === "--hostname" && call[2] === "ghe.example.com")).toBe(
      true,
    );
  });
});

describe("methodOf", () => {
  test.each<[string, Parameters<typeof methodOf>[0], Method]>([
    ["every method allowed", ALLOWED, "squash"],
    ["no squash", { allow_squash_merge: false, allow_merge_commit: true }, "merge"],
    ["rebase alone", { allow_squash_merge: false, allow_merge_commit: false }, "rebase"],
    ["settings the token does not see", {}, "squash"],
  ])("%s: %s", (_, repo, method) => {
    expect(methodOf(repo)).toBe(method);
  });
});

describe("parseTarget", () => {
  test("reads the URL gh pr create prints", () => {
    expect(parseTarget("https://github.com/o/r/pull/7")).toEqual(TARGET);
    expect(parseTarget("https://ghe.example.com/o/r/pull/12/")).toEqual({
      host: "ghe.example.com",
      repo: "o/r",
      number: 12,
    });
  });

  test.each(["", "7", "https://github.com/o/r/issues/7", "https://github.com/o/pull/7"])(
    "refuses %p",
    (arg) => {
      expect(parseTarget(arg)).toBeNull();
    },
  );

  test("refuses no argument", () => {
    expect(parseTarget(undefined)).toBeNull();
  });
});
