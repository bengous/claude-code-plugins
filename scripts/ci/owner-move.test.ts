import { expect, test } from "bun:test";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly uses?: string;
  readonly if?: string;
  readonly run?: string;
  readonly env?: Readonly<Record<string, string>>;
}

interface Job {
  readonly name?: string;
  readonly if?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly outputs?: Readonly<Record<string, string>>;
  readonly "timeout-minutes"?: number;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}

async function jobOf(file: string, job: string): Promise<Job> {
  const workflow: Workflow = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows", file)).text(),
  );

  return workflow.jobs[job] ?? {};
}

/** The review's job that decides whose move started a pull request, before a model reads it. */
const review = (): Promise<Job> => jobOf("review.yml", "turn");

const reviewVerdict = (): Promise<Job> => jobOf("review.yml", "review");

const gate = (): Promise<Job> => jobOf("owner-gate.yml", "owner-gate");

/** A script's lines, trimmed, so a block compares as text whatever its indentation. */
function lines(script: string | undefined): string {
  return (script ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
}

function startOf(job: Job): string {
  return lines(job.steps?.find((step) => step.id === "start")?.run);
}

/** What decides whose move started a pull request, up to where each workflow does its own with it. */
function moves(job: Job): string {
  const script = startOf(job);
  const end = script.indexOf('if [ "$last" = "labeled true $OWNER" ]; then ready=true; fi');

  return end === -1 ? "" : script.slice(0, script.indexOf("\n", end));
}

test("the review and the gate read the same author, commits and label, word for word", async () => {
  const [read, judge] = await Promise.all([review(), gate()]);

  expect(moves(judge)).toBe(moves(read));
  expect(judge.env?.["AUTHOR"]).toBe(read.env?.["AUTHOR"]);
  expect(judge.env?.["OWNER"]).toBe(read.env?.["OWNER"]);
  expect(judge.env?.["AGENT"]).toBe(read.env?.["AGENT"]);
  expect(judge.env?.["AUTHOR_ID"]).toBe(read.env?.["AUTHOR_ID"]);
  expect(judge.env?.["CLOUD_AGENT_ID"]).toBe(read.env?.["CLOUD_AGENT_ID"]);
});

test("the moves: the owner's login, Renovate's own commits, his ready label with no app behind it", async () => {
  const read = await review();
  const shared = moves(read);

  expect(read.env?.["AUTHOR"]).toBe("${{ github.event.pull_request.user.login }}");
  expect(read.env?.["AUTHOR_ID"]).toBe("${{ github.event.pull_request.user.id }}");
  expect(read.env?.["OWNER"]).toBe("bengous");
  expect(shared).toContain('if [ "$AUTHOR" = "$OWNER" ]; then\nwho=owner');
  expect(shared).toContain(
    'elif [ "$AUTHOR" = "$AGENT" ] || [ "$AUTHOR_ID" = "$CLOUD_AGENT_ID" ]; then\nwho=agent',
  );
  expect(shared).toContain('elif [ "$AUTHOR" = "renovate[bot]" ]; then');
  expect(shared).toContain(
    'select((.author.login == "renovate[bot]" and .committer.login == "web-flow" and .commit.verification.verified == true) | not)',
  );
  expect(shared).toContain('if [ "$foreign" -eq 0 ]; then who=renovate; fi');
  expect(shared).toContain('.label.name == "ready"');
  expect(shared).toContain('"\\(.event) \\(.performed_via_github_app == null) \\(.actor.login)"');
});

test("the reviewer runs on the owner's or his agents' pull request, his ready label or a held update, and on nothing else", async () => {
  const [read, look, round] = await Promise.all([
    review(),
    jobOf("review.yml", "look"),
    jobOf("review.yml", "read"),
  ]);

  const reviewer = round.steps?.find((step) =>
    step.uses?.startsWith("anthropics/claude-code-action"),
  );

  expect(reviewer?.if).toBe("needs.turn.outputs.started == 'true'");
  expect(look.if).toStartWith("needs.turn.outputs.started == 'true' && ");
  expect(startOf(read)).toContain(
    'started=false\nif [ "$who" = owner ] || [ "$who" = agent ] || [ "$ready" = true ]; then started=true; fi',
  );
  expect(read.outputs?.["started"]).toBe("${{ steps.start.outputs.started }}");
});

test("a review no move started succeeds with a notice before it reads any verdict", async () => {
  const job = await reviewVerdict();

  const verdict = lines(
    job.steps?.find((step) => step.name?.startsWith("Fail while the review has findings"))?.run,
  );

  const exit = verdict.indexOf('if [ "$STARTED" = false ]; then');

  expect(job.env?.["STARTED"]).toBe("${{ needs.turn.outputs.started }}");
  expect(exit).toBeGreaterThan(-1);
  expect(exit).toBeLessThan(verdict.indexOf("findings=$(jq -er .findings"));
  expect(verdict).toContain("::notice::Not reviewed: a dependency update of Renovate");
  expect(verdict).toContain("::notice::Not reviewed: no move of $OWNER started this pull request.");
});

test("the gate names the move: the owner's or his agents' login first, then his ready label, then Renovate", async () => {
  expect(startOf(await gate())).toContain(
    [
      'by=""',
      'if [ "$who" = owner ] || [ "$who" = agent ]; then',
      "by=author",
      'elif [ "$ready" = true ]; then',
      "by=label",
      'elif [ "$who" = renovate ]; then',
      "by=renovate",
      "fi",
      'echo "by=$by" >> "$GITHUB_OUTPUT"',
    ].join("\n"),
  );
});

test("the classifier runs on the owner's pull request or Renovate's, and on nothing else", async () => {
  const steps = (await gate()).steps ?? [];

  const spenders = steps.filter(
    (step) => step.name?.includes("Claude Code") === true || step.id === "judge",
  );

  expect(spenders).toHaveLength(2);

  for (const step of spenders) {
    expect(step.if).toContain(
      "(steps.start.outputs.by == 'author' || steps.start.outputs.by == 'renovate')",
    );
  }
});

test("the last step of the gate, before the App signs it, makes human a pull request the owner did not open", async () => {
  const steps = (await gate()).steps ?? [];
  const last = steps.at(-2);
  const script = lines(last?.run);
  const open = script.indexOf('case "$BY" in');
  const close = script.indexOf("esac", open);

  const arms = script
    .slice(open + 'case "$BY" in'.length, close)
    .split(";;")
    .map((arm) => arm.trim())
    .filter((arm) => arm !== "");

  expect(last?.name).toStartWith("Hold a human change");
  expect(steps.at(-1)?.name).toBe("Close the signed owner-gate");
  expect(last?.env?.["BY"]).toBe("${{ steps.start.outputs.by }}");
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeLessThan(script.indexOf('if [ "$TIER" = low ]; then'));
  expect(arms[0]).toBe("author | renovate)");
  expect(arms.at(-1)).toStartWith("*)");
  expect(arms.slice(1).map((arm) => arm.split("\n")[1])).toEqual(["TIER=human", "TIER=human"]);
  expect(last?.env?.["RELEASE_REASON"]).toBe("${{ steps.release.outputs.reason }}");
});

test("the owner's ready label on a pull request he did not open runs its review again", async () => {
  const steps = (await gate()).steps ?? [];
  const rerun = steps.find((step) => step.run?.includes("/rerun"));

  expect(rerun?.if).toBe(
    "github.event.action == 'labeled' && github.event.label.name == 'ready' && steps.start.outputs.by == 'label'",
  );
});

/** The check the gate writes on a Renovate update it holds for the owner, which the review reads. */
const HELD = "held for the owner";

/**
 * How both workflows look for that mark on the head: GitHub Actions' own, so no other app can forge it, and of
 * every attempt, since a re-run hides the marks GitHub filed under the run from the default list.
 */
const HELD_QUERY = [
  `gh api "repos/$REPO/commits/$HEAD/check-runs?check_name=${encodeURIComponent(HELD)}&filter=all&per_page=100" \\`,
  `--jq '[.check_runs[] | select(.app.slug == "github-actions")] | length')`,
].join("\n");

test("a Renovate update the gate holds is reviewed: the gate writes the mark the review reads", async () => {
  const [read, judge] = await Promise.all([review(), gate()]);
  const start = startOf(read);
  const steps = judge.steps ?? [];

  const mark = steps.find((step) =>
    step.name?.startsWith("Have the review read a Renovate update"),
  );

  const script = lines(mark?.run);
  const held = `if [ "$who" = renovate ]; then\nheld=$(${HELD_QUERY}\nif [ "$held" -gt 0 ]; then started=true; fi\nfi`;

  expect(read.env?.["HEAD"]).toBe("${{ github.event.pull_request.head.sha }}");
  expect(judge.env?.["HEAD"]).toBe(read.env?.["HEAD"]);
  expect(start.indexOf(held)).toBeGreaterThan(start.indexOf("started=false"));

  expect(mark?.if).toBe("steps.start.outputs.by == 'renovate'");
  expect(steps.indexOf(mark!)).toBeLessThan(steps.length - 1);
  expect(script).toContain(`marks=$(${HELD_QUERY}`);
  expect(script).toContain(`-f name="${HELD}" -f head_sha="$HEAD"`);
  expect(script).toContain('gh api "repos/$REPO/actions/workflows/review.yml/runs?head_sha=$HEAD');
  expect(script).toContain('gh api -X POST "repos/$REPO/actions/runs/$run/rerun"');
});

test("the gate holds for the owner an update of tier human and any major, and lets the rest through", async () => {
  const mark = (await gate()).steps?.find((step) =>
    step.name?.startsWith("Have the review read a Renovate update"),
  );

  expect(lines(mark?.run)).toContain(
    'if [ "$TIER" = low ] && ! grep -qx major <<<"$labels"; then\necho "Not held: tier low, and no major."\nexit 0\nfi',
  );
});

const ADDED =
  'added=$(gh api --paginate "repos/$REPO/issues/$PR/events?per_page=100" \\\n--jq \'.[] | select(.event == "labeled") | .label.name\')';

test("the tier step vouches for a Renovate update never labeled a major or a replacement, and for nothing else", async () => {
  const tier = (await gate()).steps?.find((step) => step.id === "tier");
  const script = lines(tier?.run);

  expect(tier?.env?.["BY"]).toBe("${{ steps.start.outputs.by }}");
  expect(script).toContain(
    `update=()\nif [ "$BY" = renovate ]; then\n${ADDED}\nif ! grep -qxE 'major|replacement' <<<"$added"; then update=(--renovate); fi\nfi\necho "vouched=\${#update[@]}" >> "$GITHUB_OUTPUT"\nbun .github/factory/tier.ts gate --repo "$REPO" --pr "$PR" --head "$HEAD" --owner "$OWNER" "\${update[@]}"`,
  );
  expect(script.match(/--renovate/gu)).toHaveLength(1);
});

test("a run that vouched for an update Renovate labeled a major or a replacement since leaves the tier to that label's run", async () => {
  const hold = (await gate()).steps?.find((step) => step.name?.startsWith("Hold a human change"));
  const script = lines(hold?.run);

  expect(hold?.env?.["VOUCHED"]).toBe("${{ steps.tier.outputs.vouched }}");
  expect(script).toContain(
    `if [ "$VOUCHED" = 1 ]; then\n${ADDED}\nif grep -qxE 'major|replacement' <<<"$added"; then`,
  );
  expect(script.indexOf('if [ "$VOUCHED" = 1 ]')).toBeLessThan(script.indexOf("gh api -X POST"));
});

test("the gate reads the reviewer's step of the review's job by the names review.yml gives them", async () => {
  const [read, judge] = await Promise.all([jobOf("review.yml", "read"), gate()]);

  const mark = judge.steps?.find((step) =>
    step.name?.startsWith("Have the review read a Renovate update"),
  );

  const reviewer = read.steps?.find((step) =>
    step.uses?.startsWith("anthropics/claude-code-action"),
  );

  expect(read.name).toBe("review (read)");
  // GitHub names a step with no name of its own "Run <uses>", which is how the gate finds it.
  expect(reviewer).toBeDefined();
  expect(reviewer?.name).toBeUndefined();
  expect(lines(mark?.run)).toContain(
    `select(.name == "${read.name}") | .steps[] | select(.name | startswith("Run anthropics/claude-code-action"))`,
  );
});

// The minutes a gate needs: this repository's waits up to 45 for a review, and the longest of 300 runs took 4 without.
test.each([
  [".github/workflows/owner-gate.yml", 45 + 4],
  ["factory/templates/repo/.github/workflows/owner-gate.yml", 4],
])(
  "%s installs a named version of Claude Code, on the lines Renovate reads, and ends past %d minutes and within the hour",
  async (file, needed) => {
    const text = await Bun.file(join(import.meta.dir, "../..", file)).text();
    const workflow: Workflow = parse(text);
    const job = workflow.jobs["owner-gate"];
    const install = job?.steps?.find((step) => step.name === "Install Claude Code");

    // The form Renovate's preset `customManagers:githubActionsVersions` finds.
    expect(text).toMatch(
      /# renovate: datasource=npm depName=@anthropic-ai\/claude-code\s+CLAUDE_CODE_VERSION: \d+\.\d+\.\d+\n/u,
    );
    expect(install?.env?.["CLAUDE_CODE_VERSION"]).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(install?.run).toBe('npm install -g "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION"');
    expect(job?.["timeout-minutes"]).toBeGreaterThan(needed);
    expect(job?.["timeout-minutes"]).toBeLessThanOrEqual(60);
  },
);

test("Renovate reads the version of Claude Code the gate installs: its config extends the preset that does", async () => {
  const renovate: { readonly extends?: readonly string[] } = await Bun.file(
    join(import.meta.dir, "../../renovate.json"),
  ).json();

  expect(renovate.extends).toContain("customManagers:githubActionsVersions");
});
