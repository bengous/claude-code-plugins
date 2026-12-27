/**
 * Who a release writes as: its pull request and the merge, the push of `main`, the tags and the
 * release's page. The owner, on his machine, with his own `git` and `gh`; or the factory's GitHub App, in
 * `daily-release.yml`, whose writes start workflows where a workflow's own `GITHUB_TOKEN` starts none:
 * without the App, no check would run on the release pull request, nor on the commit it leaves on dev.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isRecord, stringField } from "../../agent-hooks/core/util/json.ts";
import { writeAtomicSync } from "../../tools/platform/fs.ts";
import { gitReadSync } from "../../tools/platform/git.ts";
import type { EnvOverlay } from "../../tools/platform/process.ts";
import { type Env, type Fetch, withAppToken } from "../ci/arm-auto-merge.ts";
import type { PluginDir } from "../lib/plugin-sources.ts";
import type { CommitId } from "./check-plugin-bumps.ts";
import type { Gh } from "./ci-wait.ts";

interface Identity {
  /** Runs `use` with what `git` and `gh` need in their environment to write as this writer. */
  readonly as: <T>(use: (env: EnvOverlay) => Promise<T>) => Promise<T>;
}

export type Writer = Identity &
  ({ readonly kind: "owner" } | { readonly kind: "app"; readonly repo: string });

export const OWNER: Writer = { kind: "owner", as: (use) => use({}) };

/** The environment that has `gh` and `git push` write with an App's installation token. */
export function tokenEnv(token: string): EnvOverlay {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");

  return {
    GH_TOKEN: token,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

/** The factory's App on `repo`: a token minted for each write and revoked after it, since one lasts an hour. */
export function appWriter(fetch: Fetch, env: () => Env, repo: string): Writer {
  return {
    kind: "app",
    repo,
    as: (use) =>
      withAppToken(fetch, env(), repo, ({ authorization }) =>
        use(tokenEnv(authorization.slice("Bearer ".length))),
      ),
  };
}

const MUTATION =
  "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }";

/** The files `HEAD` of `tree` adds or changes over `base`, as `createCommitOnBranch` takes them. */
function additionsOf(tree: PluginDir, base: CommitId) {
  const fields = gitReadSync(
    ["-C", tree, "diff", "--name-status", "--no-renames", "-z", base, "HEAD"],
    { raw: true },
  )
    .split("\0")
    .filter((field) => field !== "");

  return Array.from({ length: fields.length / 2 }, (_, index) => {
    const status = fields[index * 2] ?? "";
    const path = fields[index * 2 + 1] ?? "";

    if (status !== "A" && status !== "M") {
      throw new Error(`the release commit does more than add or change ${path} (${status})`);
    }

    return { path, contents: readFileSync(join(tree, path)).toString("base64") };
  });
}

function oidOf(printed: string): string {
  const answer: unknown = JSON.parse(printed);
  const data = isRecord(answer) ? answer["data"] : null;
  const created = isRecord(data) ? data["createCommitOnBranch"] : null;
  const commit = isRecord(created) ? created["commit"] : null;
  const oid = isRecord(commit) ? stringField(commit, "oid") : undefined;

  if (oid === undefined) throw new Error(`createCommitOnBranch gave no commit: ${printed.trim()}`);

  return oid;
}

/** The branch GitHub commits on, started at `base`; `held` when it exists already, its commits to replace. */
interface Target {
  readonly repo: string;
  readonly branch: string;
  readonly base: CommitId;
  readonly held: boolean;
}

/**
 * The commit `HEAD` of `tree` holds above `base`, written again by GitHub on `branch` and signed by it:
 * the rulesets refuse an unsigned commit, which is all an App's `git push` could bring. Refused, the
 * branch deleted, unless GitHub's commit holds the same tree.
 */
export async function commitOnGitHub(
  gh: Gh,
  tree: PluginDir,
  target: Target,
  message: { readonly headline: string; readonly body: string },
): Promise<string> {
  const { repo, branch, base, held } = target;
  const additions = additionsOf(tree, base);
  const ref = `refs/heads/${branch}`;

  // GitHub refuses to create a branch that exists.
  await gh(
    held
      ? ["api", "-X", "PATCH", `repos/${repo}/git/${ref}`, "-f", `sha=${base}`, "-F", "force=true"]
      : ["api", "-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=${ref}`, "-f", `sha=${base}`],
  );

  const scratch = mkdtempSync(join(tmpdir(), "release-commit-"));

  try {
    const input = join(scratch, "input.json");

    writeAtomicSync(
      input,
      JSON.stringify({
        query: MUTATION,
        variables: {
          input: {
            branch: { repositoryNameWithOwner: repo, branchName: branch },
            expectedHeadOid: base,
            message,
            fileChanges: { additions },
          },
        },
      }),
    );

    const oid = oidOf(await gh(["api", "graphql", "--input", input]));

    gitReadSync(["-C", tree, "fetch", "--quiet", "origin", ref]);

    const [made, asked] = [oid, "HEAD"].map((commit) =>
      gitReadSync(["-C", tree, "rev-parse", `${commit}^{tree}`]).trim(),
    );

    if (made !== asked) throw new Error(`GitHub's commit ${oid} holds other files than the plan's`);

    return oid;
  } catch (error) {
    await gh(["api", "-X", "DELETE", `repos/${repo}/git/${ref}`]);

    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
