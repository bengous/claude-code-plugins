import { describe, expect, test } from "bun:test";

import { ENV, github, type Routes } from "./fake-github.ts";
import {
  type ApiCommit,
  type ApiFile,
  type ApiPull,
  FACTORY_APP,
  foreignTo,
  isRelease,
  judge,
  parseArgs,
  reasonOf,
} from "./release-tier.ts";

const HEAD = "a".repeat(40);

const PULL: ApiPull = {
  user: { login: FACTORY_APP },
  head: { ref: "release/0123456789ab", sha: HEAD, repo: { full_name: "o/r" } },
};

const BY_THE_APP: ApiCommit = {
  author: { login: FACTORY_APP },
  committer: { login: "web-flow" },
  commit: { verification: { verified: true } },
};

function patch(filename: string, ...lines: string[]): ApiFile {
  return { filename, status: "modified", patch: ["@@ -1,9 +1,9 @@", ...lines].join("\n") };
}

const MANIFEST = patch(
  "atlas/.claude-plugin/plugin.json",
  ' "name": "atlas",',
  '-  "version": "0.2.3",',
  '+  "version": "0.2.4",',
);

const GIT_MANIFEST = patch(
  "git/.claude-plugin/plugin.json",
  '-  "version": "1.9.12",',
  '+  "version": "1.10.0",',
);

const CATALOG = patch(
  ".claude-plugin/marketplace.json",
  '-      "version": "1.9.12",',
  '+      "version": "1.10.0",',
);

const README = patch(
  "README.md",
  "-| [atlas](atlas/) | 0.2.3 | Reads 1.0.0 files. |",
  "-| [git](git/) | 1.9.12 | Commits. |",
  "+| [atlas](atlas/) | 0.2.4 | Reads 1.0.0 files. |",
  "+| [git](git/) | 1.10.0 | Commits. |",
);

const CHANGELOG = patch("git/CHANGELOG.md", "+## 1.10.0 - 2026-12-22", "+", "+- A skill.", " ");

const FIRST_CHANGELOG: ApiFile = {
  filename: "atlas/CHANGELOG.md",
  status: "added",
  patch: "@@ -0,0 +1,2 @@\n+# Changelog\n+## 0.2.4 - 2026-12-22\n\\ No newline at end of file",
};

const RELEASE = [MANIFEST, CATALOG, README, CHANGELOG, FIRST_CHANGELOG];

describe("the files of a release", () => {
  test("versions raised and changelog sections added are what it writes", () => {
    expect(RELEASE.map((file) => foreignTo(file))).toEqual(RELEASE.map(() => null));
    expect(reasonOf([BY_THE_APP], [...RELEASE, GIT_MANIFEST])).toBe(
      "a release, which publishes atlas 0.2.4, git 1.10.0 and changes nothing else: its page says what to look at first",
    );
  });

  test.each<readonly [string, ApiFile]>([
    ["code", patch("atlas/server.ts", "+evil();")],
    ["a workflow", patch(".github/workflows/ci.yml", '-  "1.0.0"', '+  "1.0.1"')],
    ["a version lowered", patch(MANIFEST.filename, '-"version": "0.2.3"', '+"version": "0.1.9"')],
    ["a version unchanged", patch(MANIFEST.filename, '-"version": "0.2.3"', '+"version": "0.2.3"')],
    [
      "a field beside the version",
      patch(MANIFEST.filename, '-"version": "0.2.3"', '+"version": "0.2.4", "hooks": "x"'),
    ],
    [
      "a line added to the manifest",
      patch(MANIFEST.filename, '-"version": "0.2.3",', '+"version": "0.2.4",', '+"hooks": "x",'),
    ],
    [
      "a source moved in the catalog",
      patch(CATALOG.filename, '-"source": "./atlas"', '+"source": "./other"'),
    ],
    [
      "a manifest below a plugin's own",
      patch("atlas/x/.claude-plugin/plugin.json", "-1.0.0", "+1.0.1"),
    ],
    ["a changelog line taken away", patch("git/CHANGELOG.md", "-- An old line.", "+- A new line.")],
    ["a changelog deleted", { ...CHANGELOG, status: "removed" }],
    ["a changelog renamed", { ...CHANGELOG, status: "renamed" }],
    ["a manifest added", { ...MANIFEST, status: "added" }],
    ["a file GitHub gives no diff of", { filename: "git/CHANGELOG.md", status: "modified" }],
  ])("%s is named as what no release writes", (_, file) => {
    expect(foreignTo(file)).toStartWith(file.filename);
    expect(reasonOf([BY_THE_APP], [...RELEASE, file])).toStartWith(
      `a release that holds more than one: ${file.filename}`,
    );
  });
});

