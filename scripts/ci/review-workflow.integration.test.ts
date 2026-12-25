import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";

interface Step {
  readonly name?: string;
  readonly run?: string;
}

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly conclusion: string;
  readonly completed_at: string;
  readonly check_suite: { readonly id: number };
}

const DRAFT_SUITE = 1;

const REVIEW_SUITE = 2;

const CI_SUITE = 3;

const FIRST_ATTEMPT = "2026-01-02T00:00:00Z";

const SECOND_ATTEMPT = "2026-01-02T01:00:00Z";

/** How many check runs the tests made, each its own id. */
let checkRuns = 0;

function checkRun(
  name: string,
  conclusion: string,
  suite: number,
  completed = FIRST_ATTEMPT,
): CheckRun {
  checkRuns += 1;

  return { id: checkRuns, name, conclusion, completed_at: completed, check_suite: { id: suite } };
}

/** The review workflow of this repository, and the template other repositories get. */
const WORKFLOWS = [
  ".github/workflows/review.yml",
  "factory/templates/repo/.github/workflows/review.yml",
] as const;

/** The script of a step of a review workflow's verdict job, read from the workflow itself. */
async function reviewStep(name: string, file: string = WORKFLOWS[0]): Promise<string> {
  // A template's placeholders, such as `OWNER: {{OWNER}}`, are no YAML: each reads as `__OWNER__` here.
  const text = await Bun.file(join(import.meta.dir, "../..", file)).text();
  const workflow: Workflow = parse(text.replaceAll(/\{\{(?<name>\w+)\}\}/gu, "__$<name>__"));

  return workflow.jobs["review"]?.steps?.find((step) => step.name?.startsWith(name))?.run ?? "";
}

/** The step of a review workflow that counts the failed rounds. */
const roundStep = (file: string = WORKFLOWS[0]): Promise<string> =>
  reviewStep("Fail while the review has findings", file);

/** The round step's jq filters: the earlier commits' first, the head's second. */
async function roundFilters(file: string = WORKFLOWS[0]): Promise<readonly string[]> {
  const script = await roundStep(file);

  return [
    ...script.matchAll(
      /jq --arg since "\$since"(?: --argjson verdicts "\$verdicts")? '(?<filter>[^']*)'/gu,
    ),
  ].map((match) => match.groups?.["filter"] ?? "");
}

/** A completed run of the trunk's CI on a push, as the runs API gives it once the step picked its fields. */
interface TrunkRun {
  readonly created_at: string;
  readonly ended: string;
  readonly conclusion: string;
}

/** One page of `check-runs`, as GitHub's API gives it. */
interface CheckPage {
  readonly check_runs: readonly CheckRun[];
}

/** A filter run as the step runs it: `since` an argument, the trunk's runs in `TRUNK`, which the step exports. */
async function runJq(
  filter: string,
  input: CheckPage | readonly CheckPage[],
  since: string,
  trunk: readonly TrunkRun[] | undefined,
  verdicts: readonly number[] = [],
): Promise<string> {
  const path = process.env["PATH"] ?? "";
  const env = trunk === undefined ? { PATH: path } : { PATH: path, TRUNK: JSON.stringify(trunk) };

  const jq = Bun.spawn(
    ["jq", "--arg", "since", since, "--argjson", "verdicts", JSON.stringify(verdicts), filter],
    {
      stdin: Buffer.from(JSON.stringify(input)),
      env,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const [counted, complaint] = await Promise.all([
    new Response(jq.stdout).text(),
    new Response(jq.stderr).text(),
  ]);

  return `${counted.trim()}${complaint.trim()}`;
}

/**
 * What the filter counts on the pages `gh api --paginate --slurp` gives for one commit. `verdicts` are the red
 * reviews whose verdict job wrote a verdict: by default every red review, each the verdict of a finding.
 */
async function failedRounds(
  pages: readonly (readonly CheckRun[])[],
  since = "",
  trunk?: readonly TrunkRun[],
  file: string = WORKFLOWS[0],
  verdicts: readonly number[] = pages
    .flat()
    .filter((run) => run.name === "review" && run.conclusion === "failure")
    .map((run) => run.id),
): Promise<string> {
  const [filter = ""] = await roundFilters(file);

  return await runJq(
    filter,
    pages.map((runs) => ({ check_runs: runs })),
    since,
    trunk,
    verdicts,
  );
}

/** Whether the head's red test counts, on the one page `check_name=test` gives. */
async function headRound(
  runs: readonly CheckRun[],
  trunk: readonly TrunkRun[],
  file: string = WORKFLOWS[0],
): Promise<string> {
  const [, filter = ""] = await roundFilters(file);

  return await runJq(filter, { check_runs: runs }, "", trunk);
}

test.each(WORKFLOWS)(
  "%s: the filter is fed every attempt of every check of the commit, as one array of pages",
  async (file) => {
    const script = await roundStep(file);

    expect(script).toContain(
      'pages=$(gh api --paginate --slurp "repos/$REPO/commits/$sha/check-runs?filter=all&per_page=100")',
    );
    expect(script).toContain('| length\' <<<"$pages")');
  },
);

test.each(WORKFLOWS)(
  "%s: a red review that read the commit but wrote no verdict, an outage of its verdict job, is no failed round",
  async (file) => {
    expect(
      await failedRounds(
        [
          [
            checkRun("review (read)", "success", REVIEW_SUITE),
            checkRun("review", "failure", REVIEW_SUITE),
          ],
        ],
        "",
        undefined,
        file,
        [],
      ),
    ).toBe("0");
  },
);

test.each(WORKFLOWS)(
  "%s: a verdict is read from the ::error:: line its verdict job writes for a finding",
  async (file) => {
    const script = await roundStep(file);
    const pattern = /grep -qE '(?<pattern>[^']+)' <<<"\$said"/u.exec(script)?.groups?.["pattern"];

    expect(pattern).toBeDefined();
    expect(script).toContain('echo "::error::The review found $findings issue(s).');
    expect(new RegExp(pattern ?? "$^", "u").test("The review found 2 issue(s).")).toBe(true);
    expect(new RegExp(pattern ?? "$^", "u").test("Process completed with exit code 1.")).toBe(
      false,
    );
  },
);

