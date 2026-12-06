import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Workflow {
  readonly jobs: Readonly<
    Record<string, { readonly steps?: readonly { readonly run?: string }[] }>
  >;
}

/** The trunk-red workflow of this repository, and the template other repositories get. */
const WORKFLOWS = [
  ".github/workflows/trunk-red.yml",
  "factory/templates/repo/.github/workflows/trunk-red.yml",
] as const;

let bin = "";

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "trunk-red-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

interface Issue {
  readonly number: number;
  readonly labels: readonly { readonly name: string }[];
  readonly user: { readonly login: string };
  readonly state_reason?: string;
  readonly closed_at?: string;
  readonly closed_by?: { readonly login: string };
}

interface IssueEvent {
  readonly id: number;
  readonly event: string;
  readonly label: { readonly name: string };
  readonly actor: { readonly login: string };
  readonly performed_via_github_app: { readonly slug: string } | null;
}

interface Run {
  readonly conclusion: string;
  readonly id: number;
  readonly head_sha: string;
  readonly html_url: string;
}

interface Fixtures {
  /** The newest completed CI run, as the runs endpoint answers. */
  readonly newest: Run;
  readonly open?: readonly Issue[];
  /** The open issues labelled blocked-by-trunk, as the issues endpoint answers that label. */
  readonly waiting?: readonly Issue[];
  /** Each issue's events, by its number, as the events endpoint answers. */
  readonly events?: Readonly<Record<number, readonly IssueEvent[]>>;
  readonly closed?: readonly Issue[];
}

const GREEN: Run = {
  conclusion: "success",
  id: 11,
  head_sha: "abcdef123",
  html_url: "https://ci/11",
};

function issue(
  number: number,
  labels: readonly string[],
  closed: Pick<Issue, "state_reason" | "closed_at" | "closed_by"> = {},
): Issue {
  return {
    number,
    labels: labels.map((name) => ({ name })),
    user: { login: "github-actions[bot]" },
    ...closed,
  };
}

/** Runs the job's step with a `gh` that records its calls and answers each endpoint from `fixtures`
 * through the step's own `--jq` filter, and a `curl` that records the fire. */
async function runStep(
  fixtures: Fixtures,
  file: string = WORKFLOWS[0],
): Promise<{ code: number; calls: string[]; out: string }> {
  // A template's placeholders, such as `{{BRANCH}}`, are no YAML: each reads as `__BRANCH__` here.
  const text = await Bun.file(join(import.meta.dir, "../..", file)).text();
  const workflow: Workflow = parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__"));

  const script = workflow.jobs["trunk-red"]?.steps?.[0]?.run ?? "";
  const calls = join(bin, "calls");

  const data = (
    name: string,
    value:
      | { readonly workflow_runs: readonly Run[] }
      | readonly Issue[]
      | { readonly number: number }
      | readonly IssueEvent[],
  ): string => {
    const path = join(bin, `${name}.json`);
    writeFileSync(path, JSON.stringify(value));

    return path;
  };

  const runs = data("runs", { workflow_runs: [fixtures.newest] });
  const open = data("open", fixtures.open ?? []);
  const closed = data("closed", fixtures.closed ?? []);
  const waiting = data("waiting", fixtures.waiting ?? []);
  const created = data("created", { number: 9 });

  for (const [number, events] of Object.entries(fixtures.events ?? {})) {
    data(`events-${number}`, events);
  }

  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
line="gh $*"
printf '%s' "$line" | tr '\n' ' ' >> "${calls}"
echo >> "${calls}"
filter=.
while [ $# -gt 0 ]; do [ "$1" = --jq ] && filter=$2; shift; done
case "$line" in
  *"/events?"*) n=\${line#*issues/}; file=${bin}/events-\${n%%/*}.json ;;
  *"status=completed"*) file=${runs} ;;
  *"labels=blocked-by-trunk"*) file=${waiting} ;;
  *"state=open"*) file=${open} ;;
  *"state=closed"*) file=${closed} ;;
  *"status=success"*) echo '{"workflow_runs":[]}' > ${bin}/none.json; file=${bin}/none.json ;;
  *"-X POST repos/o/r/issues -f"*) file=${created} ;;
  *) exit 0 ;;
