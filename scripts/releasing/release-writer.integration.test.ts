import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitReadSync } from "../../tools/platform/git.ts";
import { APP_ROUTES, ENV, github } from "../ci/fake-github.ts";
import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import { type CommitId, commitAt } from "./check-plugin-bumps.ts";
import type { Gh } from "./ci-wait.ts";
import { appWriter, commitOnGitHub, tokenEnv } from "./release-writer.ts";

let root = "";

let tree: PluginDir;

let base: CommitId;

const BRANCH = "release/0123456789ab";

const MESSAGE = { headline: "chore(release): atlas@0.2.4", body: "chore(atlas): 0.2.4, a fix" };

function git(cwd: string, ...args: string[]): string {
  return gitReadSync(["-C", cwd, ...args]).trim();
}

function commit(cwd: string, path: string, content: string) {
  writeFileSync(join(cwd, path), content);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", path);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-writer-"));
  git(root, "init", "-q", "--bare", "origin.git");
  mkdirSync(join(root, "tree"));

  const dir = pluginDirAt(join(root, "tree"));

  if (dir === null) throw new Error("no tree");

  tree = dir;
  git(tree, "init", "-q", "-b", "dev");
  git(tree, "config", "user.email", "t@example.com");
  git(tree, "config", "user.name", "t");
  git(tree, "config", "commit.gpgsign", "false");
  git(tree, "remote", "add", "origin", join(root, "origin.git"));
  commit(tree, "a.md", "a\n");
  git(tree, "push", "-q", "origin", "dev");
  base = commitAt(tree, "HEAD");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** GitHub's side of a commit made through its API: the ref, then the commit on it, its files passed through `alter`. */
function apiGh(asked: string[], alter: (text: string) => string = (text) => text): Gh {
  const origin = join(root, "origin.git");
  const clone = join(root, "github");

  return (args) => {
    asked.push(args.filter((arg) => !arg.startsWith("/")).join(" "));

    if (args.includes("POST")) {
      git(origin, "update-ref", `refs/heads/${BRANCH}`, base);

      return Promise.resolve("{}");
    }

    if (args.includes("DELETE")) {
      git(origin, "update-ref", "-d", `refs/heads/${BRANCH}`);

      return Promise.resolve("");
    }

    // SAFETY: the file is the one commitOnGitHub wrote, a query and its variables.
    const { variables } = JSON.parse(readFileSync(args.at(-1) ?? "", "utf8")) as {
      variables: {
        input: {
          expectedHeadOid: string;
          message: typeof MESSAGE;
          fileChanges: { additions: { path: string; contents: string }[] };
        };
      };
    };

    const { expectedHeadOid, message, fileChanges } = variables.input;

    git(root, "clone", "-q", "--branch", BRANCH, origin, clone);

    expect(git(clone, "rev-parse", "HEAD")).toBe(expectedHeadOid);

    for (const { path, contents } of fileChanges.additions) {
      writeFileSync(join(clone, path), alter(Buffer.from(contents, "base64").toString()));
    }

    git(clone, "add", "-A");
    git(clone, "config", "user.name", "GitHub");
    git(clone, "config", "user.email", "noreply@github.com");
    git(clone, "config", "commit.gpgsign", "false");
    git(clone, "commit", "-qm", message.headline, "-m", message.body);
    git(clone, "push", "-q", "origin", BRANCH);

    const oid = git(clone, "rev-parse", "HEAD");

    return Promise.resolve(JSON.stringify({ data: { createCommitOnBranch: { commit: { oid } } } }));
  };
}

const target = () => ({ repo: "o/r", branch: BRANCH, base, held: false });

test("GitHub writes the commit again on the branch, with the tree and the message asked", async () => {
  commit(tree, "é b.md", "añadido\r\n");

  const asked: string[] = [];
  const oid = await commitOnGitHub(apiGh(asked), tree, target(), MESSAGE);
  const origin = join(root, "origin.git");

  expect(git(origin, "rev-parse", `refs/heads/${BRANCH}`)).toBe(oid);
  expect(git(origin, "rev-parse", `${oid}~1`)).toBe(base);
  expect(git(origin, "rev-parse", `${oid}^{tree}`)).toBe(git(tree, "rev-parse", "HEAD^{tree}"));
  expect(git(origin, "log", "-1", "--format=%an|%B", oid)).toBe(
    `GitHub|${MESSAGE.headline}\n\n${MESSAGE.body}`,
  );
  expect(asked).toEqual([
    `api -X POST repos/o/r/git/refs -f ref=refs/heads/${BRANCH} -f sha=${base}`,
    "api graphql --input",
  ]);
});

test("a commit that holds other files than the plan's is refused, its branch deleted", async () => {
  commit(tree, "b.md", "b\n");

  const asked: string[] = [];
  const gh = apiGh(asked, (text) => `${text}more\n`);

  await expect(commitOnGitHub(gh, tree, target(), MESSAGE)).rejects.toThrow("holds other files");
  expect(asked.at(-1)).toBe(`api -X DELETE repos/o/r/git/refs/heads/${BRANCH}`);
});

test("a file taken away is refused before anything is written", async () => {
  git(tree, "rm", "-q", "a.md");
  git(tree, "commit", "-qm", "gone");

  const asked: string[] = [];

  await expect(commitOnGitHub(apiGh(asked), tree, target(), MESSAGE)).rejects.toThrow("a.md (D)");
  expect(asked).toEqual([]);
});

test("the App writes with a token minted for the write and revoked after it, a failed one included", async () => {
  const { fetch, calls } = github(APP_ROUTES);
  const writer = appWriter(fetch, () => ENV, "o/r");

  expect(await writer.as((env) => Promise.resolve(env))).toEqual(tokenEnv("app-token"));
  await expect(writer.as(() => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
  expect(calls.map(({ method }) => method).join(" ")).toBe("GET POST DELETE GET POST DELETE");
});

test("git sends the token to github.com, and to no other host", () => {
  const env = { ...process.env, ...tokenEnv("tok") };

  const header = (url: string) =>
    Bun.spawnSync(["git", "config", "--get-urlmatch", "http.extraheader", url], { env })
      .stdout.toString()
      .trim();

  expect(header("https://github.com/o/r")).toBe(
    `AUTHORIZATION: basic ${Buffer.from("x-access-token:tok").toString("base64")}`,
  );
  expect(header("https://example.com/o/r")).toBe("");
});