test("a red review a re-run turned green is no failed round: its last attempt speaks", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "success", REVIEW_SUITE),
        checkRun("review", "failure", REVIEW_SUITE),
        checkRun("review", "success", REVIEW_SUITE, SECOND_ATTEMPT),
      ],
    ]),
  ).toBe("0");
});

test("a red test a re-run turned green is none, and one a re-run left red is one", async () => {
  expect(
    await failedRounds([
      [
        checkRun("test", "failure", CI_SUITE),
        checkRun("test", "success", CI_SUITE, SECOND_ATTEMPT),
      ],
    ]),
  ).toBe("0");

  expect(
    await failedRounds([
      [
        checkRun("test", "success", CI_SUITE),
        checkRun("test", "failure", CI_SUITE, SECOND_ATTEMPT),
      ],
    ]),
  ).toBe("1");
});

test("a draft's held review is no failed round: its run read nothing", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "skipped", DRAFT_SUITE),
        checkRun("review", "failure", DRAFT_SUITE),
      ],
    ]),
  ).toBe("0");
});

test("a review whose read job failed, an outage and no verdict, is no failed round", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "failure", REVIEW_SUITE),
        checkRun("review", "failure", REVIEW_SUITE),
      ],
    ]),
  ).toBe("0");
});

test("a review that read the commit and failed is one", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "success", REVIEW_SUITE),
        checkRun("review", "failure", REVIEW_SUITE),
      ],
    ]),
  ).toBe("1");
});

test("a head held as a draft, then reviewed clean, is none", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "skipped", DRAFT_SUITE),
        checkRun("review", "failure", DRAFT_SUITE),
      ],
      [
        checkRun("review (read)", "success", REVIEW_SUITE),
        checkRun("review", "success", REVIEW_SUITE),
      ],
    ]),
  ).toBe("0");
});

test("a review's two runs are paired across the pages of a commit's checks", async () => {
  expect(
    await failedRounds([
      [
        checkRun("review (read)", "skipped", DRAFT_SUITE),
        checkRun("review", "failure", DRAFT_SUITE),
      ],
      [checkRun("review (read)", "success", REVIEW_SUITE)],
      [checkRun("review", "failure", REVIEW_SUITE)],
    ]),
  ).toBe("1");
});

test("a red test is a failed round whatever the review did", async () => {
  expect(
    await failedRounds([
      [checkRun("test", "failure", CI_SUITE), checkRun("review (read)", "skipped", DRAFT_SUITE)],
    ]),
  ).toBe("1");
});

test("a round that failed before the owner's restart is not counted again", async () => {
  expect(
    await failedRounds(
      [
        [
          checkRun("review (read)", "success", REVIEW_SUITE),
          checkRun("review", "failure", REVIEW_SUITE),
        ],
      ],
      "2026-02-01T00:00:00Z",
    ),
  ).toBe("0");
});

