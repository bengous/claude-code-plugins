import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

/**
 * The identities the owner's agents write under, replayed through the workflows' own shell: their pull request is judged
 * as the owner's own, and none of their labels or comments is a move of his. Each step runs as `dev` holds it, against a gh
 * that answers from the events and comments the test writes. Beside it, the factory's App, whose release alone passes.
 */

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, string>>;
}

interface Job {
  readonly if?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}

const AGENT = "bengous-local-agents[bot]";

const OWNER = "bengous";

/** The app a write came through, `null` when a person wrote it. */
type App = { readonly slug: string } | null;

const APP: App = { slug: "bengous-local-agents" };

/** An identity of the owner's agents: its login, its account's id, and the app its writes come through. */
interface Identity {
  readonly login: string;
  readonly id: string;
  readonly app: App;
}

const CLOUD_AGENT_ID = "372393282";

const LOCAL: Identity = { login: AGENT, id: "1", app: APP };

/** The account of his cloud sessions writes through Claude's App, or through none when a browser is signed in to it. */
const CLOUD: Identity = {
  login: "bengous-cloud-agents",
  id: CLOUD_AGENT_ID,
  app: { slug: "claude" },
};

const IDENTITIES: readonly Identity[] = [LOCAL, CLOUD, { ...CLOUD, app: null }];

async function jobOf(file: string, job: string): Promise<Job> {
  const workflow: Workflow = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows", file)).text(),
  );

  return workflow.jobs[job] ?? {};
}

function stepOf(job: Job, find: (step: Step) => boolean): string {
  const script = job.steps?.find(find)?.run;

  if (script === undefined) throw new Error("no such step");

  return script;
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agent-identity-"));
  // A gh that answers `gh api` through the call's own `--jq` filter from the files the test wrote, and takes every write.
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      'path=""; filter=.',
      'while [ $# -gt 0 ]; do case "$1" in -X) exit 0 ;; --jq) filter=$2; shift ;; repos/*) path=$1 ;; esac; shift; done',
      'case "$path" in',
      '  "repos/$REPO/pulls/$PR") file=$DIR/pull.json ;;',
      '  "repos/$REPO/pulls/$PR/commits"*) file=$DIR/commits.json ;;',
      '  "repos/$REPO/issues/$PR/labels"*) file=$DIR/labels.json ;;',
      '  "repos/$REPO/issues/$PR/events"*) file=$DIR/events.json ;;',
      '  "repos/$REPO/issues/$PR/comments"*) file=$DIR/comments.json ;;',
      "  *) exit 0 ;;",
      "esac",
      '[ -f "$file" ] || exit 0',
      'exec jq -r "$filter" "$file"',
      "",
    ].join("\n"),
  );
  // The reader of the owner's comment on his brief, which says no: no brief approved these heads.
  writeFileSync(join(dir, "bun"), "#!/usr/bin/env bash\nexit 1\n");
  chmodSync(join(dir, "gh"), 0o755);
  chmodSync(join(dir, "bun"), 0o755);
  writeFileSync(join(dir, "pull.json"), JSON.stringify({ head: { sha: "abc" } }));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly outputs: Readonly<Record<string, string>>;
}

function run(script: string, env: Readonly<Record<string, string | undefined>>): Run {
  const output = join(dir, "output");
  writeFileSync(output, "");

  const done = Bun.spawnSync(["bash", "-c", script], {
    env: {
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      DIR: dir,
      GITHUB_OUTPUT: output,
      REPO: "bengous/claude-code-plugins",
      PR: "7",
      ISSUE: "7",
      HEAD: "abc",
      // A value GitHub fills in, such as `${{ github.repository }}`, keeps the test's own.
      ...Object.fromEntries(
        Object.entries(env).filter(([, value]) => value?.includes("${{") !== true),
      ),
    },
  });

  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );

  return { code: done.exitCode, out: done.stdout.toString(), outputs };
}

