import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

/** The steps of `dispatch.yml` a `ready` label runs, this repository's and the one the factory installs. */
const WORKFLOWS = [
  ".github/workflows/dispatch.yml",
  "factory/templates/repo/.github/workflows/dispatch.yml",
] as const;

interface Step {
  readonly id?: string;
  readonly uses?: string;
  readonly run?: string;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

/** An event of the issue, as `GET /repos/{repo}/issues/{n}/events` returns it, the fields the step reads. */
interface IssueEvent {
  readonly event: "labeled";
  readonly label: { readonly name: string };
  readonly actor: { readonly login: string };
  readonly performed_via_github_app: { readonly slug: string } | null;
}

const ready = (login: string, app: IssueEvent["performed_via_github_app"] = null): IssueEvent => ({
  event: "labeled",
  label: { name: "ready" },
  actor: { login },
  performed_via_github_app: app,
});

const OFF = "gh api -X DELETE repos/o/r/issues/7/labels/needs-human --silent";

let bin = "";

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "dispatch-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

/**
 * Runs the label's steps up to the fire with a `gh` that answers the issue's events, and records its writes and the
 * fire. `gone`: the issue lost its `needs-human` since the event, and GitHub refuses to take it off.
 */
async function dispatch(
  file: string,
  event: IssueEvent,
  stopped: boolean,
  gone = false,
): Promise<{ readonly code: number | null; readonly calls: readonly string[] }> {
  // A template's placeholders, such as `{{OWNER}}`, are no YAML: each reads as `__OWNER__` here.
  const text = await Bun.file(join(import.meta.dir, "../..", file)).text();
  const workflow: Workflow = parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__"));

  const scripts = (workflow.jobs["dispatch"]?.steps ?? []).flatMap(({ run }) =>
    run === undefined || run.startsWith("bun ") ? [] : [run],
  );

  const calls = join(bin, "calls");

  writeFileSync(join(bin, "events.json"), JSON.stringify([event]));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
case "$*" in *"-X "*) echo "gh $*" >> "${calls}"; exit ${gone ? 1 : 0} ;; esac
while [ $# -gt 0 ]; do [ "$1" = --jq ] && filter=$2; shift; done
jq -r "$filter" "${bin}/events.json"
`,
  );
  writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash\necho curl >> "${calls}"\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "curl"), 0o755);

  let code: number | null = 0;

  for (const script of scripts) {
    code = Bun.spawnSync(["bash", "-c", script], {
      env: {
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        REPO: "o/r",
        OWNER: "owner",
        ISSUE: "7",
        STOPPED: String(stopped),
        FIRE_URL: "https://fire.test",
        FIRE_TOKEN: "token",
        GITHUB_OUTPUT: join(bin, "output"),
      },
    }).exitCode;

    if (code !== 0) break;
  }

  return {
    code,
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
  };
}

describe.each([...WORKFLOWS])("%s", (file) => {
  test("the owner's ready on an issue a session stopped on takes needs-human off, then fires the routine", async () => {
    expect(await dispatch(file, ready("owner"), true)).toEqual({ code: 0, calls: [OFF, "curl"] });
  });

  test("needs-human he took off by hand before the run holds no fire back", async () => {
    expect(await dispatch(file, ready("owner"), true, true)).toEqual({
      code: 0,
      calls: [OFF, "curl"],
    });
  });

  test("his ready on any other issue only fires the routine", async () => {
    expect(await dispatch(file, ready("owner"), false)).toEqual({ code: 0, calls: ["curl"] });
  });

  test("a ready he did not add himself takes nothing off and fires nothing", async () => {
    for (const event of [ready("owner", { slug: "claude" }), ready("triager")]) {
      // oxlint-disable-next-line no-await-in-loop -- each run writes the same files.
      expect(await dispatch(file, event, true)).toEqual({ code: 1, calls: [] });
    }
  });
});