/** A push of the trunk at `created`, whose CI run ended at `ended`. */
function trunkRun(created: string, ended: string, conclusion: string): TrunkRun {
  return { created_at: created, ended, conclusion };
}

const BEFORE = "2026-01-01T23:00:00Z";

const AFTER = "2026-01-02T02:00:00Z";

/** The trunk turned red before the pull request's test ended, and green only after. */
const RED_TRUNK = [
  trunkRun("2026-01-01T20:00:00Z", "2026-01-01T20:30:00Z", "success"),
  trunkRun("2026-01-01T22:00:00Z", BEFORE, "failure"),
  trunkRun(SECOND_ATTEMPT, AFTER, "success"),
];

/** The trunk was green when the pull request's test ended. */
const GREEN_TRUNK = [
  trunkRun("2026-01-01T20:00:00Z", "2026-01-01T20:30:00Z", "failure"),
  trunkRun("2026-01-01T22:00:00Z", BEFORE, "success"),
];

describe.each(WORKFLOWS)("%s", (file) => {
  test("a red test while the trunk's CI was red is no failed round, even once the trunk is green", async () => {
    expect(await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", RED_TRUNK, file)).toBe(
      "0",
    );
  });

  test("a red test on the head while the trunk's CI was red is no failed round", async () => {
    expect(await headRound([checkRun("test", "failure", CI_SUITE)], RED_TRUNK, file)).toBe("0");
  });

  test("a red test while the trunk's CI was green is a failed round", async () => {
    expect(
      await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", GREEN_TRUNK, file),
    ).toBe("1");
    expect(await headRound([checkRun("test", "failure", CI_SUITE)], GREEN_TRUNK, file)).toBe("1");
  });

  test("a red timed-out trunk excuses the test too", async () => {
    const timedOut = [trunkRun("2026-01-01T22:00:00Z", BEFORE, "timed_out")];

    expect(await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", timedOut, file)).toBe(
      "0",
    );
  });

  test("the trunk's state is the one when the test ended: a red that ended after it excuses nothing", async () => {
    const laterRed = [
      trunkRun("2026-01-01T22:00:00Z", BEFORE, "success"),
      trunkRun("2026-01-01T23:30:00Z", AFTER, "failure"),
    ];

    expect(await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", laterRed, file)).toBe(
      "1",
    );
  });

  test("the newest push that had ended decides, not an older run re-run red", async () => {
    const rerun = [
      trunkRun("2026-01-01T20:00:00Z", "2026-01-01T23:30:00Z", "failure"),
      trunkRun("2026-01-01T22:00:00Z", BEFORE, "success"),
    ];

    expect(await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", rerun, file)).toBe(
      "1",
    );
  });

  test("a red trunk excuses a red test alone, not a review that read the commit and failed", async () => {
    expect(
      await failedRounds(
        [
          [
            checkRun("review (read)", "success", REVIEW_SUITE),
            checkRun("review", "failure", REVIEW_SUITE),
          ],
        ],
        "",
        RED_TRUNK,
        file,
      ),
    ).toBe("1");
  });

  test("a test red for the trunk carries no claim of the worker the filter reads", async () => {
    const claimed = {
      ...checkRun("test", "failure", CI_SUITE),
      output: { title: "red because of dev", summary: "the same tests fail on dev" },
    };

    expect(await failedRounds([[claimed]], "", GREEN_TRUNK, file)).toBe("1");
  });

  test("the trunk is read from the runs of its CI on pushes to the trunk, by the workflow's name", async () => {
    const script = await roundStep(file);
    const branch = file.startsWith("factory/") ? "__BRANCH__" : "dev";

    expect(script).toContain('.workflows[] | select(.name == \\"$TRUNK_CI\\") | .id');
    expect(script).toContain(
      `TRUNK=$(gh api "repos/$REPO/actions/workflows/$ci/runs?branch=${branch}&event=push&status=completed&per_page=100"`,
    );
    expect(script).toContain("export TRUNK\n");
  });

  test("both filters judge the trunk with the same rule", async () => {
    const owns = (await roundFilters(file)).map((filter) => /def own: [^;]*;/u.exec(filter)?.[0]);

    expect(owns).toHaveLength(2);
    expect(owns[0]).toBeDefined();
    expect(owns[1]).toBe(owns[0]);
  });

  test("with no run of the trunk read, a red test is a failed round", async () => {
    expect(await failedRounds([[checkRun("test", "failure", CI_SUITE)]], "", undefined, file)).toBe(
      "1",
    );
    expect(await headRound([checkRun("test", "failure", CI_SUITE)], [], file)).toBe("1");
  });
});

