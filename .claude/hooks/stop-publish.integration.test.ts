import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

import { commit, git } from "./git.fixture.ts";

const HOOK = join(import.meta.dir, "stop-publish.ts");

const REPO_ROOT = join(import.meta.dir, "..", "..");

const PR_SKILL = join("github-flow", "skills", "pr");

const VALID_BODY = readFileSync(
  join(REPO_ROOT, PR_SKILL, "references", "bodies", "fix.md"),
  "utf8",
);

const SENT_BACK = "The working tree changed since the verify skill last ran.";

// Stands in for `claude -p --resume <id> --fork-session`: the nth call prints `answer-<n>.json` and keeps its
// question and the fork flag it saw.
const FAKE_CLAUDE = `#!/usr/bin/env bash
n=$(cat "$FAKE_DIR/asks" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" >"$FAKE_DIR/asks"
printf '%s\\n' "$*" >"$FAKE_DIR/argv-$n"
printf '%s' "\${@: -1}" >"$FAKE_DIR/question-$n"
printf '%s' "\${FACTORY_STOP_FORK:-}" >"$FAKE_DIR/flag-$n"
cat "$FAKE_DIR/answer-$n.json"
`;

// Stands in for gh: a GET of the pull requests prints pulls.json, else none; a POST keeps its input.
const FAKE_GH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE_DIR/gh.log"
if [ "$2" = "-X" ]; then
  cat >"$FAKE_DIR/created.json"
  echo '{"number":7}'
else
  cat "$FAKE_DIR/pulls.json" 2>/dev/null || echo '[]'
