import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { gitTree, type Tier } from "../../.github/factory/tier.ts";
import { gitReadSync } from "../../tools/platform/git.ts";
import type { Gh } from "../ci/owner-mention.ts";
import { changeOf, externalIdOf, routeOf } from "../ci/tier-trial.ts";
import { type Freed, report, standingOf } from "./tier-trial.ts";

let repo = "";

const git = (...args: readonly string[]): string =>
  gitReadSync(args, { cwd: repo, scrubGitEnv: true }).trim();

/** Commits `files` on dev and answers the commit. */
function merge(subject: string, files: Readonly<Record<string, string>>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }

  git("add", "-A");
  git("commit", "-q", "-m", subject);
  git("update-ref", "refs/remotes/origin/dev", "HEAD");

  return git("rev-parse", "HEAD");
}

const verdicts = new Map<string, string>();

/** The body of the pull request a commit merged. */
const bodies = new Map<string, string>();

const by = (slug: string, external_id: string) => ({ external_id, app: { slug } });

const github: Gh = (args) => {
  const path = args[1] ?? "";
  const sha = path.split("/")[4] ?? "";

  if (path.endsWith("/pulls")) {
    return Promise.resolve(
      JSON.stringify([
        { number: 99, merge_commit_sha: sha, title: "revert", body: bodies.get(sha) ?? null },
      ]),
    );
  }

  if (!path.includes("/check-runs")) return Promise.resolve("o/r\n");

  const id = verdicts.get(sha);

  return Promise.resolve(
    JSON.stringify({
      check_runs:
        id === undefined
          ? [by("someone-else", externalIdOf({ pr: 8, gate: "human", update: false }, "low"))]
          : [by("github-actions", "9 human low 000000000000"), by("github-actions", id)],
    }),
  );
};

const judged = (sha: string, pr: number, gate: Tier, trial: Tier): void => {
  verdicts.set(sha, externalIdOf({ pr, gate, update: false }, trial));
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "tier-trial-"));
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("config", "commit.gpgsign", "false");
  merge("feat: the trial (#1)", { "scripts/ci/tier-trial.ts": "", "docs/a.md": "one\ntwo\n" });
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

test("a commit reads against its parent, a renamed file under both its names", () => {
  renameSync(join(repo, "docs/a.md"), join(repo, "docs/b.md"));

  const sha = merge("docs: move a page (#2)", { "scripts/ci/brief.ts": "x\n" });
  const change = changeOf(repo, sha);

  judged(sha, 2, "human", "human");

  expect(change.files).toEqual([
    { path: "docs/b.md", previous: "docs/a.md", lines: 0 },
    { path: "scripts/ci/brief.ts", previous: null, lines: 1 },
  ]);
  expect(change.before("docs/a.md")).toBe("one\ntwo");
  expect(change.after("docs/a.md")).toBeNull();
  expect(change.diff(change.files.slice(0, 1))).toContain("rename to docs/b.md");
  expect(routeOf(change, gitTree(repo), false)).toMatchObject({ tier: "human" });
});

test("the report counts the verdicts and names the later fixes of a freed change", async () => {
  const c = "one\ntwo\nthree\n";

  judged(merge("docs: count (#3)", { "docs/c d.md": c }), 3, "human", "low");
  judged(merge("docs: say four (#4)", { "docs/d.md": "four\n" }), 4, "low", "low");
  merge("fix(docs): say 2 (#5)", { "docs/c d.md": "one\n2\nthree\n" });
  merge("fix(docs): start at zero (#6)", { "docs/c d.md": "zero\none\n2\nthree\n" });
  merge("docs: no fix, same line (#7)", { "docs/c d.md": "zero\nI\n2\nthree\n" });
  merge("fix(docs): another page (#8)", { "docs/d.md": "4\n" });

  expect(await report(github, repo)).toEqual({
    code: 0,
    text: [
      "Trial running: it takes 20 judged and 10 freed.",
      "Merged without the owner: 1 of 3 (33 %) under the gate, 2 of 3 (67 %) with the trial added to it.",
      "4 commit(s) since it began hold no verdict under today's rules.",
      "",
      "Freed: docs: count (#3)",
      "  - touched by fix(docs): say 2 (#5)",
      "  - touched by fix(docs): start at zero (#6)",
    ].join("\n"),
  });
});

test("a fix of a test or of a changelog beside a freed change is none of it", async () => {
  judged(
    merge("test: a page (#9)", { "a.test.ts": "1\n", "x/CHANGELOG.md": "1\n" }),
    9,
    "human",
    "low",
  );
  merge("fix(docs): its test (#10)", { "a.test.ts": "2\n", "x/CHANGELOG.md": "2\n" });

  expect((await report(github, repo)).text).toEndWith("Freed: test: a page (#9)");
});

test.each<readonly [string, string, (sha: string) => string]>([
  ["GitHub's button", 'Revert "docs: a page"', () => "Reverts o/r#20"],
  ["a commit's name", "revert(docs): take it back", (sha) => `This reverts commit ${sha}.`],
])("a revert by %s stops the trial", async (_, title, body) => {
  const sha = merge("docs: a page (#20)", { "docs/e.md": `${title}\n` });

  judged(sha, 20, "human", "low");

  expect((await report(github, repo)).text).toStartWith("Trial running");

  const revert = merge(`${title} (#21)`, { "docs/e.md": "" });

  bodies.set(revert, body(sha));

  const { text } = await report(github, repo);

  expect(text).toStartWith("Trial stopped");
  expect(text).toContain(`  - reverted by ${title} (#21)`);

  verdicts.delete(sha);
});

test("a checkout whose dev holds no trial says so", async () => {
  git("update-ref", "refs/remotes/origin/dev", git("commit-tree", "-m", "empty", "HEAD^{tree}"));
  git("update-ref", "-d", "refs/remotes/origin/dev");

  expect((await report(github, repo)).code).toBe(1);
});

const freed = (n: number, reverts: readonly string[] = []): readonly Freed[] =>
  Array.from({ length: n }, (_, pr) => ({
    judged: { sha: "", subject: "", pr, gate: "human", trial: "low" },
    fixes: [],
    reverts,
  }));

test("the trial is ready at 20 judged and 10 freed, and no revert is outweighed", () => {
  expect(standingOf(20, freed(10))).toBe("ready");
  expect(standingOf(19, freed(10))).toBe("running");
  expect(standingOf(40, freed(9))).toBe("running");
  expect(standingOf(40, freed(20, ["Revert"]))).toBe("stopped");
});