/** A reviewer's answer: its schema's fields, which a bent answer may fill with any text. */
interface Verdict {
  readonly findings: number;
  readonly read: readonly string[];
  readonly issue: number | string | null;
  readonly round: string;
}

/** What the summary step writes for a reviewer's answer, and whether the sentinel the answer names exists after. */
async function summaryOf(
  verdict: (sentinel: string) => Verdict,
): Promise<{ summary: string; ran: boolean; sentinel: string }> {
  const dir = await mkdtemp(join(tmpdir(), "review-summary-"));

  try {
    const sentinel = join(dir, "ran");
    const summary = join(dir, "summary.md");

    await Bun.write(summary, "");

    const step = Bun.spawn(["bash", "-c", await reviewStep("Write what the round read")], {
      cwd: dir,
      env: {
        PATH: process.env["PATH"] ?? "",
        VERDICT: JSON.stringify(verdict(sentinel)),
        GITHUB_STEP_SUMMARY: summary,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [code, complaint] = await Promise.all([step.exited, new Response(step.stderr).text()]);

    expect(complaint).toBe("");
    expect(code).toBe(0);

    return {
      summary: await Bun.file(summary).text(),
      ran: await Bun.file(sentinel).exists(),
      sentinel,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a reviewer's answer reaches the summary as text inside <pre>, and none of it runs", async () => {
  const { summary, ran, sentinel } = await summaryOf((path) => ({
    findings: 0,
    read: [
      `$(touch ${path})`,
      `\`touch ${path}\``,
      `a; touch ${path}`,
      "</pre><img src=x onerror=alert(1)>",
      "**bold** [link](https://example.com) # heading",
      "a & b",
    ],
    issue: 561,
    round: "first",
  }));

  expect(ran).toBe(false);
  expect(summary).toBe(
    [
      "<pre>",
      "Round: a first round",
      "Judged against issue: #561",
      "Files read: 6",
      `  $(touch ${sentinel})`,
      `  \`touch ${sentinel}\``,
      `  a; touch ${sentinel}`,
      "  &lt;/pre&gt;&lt;img src=x onerror=alert(1)&gt;",
      "  **bold** [link](https://example.com) # heading",
      "  a &amp; b",
      "</pre>",
      "",
    ].join("\n"),
  );
});

test("a round field the reviewer bent out of its schema reaches the summary escaped", async () => {
  const { summary, ran, sentinel } = await summaryOf((path) => ({
    findings: 0,
    read: [],
    issue: `<b>$(touch ${path})</b>`,
    round: `$(touch ${path})`,
  }));

  expect(ran).toBe(false);
  expect(summary).toContain("Round: a round that did not say which\n");
  expect(summary).toContain(`Judged against issue: #&lt;b&gt;$(touch ${sentinel})&lt;/b&gt;\n`);
  expect(summary).toContain("Files read: 0\n</pre>\n");
});

/** What the reviewer found, and the bodies of the reviews `github-actions[bot]` posted on the pull request before. */
interface RoundRead {
  readonly findings?: number;
  readonly nits?: number;
  readonly before?: readonly string[];
  /** How many earlier commits of the pull request a red test failed. */
  readonly failedBefore?: number;
  /** Whether the test is red on the head. */
  readonly redTest?: boolean;
  /** Whether the trunk's CI was red when that test ended. */
  readonly redTrunk?: boolean;
}

/**
 * The recap a round posts, from the round step run whole against a fake `gh`: the pull request's commits are its
 * head and one per earlier failure, the reviews posted before go through the step's own filter, every other read
 * answers nothing, and the review it posts is captured.
 */
async function recapOf({
  findings = 0,
  nits = 0,
  before = [],
  failedBefore = 0,
  redTest = false,
  redTrunk = false,
}: RoundRead): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "review-recap-"));

  try {
    const posted = join(dir, "posted.json");
    const reviews = join(dir, "reviews.json");
    const bin = join(dir, "bin");
    const fake = join(bin, "gh");
    const earlier = Array.from({ length: failedBefore }, (_, index) => `earlier${index}`);
    const red = { check_runs: [checkRun("test", "failure", CI_SUITE)] };

    const trunk: readonly TrunkRun[] = [
      {
        created_at: FIRST_ATTEMPT,
        ended: FIRST_ATTEMPT,
        conclusion: redTrunk ? "failure" : "success",
      },
    ];

    await Bun.write(
      reviews,
      JSON.stringify(
        before.map((body) => ({
          user: { login: "github-actions[bot]" },
          submitted_at: FIRST_ATTEMPT,
          body,
        })),
      ),
    );
    await Bun.write(
      fake,
      `#!/usr/bin/env bash
case "$*" in
  *--input*) cat >"${posted}" ;;
  *pulls/7/reviews*--jq*) jq -r "\${@: -1}" "${reviews}" ;;
  *pulls/7/commits*) printf '%s\\n' ${[...earlier, '"$HEAD"'].join(" ")} ;;
  *actions/workflows?per_page*) echo 9 ;;
  *actions/workflows/9/runs*) echo '${JSON.stringify(trunk)}' ;;
  *commits/earlier*) echo '${JSON.stringify([red])}' ;;
  *check_name=test*) echo '${JSON.stringify(redTest ? red : { check_runs: [] })}' ;;
esac
`,
    );
    await Bun.spawn(["chmod", "+x", fake]).exited;

    const step = Bun.spawn(["bash", "-c", await roundStep()], {
      cwd: dir,
      env: {
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        REPO: "o/r",
        PR: "7",
        HEAD: "abc123",
        OWNER: "bengous",
        TRUNK_CI: "CI",
        STARTED: "true",
        RESTARTED: "",
        GITHUB_RUN_ID: "42",
        GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
        VERDICT: JSON.stringify({
          findings,
          nits,
          read: [],
          issue: null,
          round: "first",
          comments: [],
        }),
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [code, complaint] = await Promise.all([step.exited, new Response(step.stderr).text()]);

    expect(complaint).toBe("");
    expect(code).toBe(findings > 0 ? 1 : 0);

    // SAFETY: the stub `gh` wrote the request body the step posted, a JSON object with the review's `body`.
    return ((await Bun.file(posted).json()) as { body: string }).body;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a round's recap", () => {
  test("with no Nit, says the pull request is ready to merge", async () => {
    expect(await recapOf({})).toBe(
      "<!-- factory:round 42 --> Tour 1: no blocking finding. Ready to merge.",
    );
  });

  test("with Nits, says their threads hold the merge until each is answered and resolved", async () => {
    const recap = await recapOf({ nits: 2 });

    expect(recap).toContain(
      "Tour 1: no blocking finding. 2 Nit(s): reply in each thread in one line and resolve it.",
    );
    expect(recap).toContain("GitHub merges only once every thread is resolved.");
    expect(recap).not.toContain("Ready to merge");
  });

  const before = [
    "<!-- factory:round 40 --> Tour 1: no blocking finding.",
    "<!-- factory:round 41 --> Tour 2: no blocking finding.",
    "a review of another workflow, which is no round",
  ];

  test("numbers the round after the ones before it, though none of them failed", async () => {
    expect(await recapOf({ before })).toBe(
      "<!-- factory:round 42 --> Tour 3: no blocking finding. Ready to merge.",
    );
  });

  test("says nothing of an earlier failure when the round is clean", async () => {
    expect(await recapOf({ before, failedBefore: 1 })).toBe(
      "<!-- factory:round 42 --> Tour 3: no blocking finding. Ready to merge.",
    );
  });

  test("says a round failed, and its rank among the three allowed apart from the round's number", async () => {
    expect(await recapOf({ findings: 1, before })).toBe(
      "<!-- factory:round 42 --> Tour 3 failed (failure 1 of 3): 1 Important finding(s), 0 Nit(s). Fix the Important ones, answer every thread, then mark it ready: that starts Tour 4.",
    );
  });

  test("counts the failures before a failed round, up to the third, which asks for another approach", async () => {
    expect(await recapOf({ findings: 1, before, failedBefore: 1 })).toContain(
      "Tour 3 failed (failure 2 of 3): 1 Important finding(s)",
    );
    expect(await recapOf({ findings: 1, before, failedBefore: 2 })).toContain(
      "<!-- factory:rethink --> Tour 3 failed (failure 3 of 3): 1 Important finding(s)",
    );
  });

  test("with a red test and no Important finding, says the test failed the round, not that it is ready", async () => {
    expect(await recapOf({ redTest: true })).toBe(
      "<!-- factory:round 42 --> Tour 1 failed (failure 1 of 3): no blocking finding. `test` is red on this commit: GitHub merges only once it is green.",
    );
    expect(await recapOf({ redTest: true, nits: 1 })).toContain(
      "`test` is red on this commit: GitHub merges only once it is green. 1 Nit(s): reply in each thread in one line and resolve it.",
    );
  });

  test("with a test red as the trunk's was, says it holds the merge, and that no round failed", async () => {
    expect(await recapOf({ redTest: true, redTrunk: true })).toBe(
      "<!-- factory:round 42 --> Tour 1: no blocking finding. `test` is red on this commit: GitHub merges only once it is green.",
    );
  });
});