esac
jq -r "$filter" "$file"
`,
  );
  writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash\necho "curl" >> "${calls}"\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "curl"), 0o755);

  const step = Bun.spawn(["bash", "-c", script], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"]}`,
      REPO: "o/r",
      OWNER: "owner",
      BRANCH: "dev",
      WORKFLOW: "5",
      CI: "CI",
      FIRE_URL: "https://fire",
      FIRE_TOKEN: "t",
      RUNNER_TEMP: bin,
      GITHUB_OUTPUT: join(bin, "output"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [out, err] = await Promise.all([
    new Response(step.stdout).text(),
    new Response(step.stderr).text(),
  ]);

  const code = await step.exited;
  const recorded = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];

  return { code, calls: recorded, out: `${out}${err}` };
}

test("a green newest run closes the open trunk-red issue as not planned, with a comment that names the run", async () => {
  const { code, calls } = await runStep({
    newest: GREEN,
    open: [issue(4, ["trunk-red", "ready"])],
  });

  expect(code).toBe(0);
  expect(calls).toContainEqual(
    "gh api -X POST repos/o/r/issues/4/comments --silent -f body=The CI workflow is green on dev at abcdef1: https://ci/11. No repair is needed, and this issue closes as not planned.",
  );
  expect(calls).toContainEqual(
    "gh api -X PATCH repos/o/r/issues/4 -f state=closed -f state_reason=not_planned --silent",
  );
});

test("a green newest run leaves an issue a session is working on to its pull request", async () => {
  const { code, calls } = await runStep({
    newest: GREEN,
    open: [issue(4, ["trunk-red", "in-progress"]), issue(6, ["trunk-red", "blocked"])],
  });

  expect(code).toBe(0);
  expect(calls.filter((call) => call.includes("repos/o/r/issues/4"))).toEqual([]);
  expect(calls).toContainEqual(
    "gh api -X PATCH repos/o/r/issues/6 -f state=closed -f state_reason=not_planned --silent",
  );
});

test("a cancelled newest run proves nothing and closes nothing", async () => {
  const { code, calls, out } = await runStep({
    newest: { ...GREEN, conclusion: "cancelled" },
    open: [issue(4, ["trunk-red", "ready"])],
  });

  expect(code).toBe(0);
  expect(out).toContain("dev is not red: the newest CI run concluded cancelled.");
  expect(calls).toHaveLength(1);
});

test("an issue a green run closed is no repair: the next red run opens a ready issue and fires the routine", async () => {
  const { code, calls } = await runStep({
    newest: { ...GREEN, conclusion: "failure" },
    closed: [
      issue(4, ["trunk-red"], {
        state_reason: "not_planned",
        closed_at: "2026-11-01T00:00:00Z",
        closed_by: { login: "github-actions[bot]" },
      }),
      issue(5, ["trunk-red"], {
        state_reason: "not_planned",
        closed_at: "2026-11-02T00:00:00Z",
        closed_by: { login: "github-actions[bot]" },
      }),
    ],
  });

  expect(code).toBe(0);
  expect(calls.find((call) => call.startsWith("gh api -X POST repos/o/r/issues -f"))).toContain(
    "labels[]=ready",
  );
  expect(calls).toContain("curl");
});

test.each(WORKFLOWS)(
  "%s: two repair issues closed by anyone else, as not planned too, stop the repairs",
  async (file) => {
    const { code, calls } = await runStep(
      {
        newest: { ...GREEN, conclusion: "failure" },
        closed: [
          issue(4, ["trunk-red"], {
            state_reason: "not_planned",
            closed_at: "2026-11-01T00:00:00Z",
            closed_by: { login: "owner" },
          }),
          issue(5, ["trunk-red"], {
            state_reason: "completed",
            closed_at: "2026-11-02T00:00:00Z",
            closed_by: { login: "owner" },
          }),
        ],
      },
      file,
    );

    expect(code).toBe(0);
    expect(calls.find((call) => call.startsWith("gh api -X POST repos/o/r/issues -f"))).toContain(
      "labels[]=needs-human",
    );
    expect(calls).not.toContain("curl");
  },
);

