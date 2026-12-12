import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { run } from "../lib/platform/process.ts";
import {
  ACTIONS_JQ,
  actionsOf,
  BYPASS_JQ,
  bypassOf,
  parseRepositoryLines,
  REPOSITORY_JQ,
} from "./check.ts";
import { parseRuleLines, RULES_JQ } from "./gh.ts";
import { appEnvironmentOf, ENVIRONMENT_JQ, parseRuleset, POLICIES_JQ } from "./github.ts";

const FIXTURES = join(import.meta.dir, "fixtures");

/** The queries run through `jq` on the trial's real API answers, as `gh --jq` runs them on the live ones. */
async function jq(filter: string, fixture: string): Promise<string> {
  const result = await run(["jq", "-r", filter, join(FIXTURES, fixture)]);

  if (result.kind !== "exited" || result.code !== 0) {
    throw new Error(`jq failed on ${fixture}: ${JSON.stringify(result)}`);
  }

  return result.stdout;
}

describe("the gh queries on the trial's answers", () => {
  test("RULES_JQ reads every rule the factory needs", async () => {
    expect(parseRuleLines(await jq(RULES_JQ, "trial-rules.json"))).toEqual({
      checks: new Set(["test", "review", "owner-gate"]),
      pinned: new Map(),
      threadsResolved: true,
      mergeQueue: true,
      repositoryRulesetIds: new Set(["27380410"]),
      rulesetIds: new Set(["27380410"]),
    });
  });

  test("RULES_JQ reads the App a required check is pinned to, on this repository's own rules", async () => {
    const rules = parseRuleLines(await jq(RULES_JQ, "signed-rules.json"));

    expect(rules.checks).toEqual(new Set(["test", "owner-gate", "review", "owner-gate (signed)"]));
    expect(rules.pinned).toEqual(new Map([["owner-gate (signed)", "5595908"]]));
  });

  test("ENVIRONMENT_JQ and POLICIES_JQ read an environment that deploys from one branch", async () => {
    expect(
      appEnvironmentOf(
        { kind: "ok", stdout: await jq(ENVIRONMENT_JQ, "environment.json") },
        { kind: "ok", stdout: await jq(POLICIES_JQ, "deployment-branch-policies.json") },
        { kind: "ok", stdout: "AGENTS_APP_ID\nAGENTS_APP_KEY\n" },
      ),
    ).toEqual({
      kind: "read",
      policies: ["branch main"],
      secrets: { kind: "listed", names: new Set(["AGENTS_APP_ID", "AGENTS_APP_KEY"]) },
    });
  });

  test("REPOSITORY_JQ reads the default branch, the auto-merge and squash settings and whether it is private", async () => {
    expect(parseRepositoryLines(await jq(REPOSITORY_JQ, "trial-repository.json"))).toEqual({
      defaultBranch: "main",
      allowAutoMerge: true,
      isPrivate: false,
      allowSquashMerge: true,
    });
  });

  test("BYPASS_JQ reads a ruleset without bypass actors", async () => {
    expect(
      bypassOf([
        {
          id: "27380410",
          answer: { kind: "ok", stdout: await jq(BYPASS_JQ, "trial-ruleset.json") },
        },
      ]),
    ).toEqual({ kind: "read", rulesets: [] });
  });

  test("BYPASS_JQ lets one App bypass a ruleset that requires signed commits alone, on this repository's own", async () => {
    const answer = await jq(BYPASS_JQ, "signatures-ruleset.json");

    expect(answer).toBe("signatures\n");
    expect(bypassOf([{ id: "17702702", answer: { kind: "ok", stdout: answer } }])).toEqual({
      kind: "read",
      rulesets: [],
    });
  });

  test("BYPASS_JQ counts an App that bypasses a ruleset holding more than signed commits", async () => {
    const ruleset = parseRuleset(await Bun.file(join(FIXTURES, "signatures-ruleset.json")).text());
    const wider = { ...ruleset, rules: [...ruleset.rules, { type: "non_fast_forward" }] };
    const two = { ...ruleset, bypass_actors: [...ruleset.bypass_actors, ...ruleset.bypass_actors] };

    const role = {
      ...ruleset,
      bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
    };

    for (const [body, count] of [
      [wider, "1"],
      [two, "2"],
      [role, "1"],
    ] as const) {
      const result = await run(["jq", "-r", BYPASS_JQ], { stdin: JSON.stringify(body) });

      expect(result.kind === "exited" ? result.stdout : "").toBe(`${count}\n`);
    }
  });

  test("ACTIONS_JQ reads whether Actions runs and which actions it allows", async () => {
    expect(
      actionsOf({ kind: "ok", stdout: await jq(ACTIONS_JQ, "trial-actions-permissions.json") }),
    ).toEqual({ kind: "read", enabled: true, allowed: "all" });
  });
});
