import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run } from "../lib/platform/process.ts";
import { LABELS } from "./gh.ts";

const LIMIT_PATH = "repos/o/r/interaction-limits";

/**
 * GitHub for one repository that lacks nothing but its interaction limit: answers each read from a file of its
 * directory, and keeps in `limit.json` the limit a PUT sets, which ends on `FAKE_GH_ENDS`.
 */
const FAKE_GH = `#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
echo "$*" >>calls
path="" filter=. method=GET
while (( $# > 0 )); do
  case "$1" in
    --jq) filter="$2"; shift ;;
    -X) method="$2"; shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
case "$method $path" in
  "GET repos/o/r") jq -r "$filter" repository.json ;;
  "GET repos/o/r/labels") jq -r "$filter" labels.json ;;
  "GET repos/o/r/rules/branches/main") jq -r "$filter" rules.json ;;
  "GET repos/o/r/environments/factory") echo '{"deployment_branch_policy":{"custom_branch_policies":true}}' | jq -r "$filter" ;;
  "GET repos/o/r/environments/factory/deployment-branch-policies") echo '{"branch_policies":[{"name":"main","type":"branch"}]}' | jq -r "$filter" ;;
  "GET ") [[ "$(tail -n 1 calls)" == "secret list --env factory "* ]] || exit 1 ;;
  "GET ${LIMIT_PATH}") [[ ! -f limit.json ]] || cat limit.json ;;
  "PUT ${LIMIT_PATH}")
    jq -c --arg ends "$FAKE_GH_ENDS" '{limit, origin: "repository", expires_at: $ends}' >limit.json
    cat limit.json
    ;;
  *) echo "unexpected call: $method $path" >&2; exit 1 ;;
esac
`;

const RULES = [
  {
    type: "required_status_checks",
    parameters: {
      required_status_checks: ["test", "review", "owner-gate"].map((context) => ({
        context,
        integration_id: 15368,
      })),
    },
  },
  { type: "pull_request", parameters: { required_review_thread_resolution: true } },
];

const inDays = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/u, "Z");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fake-github-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(join(dir, "labels.json"), JSON.stringify(LABELS));
  writeFileSync(join(dir, "rules.json"), JSON.stringify(RULES));
  repository(false);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function repository(isPrivate: boolean): void {
  writeFileSync(
    join(dir, "repository.json"),
    JSON.stringify({
      default_branch: "main",
      allow_auto_merge: true,
      allow_squash_merge: true,
      private: isPrivate,
    }),
  );
}

/** Runs `github.ts <action>` with the fake `gh`, whose PUT sets a limit that ends in `days`. */
async function github(
  action: string,
  days = 182,
  flags: readonly string[] = [],
): Promise<{ code: number; stdout: string }> {
  const script = join(import.meta.dir, "github.ts");

  const result = await run(["bun", script, action, "--repo", "o/r", ...flags], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}`, FAKE_GH_ENDS: inDays(days) },
  });

  if (result.kind !== "exited")
    throw new Error(`github.ts did not exit: ${JSON.stringify(result)}`);

  return { code: result.code, stdout: result.stdout };
}

const limit = (): string => readFileSync(join(dir, "limit.json"), "utf8");

const calls = (): string => readFileSync(join(dir, "calls"), "utf8");

const STEP = "let collaborators alone comment, open issues and open pull requests, for six months";

/** The factory's App as `apply --app-id` waits for it: the environment lists no secret. */
const UNSIGNED =
  "not yet      the check owner-gate (signed) from the App 7: the environment factory does not hold AGENTS_APP_ID and AGENTS_APP_KEY; run apply with --app-id again once they are in\n";

const IDENTICAL = "identical  every automatic step this token can read is in place\n";

describe("github.ts on a repository that lacks its interaction limit alone", () => {
  test("plan prints the step and writes nothing; apply sets it; a second apply leaves its end date", async () => {
    expect(await github("plan")).toEqual({
      code: 0,
      stdout: `would      ${STEP}: none is set\n`,
    });
    expect(existsSync(join(dir, "limit.json"))).toBe(false);

    expect(await github("apply")).toEqual({
      code: 0,
      stdout: `done       ${STEP}: none is set\n`,
    });

    const first = limit();

    expect(JSON.parse(first)).toMatchObject({ limit: "collaborators_only" });
    expect(await github("apply", 400)).toEqual({ code: 0, stdout: IDENTICAL });
    expect(limit()).toBe(first);
  });

  test("apply says the signed check still waits, beside a step it took and once nothing is left", async () => {
    expect(await github("apply", 182, ["--app-id", "7"])).toEqual({
      code: 0,
      stdout: `done       ${STEP}: none is set\n${UNSIGNED}`,
    });
    expect((await github("apply", 182, ["--app-id", "7"])).stdout).toBe(`${IDENTICAL}${UNSIGNED}`);
  });

  test("apply renews a limit close to its end, and fails when GitHub keeps the old end date", async () => {
    const soon = JSON.stringify({
      limit: "collaborators_only",
      origin: "repository",
      expires_at: inDays(10),
    });

    writeFileSync(join(dir, "limit.json"), soon);

    const kept = await github("apply", 10);

    expect(kept.code).toBe(1);
    expect(kept.stdout).toStartWith(`failed     ${STEP}: it ends on ${inDays(10).slice(0, 10)}: `);
    expect(kept.stdout).toContain(`gh api -X DELETE ${LIMIT_PATH}, then run apply again`);

    expect((await github("apply")).stdout).toStartWith(`done       ${STEP}: it ends on `);
    expect(await github("plan")).toEqual({ code: 0, stdout: IDENTICAL });
  });

  test("a private repository takes no step, and its limit is not read", async () => {
    repository(true);

    expect(await github("apply")).toEqual({ code: 0, stdout: IDENTICAL });
    expect(calls()).not.toContain("interaction-limits");
  });
});
