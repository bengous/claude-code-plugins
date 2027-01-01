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

const by = (slug: string, external_id: string) => ({ external_id, app: { slug } });

const github: Gh = (args) => {
  const path = args[1] ?? "";

  if (!path.includes("/check-runs")) return Promise.resolve("o/r\n");

  const id = verdicts.get(path.split("/")[4] ?? "");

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

test("the report counts the verdicts, names the later fixes of a freed change, and stops at a revert", async () => {
  judged(merge("docs: say three (#3)", { "docs/c.md": "three\n" }), 3, "human", "low");
  judged(merge("docs: say four (#4)", { "docs/d.md": "four\n" }), 4, "low", "low");
  merge("fix(docs): say 3 (#5)", { "docs/c.md": "3\n" });
  merge("docs: no fix, same line (#6)", { "docs/c.md": "iii\n" });

  expect(await report(github, repo)).toEqual({
    code: 0,
    text: [
      "Trial running: it takes 20 judged and 10 freed.",
      "Merged without the owner: 1 of 3 (33 %) under the gate, 2 of 3 (67 %) with the trial.",
      "2 commit(s) since it began hold no verdict under today's rules.",
      "",
      "Freed: docs: say three (#3)",
      "  - its lines rewritten by fix(docs): say 3 (#5)",
    ].join("\n"),
  });

  merge('Revert "docs: say three (#3)" (#7)', { "docs/c.md": "" });

  const { text } = await report(github, repo);

  expect(text).toStartWith("Trial stopped");
  expect(text).toContain('  - reverted by Revert "docs: say three (#3)" (#7)');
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