function events(
  ...moves: readonly { event: string; label: string; login: string; app: App }[]
): void {
  writeFileSync(
    join(dir, "events.json"),
    JSON.stringify(
      moves.map((move, i) => ({
        event: move.event,
        created_at: `2026-12-06T1${i}:00:00Z`,
        label: { name: move.label },
        actor: { login: move.login },
        performed_via_github_app: move.app,
      })),
    ),
  );
}

const by = ({ login, app }: Identity, event: string, label: string) => ({
  event,
  label,
  login,
  app,
});

const byOwner = (event: string, label: string) => ({ event, label, login: OWNER, app: null });

test("the gate and the review name the agents' identities, the bot and the cloud account's id", async () => {
  const [gate, read] = await Promise.all([
    jobOf("owner-gate.yml", "owner-gate"),
    jobOf("review.yml", "read"),
  ]);

  expect(gate.env?.["AGENT"]).toBe(AGENT);
  expect(read.env?.["AGENT"]).toBe(AGENT);
  expect(gate.env?.["CLOUD_AGENT_ID"]).toBe(CLOUD_AGENT_ID);
  expect(read.env?.["CLOUD_AGENT_ID"]).toBe(CLOUD_AGENT_ID);
});

test("the review action takes the agents' pull request, which it refuses from a bot it is not told of", async () => {
  const read = await jobOf("review.yml", "read");

  const models = (read.steps ?? []).filter((step) =>
    step.uses?.startsWith("anthropics/claude-code-action"),
  );

  expect(models.length).toBeGreaterThan(0);

  for (const model of models) {
    // The action names a bot without its `[bot]`.
    const allowed = (model.with?.["allowed_bots"] ?? "").split(",").map((bot) => bot.trim());

    expect(allowed).toContain(AGENT.replace(/\[bot\]$/u, ""));
    expect(allowed).toContain("renovate");
  }
});

test("the agents' pull request starts the classifier and the review, as the owner's own does", async () => {
  const [gate, read] = await Promise.all([
    jobOf("owner-gate.yml", "owner-gate"),
    jobOf("review.yml", "read"),
  ]);

  events();

  const renamed = { ...CLOUD, login: "another-name" };

  for (const { login, id } of [{ login: OWNER, id: "2" }, LOCAL, CLOUD, renamed]) {
    const env = { AUTHOR: login, AUTHOR_ID: id, OWNER, AGENT };

    expect(
      run(
        stepOf(gate, (step) => step.id === "start"),
        { ...gate.env, ...env },
      ).outputs,
    ).toEqual({ by: "author" });
    expect(
      run(
        stepOf(read, (step) => step.id === "start"),
        { ...read.env, ...env },
      ).outputs["started"],
    ).toBe("true");
  }
});

test("the agents' ready label starts no review of a pull request nobody of the owner's opened", async () => {
  const [gate, read] = await Promise.all([
    jobOf("owner-gate.yml", "owner-gate"),
    jobOf("review.yml", "read"),
  ]);

  // Someone who took the cloud account's name is not it: the id says who wrote.
  const env = { AUTHOR: CLOUD.login, AUTHOR_ID: "3", OWNER, AGENT };

  for (const identity of IDENTITIES) {
    events(by(identity, "labeled", "ready"));

    expect(
      run(
        stepOf(gate, (step) => step.id === "start"),
        { ...gate.env, ...env },
      ).outputs,
    ).toEqual({ by: "" });
    expect(
      run(
        stepOf(read, (step) => step.id === "start"),
        { ...read.env, ...env },
      ).outputs["started"],
    ).toBe("false");
  }

  events(byOwner("labeled", "ready"));

  expect(
    run(
      stepOf(gate, (step) => step.id === "start"),
      { ...gate.env, ...env },
    ).outputs,
  ).toEqual({ by: "label" });
});