describe("the commits of a release", () => {
  test.each<readonly [string, readonly ApiCommit[]]>([
    ["none", []],
    ["one someone else wrote", [BY_THE_APP, { ...BY_THE_APP, author: { login: "bengous" } }]],
    ["one with no GitHub account", [{ ...BY_THE_APP, author: null }]],
    ["one pushed, not written by GitHub", [{ ...BY_THE_APP, committer: { login: FACTORY_APP } }]],
    ["one unsigned", [{ ...BY_THE_APP, commit: { verification: { verified: false } } }]],
  ])("%s is named", (_, commits) => {
    expect(reasonOf(commits, RELEASE)).toStartWith("a release with a commit");
  });
});

test("a release is the App's own, from a release branch of this repository", () => {
  expect(isRelease(PULL, "o/r")).toBe(true);
  expect(isRelease({ ...PULL, user: { login: "bengous" } }, "o/r")).toBe(false);
  expect(isRelease({ ...PULL, user: null }, "o/r")).toBe(false);
  expect(isRelease({ ...PULL, head: { ...PULL.head, ref: "feature/x" } }, "o/r")).toBe(false);
  expect(isRelease({ ...PULL, head: { ...PULL.head, repo: { full_name: "x/r" } } }, "o/r")).toBe(
    false,
  );
});

const PULL_URL = `${ENV.api}/repos/o/r/pulls/7`;

const routes = (pull: ApiPull): Routes => ({
  [`GET ${PULL_URL}`]: () => Response.json(pull),
  [`GET ${PULL_URL}/commits?per_page=100`]: () => Response.json([BY_THE_APP]),
  [`GET ${PULL_URL}/files?per_page=100`]: () => Response.json(RELEASE),
});

const at = (served: Routes) =>
  judge(github(served).fetch, { api: ENV.api, token: "t" }, { repo: "o/r", pr: 7, head: HEAD });

describe("the judgement at a head", () => {
  test("reads the pull request's commits and files", async () => {
    expect(await at(routes(PULL))).toStartWith("a release, which publishes atlas 0.2.4 and");
  });

  test("says nothing of a pull request that is no release, or that moved past the head", async () => {
    expect(await at(routes({ ...PULL, user: { login: "bengous" } }))).toBeNull();
    expect(await at(routes({ ...PULL, head: { ...PULL.head, sha: "b".repeat(40) } }))).toBeNull();
  });

  test("says so when its files do not read", async () => {
    const { [`GET ${PULL_URL}/files?per_page=100`]: _, ...rest } = routes(PULL);

    expect(await at(rest)).toStartWith("a release that does not read: ");
  });
});

test("the command line names a repository, a pull request and a full commit", () => {
  const args = ["--repo", "o/r", "--pr", "7", "--head", HEAD];

  expect(parseArgs(args)).toEqual({ repo: "o/r", pr: 7, head: HEAD });
  expect(parseArgs([...args, "extra"])).toBeNull();
  expect(parseArgs(["--repo", "o/r", "--pr", "0", "--head", HEAD])).toBeNull();
  expect(parseArgs(["--repo", "o/r", "--pr", "7", "--head", "abc"])).toBeNull();
});