fi
`;

let base = "";

let project = "";

let fakes = "";

function fake(name: string, script: string): void {
  const path = join(base, "bin", name);

  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function answer(n: number, finished: boolean, body = VALID_BODY): void {
  const structured = { finished, title: finished ? "fix(lint): one parser of headings" : "", body };

  writeFileSync(join(fakes, `answer-${n}.json`), JSON.stringify({ structured_output: structured }));
}

function asks(): number {
  return existsSync(join(fakes, "asks")) ? Number(readFileSync(join(fakes, "asks"), "utf8")) : 0;
}

async function verifyHook(mode: string, input = "{}") {
  await $`bash .claude/hooks/require-verify.sh ${mode} < ${new Response(input)}`
    .cwd(project)
    .env({ ...process.env, CLAUDE_CODE_REMOTE: "true" })
    .quiet();
}

const verified = () =>
  verifyHook("record", JSON.stringify({ tool_name: "Skill", tool_input: { skill: "verify" } }));

/** The fields of Claude Code's Stop payload a test adds to the session's id and cwd. */
interface ExtraFields {
  background_tasks?: { type: string; status: string }[];
}

async function stop(env: Record<string, string> = {}, fields: ExtraFields = {}) {
  const payload = JSON.stringify({
    session_id: "session-1",
    cwd: project,
    stop_hook_active: false,
    ...fields,
  });

  const run = await $`bun ${HOOK} < ${new Response(payload)}`
    .cwd(project)
    .env({
      ...process.env,
      CLAUDE_CODE_REMOTE: "true",
      CLAUDE_PROJECT_DIR: project,
      FACTORY_STOP_FORK: "",
      FAKE_DIR: fakes,
      PATH: `${join(base, "bin")}:${process.env["PATH"] ?? ""}`,
      ...env,
    })
    .nothrow()
    .quiet();

  return { code: run.exitCode, stderr: run.stderr.toString() };
}

async function remoteBranches(): Promise<string> {
  return (await git(["branch", "--list"], join(base, "acme", "widgets.git"))).stdout.toString();
}

/** A commit on the session's branch, which the tree then holds. */
async function work(): Promise<void> {
  writeFileSync(join(project, "feature.ts"), "export const feature = 1;\n");
  await git(["add", "-A"], project);
  await commit(["-m", "feat: a feature"], project);
}

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "stop-publish-")));
  project = join(base, "project");
  fakes = join(base, "fakes");
  mkdirSync(join(base, "bin"));
  mkdirSync(fakes);
  fake("claude", FAKE_CLAUDE);
  fake("gh", FAKE_GH);
  mkdirSync(join(project, ".claude", "hooks"), { recursive: true });
  cpSync(
    join(REPO_ROOT, ".claude", "hooks", "require-verify.sh"),
    join(project, ".claude", "hooks", "require-verify.sh"),
  );
  cpSync(join(REPO_ROOT, PR_SKILL, "SKILL.md"), join(project, PR_SKILL, "SKILL.md"));
  cpSync(
    join(REPO_ROOT, PR_SKILL, "scripts", "check-pr.ts"),
    join(project, PR_SKILL, "scripts", "check-pr.ts"),
  );
  await git(["init", "-q", "-b", "dev"], project);
  await git(["add", "-A"], project);
  await commit(["-m", "init"], project);
  mkdirSync(join(base, "acme"));
  await git(["clone", "-q", "--bare", project, join(base, "acme", "widgets.git")], base);
  await git(["remote", "add", "origin", join(base, "acme", "widgets.git")], project);
  await git(["fetch", "-q", "origin"], project);
  await git(["switch", "-q", "-c", "feature/12-widgets"], project);
  await verifyHook("start");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("stop-publish", () => {
  test("sends an unverified tree back to verify, and asks no fork", async () => {
    await work();
    answer(1, true);

    const result = await stop();

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(SENT_BACK);
    expect(asks()).toBe(0);
    expect(await remoteBranches()).not.toContain("feature/12-widgets");
  });

  test("publishes a verified branch with the fork's title and body, through REST", async () => {
    await work();
    await verified();
    answer(1, true);

    const result = await stop();

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      "Pull request #7 of acme/widgets is open from feature/12-widgets",
    );
    expect(await remoteBranches()).toContain("feature/12-widgets");

    const argv = readFileSync(join(fakes, "argv-1"), "utf8");

    expect(argv).toContain("--resume session-1 --fork-session");
    expect(readFileSync(join(fakes, "flag-1"), "utf8")).toBe("1");
    expect(readFileSync(join(fakes, "question-1"), "utf8")).toContain("**Why** one sentence");
    expect(readFileSync(join(fakes, "gh.log"), "utf8")).toContain(
      "api -X POST repos/acme/widgets/pulls",
    );

    // SAFETY: created.json is the pull request payload the fake gh records from the hook's REST call, which carries a body.
    const created = JSON.parse(readFileSync(join(fakes, "created.json"), "utf8")) as {
      body: string;
    };

    expect(created).toMatchObject({
      title: "fix(lint): one parser of headings",
      head: "feature/12-widgets",
      base: "dev",
    });
    expect(created.body).toStartWith("Closes #412.");
    expect(created.body).toContain("<!-- opened_by: session-1 -->");
  });

  test("publishes nothing when the fork answers not finished", async () => {
    await work();
    await verified();
    answer(1, false);

    const result = await stop();

    expect(result.code).toBe(0);
    expect(asks()).toBe(1);
    expect(existsSync(join(fakes, "created.json"))).toBe(false);
    expect(await remoteBranches()).not.toContain("feature/12-widgets");
  });

  test("asks no fork with nothing ahead of dev", async () => {
    answer(1, true);

    const result = await stop();

    expect(result.code).toBe(0);
    expect(asks()).toBe(0);
  });

  test("asks no fork with a dirty tree, nor on dev", async () => {
    await work();
    writeFileSync(join(project, "draft.ts"), "export {};\n");
    await verified();
    answer(1, true);

    expect((await stop()).code).toBe(0);

    rmSync(join(project, "draft.ts"));
    await git(["switch", "-q", "-C", "dev"], project);
    await verified();

    expect((await stop()).code).toBe(0);
    expect(asks()).toBe(0);
  });

  test("asks no fork while a subagent of the session still runs", async () => {
    await work();
    await verified();
    answer(1, true);

    const result = await stop({}, { background_tasks: [{ type: "subagent", status: "running" }] });

    expect(result.code).toBe(0);
    expect(asks()).toBe(0);
    expect(existsSync(join(fakes, "created.json"))).toBe(false);
    expect(await remoteBranches()).not.toContain("feature/12-widgets");
  });

  test("asks no fork when a pull request was already opened from the branch", async () => {
    await work();
    await verified();
    answer(1, true);
    writeFileSync(
      join(fakes, "pulls.json"),
      '[{"number":3,"state":"closed","merged_at":"2026-12-01T00:00:00Z"}]',
    );

    const result = await stop();

    expect(result.code).toBe(0);
    expect(asks()).toBe(0);
    expect(readFileSync(join(fakes, "gh.log"), "utf8")).toContain(
      "repos/acme/widgets/pulls?state=all&head=acme%3Afeature%2F12-widgets",
    );
  });

  test("asks the fork again with the findings of a refused body", async () => {
    await work();
    await verified();
    answer(1, true, "Closes #12.\n\n**Why** a reason.\n");
    answer(2, true);

    const result = await stop();

    expect(result.code).toBe(2);
    expect(asks()).toBe(2);
    expect(readFileSync(join(fakes, "question-2"), "utf8")).toContain("missing");
    expect(existsSync(join(fakes, "created.json"))).toBe(true);
  });

  test("publishes nothing when the fork's body is refused twice", async () => {
    await work();
    await verified();
    answer(1, true, "**Why** a reason.\n");
    answer(2, true, "**Why** a reason.\n");

    const result = await stop();

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("check-pr.ts refused the fork's body 2 times");
    expect(existsSync(join(fakes, "created.json"))).toBe(false);
    expect(await remoteBranches()).not.toContain("feature/12-widgets");
  });

  test("does nothing in the fork's own Stop, an unverified tree too", async () => {
    await work();
    answer(1, true);

    const result = await stop({ FACTORY_STOP_FORK: "1" });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(asks()).toBe(0);
  });

  test("does nothing outside a cloud session", async () => {
    await work();
    await verified();
    answer(1, true);

    expect((await stop({ CLAUDE_CODE_REMOTE: "" })).code).toBe(0);
    expect(asks()).toBe(0);
  });
});