function ready(login: string, app: IssueEvent["performed_via_github_app"] = null): IssueEvent {
  return {
    id: 1,
    event: "labeled",
    label: { name: "ready" },
    actor: { login },
    performed_via_github_app: app,
  };
}

function owners(number: number, labels: readonly string[]): Issue {
  return { ...issue(number, labels), user: { login: "owner" } };
}

test("a green newest run puts an issue blocked by the red trunk back to work, once", async () => {
  const { code, calls } = await runStep({
    newest: GREEN,
    waiting: [owners(7, ["blocked", "blocked-by-trunk"])],
    events: { 7: [ready("owner")] },
  });

  expect(code).toBe(0);

  // The writes and the fire, in order; the read of the issue's events is not one.
  const seven = calls.filter(
    (call) =>
      (call.includes("repos/o/r/issues/7") && !call.includes("/events?")) || call === "curl",
  );

  expect(seven).toEqual([
    "gh api -X POST repos/o/r/issues/7/labels -f labels[]=ready --silent",
    "gh api -X POST repos/o/r/issues/7/comments --silent -f body=The CI workflow is green on dev at abcdef1: https://ci/11. This issue goes back to work.",
    "curl",
    "gh api -X DELETE repos/o/r/issues/7/labels/blocked-by-trunk --silent",
    "gh api -X DELETE repos/o/r/issues/7/labels/blocked --silent",
  ]);
});

test("a green newest run leaves an issue blocked for another reason blocked", async () => {
  const { code, calls } = await runStep({
    newest: GREEN,
    // The endpoint filters by label; the step reads the label again.
    waiting: [owners(8, ["blocked"])],
  });

  expect(code).toBe(0);
  expect(calls.filter((call) => call.includes("repos/o/r/issues/8"))).toEqual([]);
  expect(calls).not.toContain("curl");
});

test("a green newest run with no issue blocked by the trunk fires nothing", async () => {
  const { code, calls } = await runStep({ newest: GREEN });

  expect(code).toBe(0);
  expect(calls).not.toContain("curl");
  expect(calls.filter((call) => call.includes("-X "))).toEqual([]);
});

test("a red newest run restarts no issue blocked by the trunk", async () => {
  const { calls } = await runStep({
    newest: { ...GREEN, conclusion: "failure" },
    open: [issue(3, ["trunk-red", "in-progress"])],
    waiting: [owners(7, ["blocked", "blocked-by-trunk"])],
  });

  expect(calls.filter((call) => call.includes("repos/o/r/issues/7"))).toEqual([]);
});

test("a green newest run leaves blocked an issue the owner never handed to the factory", async () => {
  const { code, calls, out } = await runStep({
    newest: GREEN,
    waiting: [owners(7, ["blocked", "blocked-by-trunk"])],
    // A ready added through an app under the owner's login, and one of another user: neither hands it over.
    events: { 7: [ready("owner", { slug: "claude" }), ready("triager")] },
  });

  expect(code).toBe(0);
  expect(
    calls.filter((call) => call.includes("repos/o/r/issues/7") && !call.includes("/events?")),
  ).toEqual([]);
  expect(calls).not.toContain("curl");
  expect(out).toContain("#7 carries blocked-by-trunk but owner never handed it to the factory");
});

test("a repair issue this repository's workflows labelled ready goes back to work", async () => {
  const { calls } = await runStep({
    newest: GREEN,
    waiting: [issue(8, ["trunk-red", "in-progress", "blocked", "blocked-by-trunk"])],
    events: { 8: [ready("github-actions[bot]")] },
  });

  expect(calls).toContainEqual(
    "gh api -X POST repos/o/r/issues/8/labels -f labels[]=ready --silent",
  );
  expect(calls).toContain("curl");
});