test("the agents' human-approved approves nothing, the owner's does", async () => {
  const gate = await jobOf("owner-gate.yml", "owner-gate");
  const hold = stepOf(gate, (step) => step.name?.startsWith("Hold a human change") === true);

  const env = {
    ...gate.env,
    TIER: "human",
    REASON: "a change to the review",
    SUPERSEDED: "false",
    BY: "author",
    VOUCHED: "0",
  };

  writeFileSync(join(dir, "labels.json"), JSON.stringify([{ name: "human-approved" }]));

  for (const identity of IDENTITIES) {
    events(by(identity, "labeled", "human-approved"));
    const agent = run(hold, env);

    expect(agent.code).toBe(1);
    expect(agent.out).toContain(`::error::Tier human: ${OWNER} adds the human-approved label`);
  }

  events(byOwner("labeled", "human-approved"));
  const owner = run(hold, env);

  expect(owner.code).toBe(0);
  expect(owner.out).toContain(`Approved by ${OWNER}.`);
});

test("a pull request no move of the owner started waits for him, a release with what it publishes", async () => {
  const gate = await jobOf("owner-gate.yml", "owner-gate");
  const hold = stepOf(gate, (step) => step.name?.startsWith("Hold a human change") === true);

  const verdict = (release: string) =>
    run(hold, {
      ...gate.env,
      TIER: "low",
      REASON: "past the floor",
      SUPERSEDED: "false",
      BY: "",
      RELEASE_REASON: release,
      VOUCHED: "0",
    });

  writeFileSync(join(dir, "labels.json"), "[]");
  events();

  expect(verdict("a release, which publishes atlas 0.2.4")).toMatchObject({
    code: 1,
    out: expect.stringContaining("::notice title=Tier human::a release, which publishes atlas"),
  });
  expect(verdict("")).toMatchObject({
    code: 1,
    out: expect.stringContaining(`no move of ${OWNER} started this pull request`),
  });

  writeFileSync(join(dir, "labels.json"), JSON.stringify([{ name: "human-approved" }]));
  events(byOwner("labeled", "human-approved"));

  expect(verdict("a release, which publishes atlas 0.2.4").code).toBe(0);
});

test("the agents' comment and label removal restart no pull request the factory stopped", async () => {
  const review = await jobOf("review.yml", "review");
  const hold = stepOf(review, (step) => step.name === "Hold a pull request the factory stopped");
  writeFileSync(join(dir, "labels.json"), "[]");

  const comment = (login: string, app: App) =>
    writeFileSync(
      join(dir, "comments.json"),
      JSON.stringify([
        { created_at: "2026-12-06T12:00:00Z", user: { login }, performed_via_github_app: app },
      ]),
    );

  for (const identity of IDENTITIES) {
    events(
      { event: "labeled", label: "needs-human", login: "github-actions[bot]", app: null },
      by(identity, "unlabeled", "needs-human"),
    );
    comment(identity.login, identity.app);
    const agent = run(hold, { ...review.env });

    expect(agent.code).toBe(1);
    expect(agent.out).toContain("::error::needs-human: the factory stopped this pull request.");
  }

  comment(OWNER, null);

  expect(run(hold, { ...review.env }).code).toBe(0);
});

test("the agents' ready label starts no Worker; the owner's starts one on the agents' issue", async () => {
  const dispatch = await jobOf("dispatch.yml", "dispatch");
  const ready = stepOf(dispatch, (step) => step.name === "The issue the owner labeled ready");
  const env = { ...dispatch.env, STOPPED: "false" };

  // The job runs only on a label the owner's login added, on an issue he or his agents opened.
  expect(dispatch.if).toContain("github.event.sender.login == 'bengous' &&");
  expect(dispatch.if).toContain(
    `(github.event.issue.user.login == 'bengous' || github.event.issue.user.login == '${AGENT}' || github.event.issue.user.id == ${CLOUD_AGENT_ID})`,
  );

  for (const identity of IDENTITIES) {
    events(by(identity, "labeled", "ready"));
    const agent = run(ready, env);

    expect(agent.code).toBe(1);
    expect(agent.out).toContain(`::error::The ready label on #7 was not added by ${OWNER}.`);
  }

  events(byOwner("labeled", "ready"));

  expect(run(ready, env).code).toBe(0);
});
