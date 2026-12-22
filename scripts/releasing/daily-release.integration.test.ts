import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parse } from "yaml";

import { gitReadSync } from "../../tools/platform/git.ts";
import { FACTORY_APP } from "../ci/release-tier.ts";
import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import type { Gh } from "./ci-wait.ts";
import { closeStale, isDue, missesBrief, parseArgs } from "./daily-release.ts";

const NOW = new Date(2026, 11, 22, 9);

const YESTERDAY = new Date(2026, 11, 21, 9);

const LIMITS = { timeoutMs: 20, pollMs: 5 };

let repo: PluginDir;

function git(...args: string[]): string {
  return gitReadSync(["-C", repo, ...args]).trim();
}

function write(path: string, content: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** A commit on dev; `refs/remotes/origin/dev` stands for the fetched dev. */
function land(subject: string) {
  git("add", "-A");
  git("commit", "-qm", subject);
  git("update-ref", "refs/remotes/origin/dev", "HEAD");
}

function catalog(...names: string[]) {
  write(
    ".claude-plugin/marketplace.json",
    JSON.stringify({ name: "m", plugins: names.map((name) => ({ name, source: `./${name}` })) }),
  );
}

function manifest(name: string, version: string) {
  write(`${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, version }));
}

/** `main` at dev's head, whose committer date is `at`. */
function releasedAt(at: Date) {
  const tree = git("rev-parse", "HEAD^{tree}");

  const made = Bun.spawnSync(["git", "commit-tree", tree, "-m", "chore(release): atlas@0.1.0"], {
    cwd: repo,
    env: { ...process.env, GIT_COMMITTER_DATE: at.toISOString() },
  });

  git("reset", "--quiet", "--hard", made.stdout.toString().trim());
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("update-ref", "refs/remotes/origin/dev", "HEAD");
}

interface Hub {
  readonly gh: Gh;
  readonly closed: string[];
}

function hub(ci: string, ...open: { author: string; at: Date }[]): Hub {
  const closed: string[] = [];

  return {
    closed,
    gh: (args) => {
      if (args[0] === "pr" && args[1] === "close" && args.includes("--delete-branch")) {
        closed.push(args[2] ?? "");

        return Promise.resolve("");
      }

      if (args.some((arg) => arg.includes("/pulls?state=open&base=dev"))) {
        return Promise.resolve(
          open
            .map(({ author, at }, index) =>
              [index + 1, author, `https://x/pull/${index + 1}`, at.toISOString()].join("\t"),
            )
            .join("\n"),
        );
      }

      return Promise.resolve(ci === "none" ? "" : `7\t${ci}\thttps://ci.example/runs/7\n`);
    },
  };
}

/** A `gh` no question may reach. */
const ASKED: Gh = () => Promise.reject(new Error("asked"));

const GREEN = "completed\tsuccess";

const due = ({ gh }: Hub) => isDue(repo, gh, NOW, LIMITS);

beforeEach(() => {
  const dir = pluginDirAt(mkdtempSync(join(tmpdir(), "daily-release-")));

  if (dir === null) throw new Error("no repository");

  repo = dir;
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  catalog("atlas");
  manifest("atlas", "0.1.0");
  write("atlas/a.ts", "a\n");
  land("feat(atlas): a");
  releasedAt(YESTERDAY);
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("the day's release", () => {
  test("is not due while nothing a user receives changed, and asks GitHub nothing", async () => {
    write("docs/x.md", "x\n");
    write("atlas/README.md", "x\n");
    land("docs: x");

    expect(await isDue(repo, ASKED, NOW, LIMITS)).toEqual({
      due: false,
      why: "no plugin changed since main",
      stale: [],
    });
  });

  test.each<readonly [string, string, () => void]>([
    ["a plugin's code changed", "atlas", () => write("atlas/a.ts", "b\n")],
    ["a version was raised and not released", "atlas", () => manifest("atlas", "0.1.1")],
    [
      "a plugin is new",
      "git",
      () => {
        catalog("atlas", "git");
        manifest("git", "1.0.0");
      },
    ],
    ["a plugin was retired", "atlas", () => catalog()],
  ])("is due once %s, dev's CI green", async (_, name, change) => {
    change();
    land("a change");

    expect(await due(hub(GREEN))).toEqual({
      due: true,
      why: `changed since main: ${name}`,
      stale: [],
    });
  });

  test("is not due twice the same day", async () => {
    releasedAt(new Date(2026, 11, 22, 1));
    write("atlas/a.ts", "b\n");
    land("fix(atlas): b");

    expect(await due(hub(GREEN))).toHaveProperty("due", false);
  });

  test.each(["completed\tfailure", "in_progress\t", "none"])(
    "is not due while dev's CI is %j",
    async (ci) => {
      write("atlas/a.ts", "b\n");
      land("fix(atlas): b");

      expect(await due(hub(ci))).toHaveProperty("due", false);
    },
  );
});

describe("a release pull request left open", () => {
  beforeEach(() => {
    write("atlas/a.ts", "b\n");
    land("fix(atlas): b");
  });

  test("by hand has the daily release wait, and stays open", async () => {
    const github = hub(
      GREEN,
      { author: FACTORY_APP, at: YESTERDAY },
      { author: "bengous", at: YESTERDAY },
    );

    expect(await due(github)).toEqual({
      due: false,
      why: "a release run by hand is under way: https://x/pull/2",
      stale: [],
    });
    expect(github.closed).toEqual([]);
  });

  test("by the App today has it wait for the next day", async () => {
    const github = hub(GREEN, { author: FACTORY_APP, at: NOW });

    expect(await due(github)).toHaveProperty("due", false);
    expect(github.closed).toEqual([]);
  });

  test("by the App on an earlier day is named to close once a new release is due, not before", async () => {
    const red = hub("completed\tfailure", { author: FACTORY_APP, at: YESTERDAY });

    expect(await due(red)).toMatchObject({ due: false, stale: [] });

    const green = hub(GREEN, { author: FACTORY_APP, at: YESTERDAY });

    const { due: ready, stale } = await due(green);

    expect({ ready, stale }).toEqual({ ready: true, stale: ["1"] });
    // Asking writes nothing, which a dry run relies on.
    expect(green.closed).toEqual([]);

    await closeStale(green.gh, stale);

    expect(green.closed).toEqual(["1"]);
  });
});

describe("a scheduled release", () => {
  const brief = { hours: [19], tz: "Europe/Paris" };

  test("opens from three hours to one before the owner's brief alone, which then lists it green while its run waits", () => {
    // 02:23, 15:59, 16:00, 17:59, 18:00, 18:01, 18:59 and 19:00 in Paris.
    const times = ["01:23", "14:59", "15:00", "16:59", "17:00", "17:01", "17:59", "18:00"];

    const opens = times.filter(
      (time) => missesBrief(new Date(`2026-12-22T${time}:00Z`), brief) === null,
    );

    expect(opens).toEqual(["15:00", "16:59", "17:00"]);
  });

  test("is told the brief's hours; one started by hand is not", () => {
    expect(parseArgs(["--hours", "19", "--tz", "Europe/Paris"])).toEqual({ dry: false, brief });
    expect(parseArgs([])).toEqual({ dry: false, brief: null });
    expect(parseArgs(["--dry-run"])).toEqual({ dry: true, brief: null });
    expect(parseArgs(["--hours", "25", "--tz", "Europe/Paris"])).toBeNull();
    expect(parseArgs(["--dry-run", "extra"])).toBeNull();
  });
});

test("the install check follows main: due once it moved, a release that then failed included", async () => {
  // SAFETY: the repository's own workflow, whose jobs carry these fields.
  const { jobs } = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows/daily-release.yml")).text(),
  ) as {
    jobs: {
      release: { outputs: object; steps: { id?: string; if?: string; run?: string }[] };
      install: { if: string };
    };
  };

  const moved = jobs.release.steps.find(({ id }) => id === "moved");

  expect(moved?.if).toBe("always() && steps.release.outcome != 'skipped'");
  expect(jobs.release.outputs).toEqual({ published: "${{ steps.moved.outputs.published }}" });
  expect(jobs.install.if).toBe("always() && needs.release.outputs.published == 'true'");

  const before = git("rev-parse", "HEAD");
  const output = join(repo, "output");

  git("branch", "-f", "main", before);
  git("remote", "add", "origin", repo);

  const published = () => {
    writeFileSync(output, "");

    const { exitCode } = Bun.spawnSync(["bash", "-c", moved?.run ?? "exit 1"], {
      cwd: repo,
      env: { ...process.env, BEFORE: before, GITHUB_OUTPUT: output },
    });

    return { exitCode, output: readFileSync(output, "utf8") };
  };

  expect(published()).toEqual({ exitCode: 0, output: "published=false\n" });

  git("checkout", "-q", "--detach");
  git("commit", "-q", "--allow-empty", "-m", "released");
  git("branch", "-f", "main", "HEAD");

  expect(published()).toEqual({ exitCode: 0, output: "published=true\n" });
});

test("the workflow runs on no schedule until it is switched on, publishes by hand only when asked, and hands each secret to the one step that needs it", async () => {
  // SAFETY: the repository's own workflow, whose job `release` carries `if` and `steps`.
  const workflow = parse(
    await Bun.file(join(import.meta.dir, "../../.github/workflows/daily-release.yml")).text(),
  ) as {
    on: { workflow_dispatch: { inputs: { publish: { default: boolean } } } };
    jobs: {
      release: {
        if: string;
        env: Record<string, string>;
        steps: { name?: string; if?: string; run?: string; env?: object }[];
      };
    };
  };

  const { if: condition, env, steps } = workflow.jobs.release;

  const holders = (secret: string) =>
    steps.filter((step) => JSON.stringify(step).includes(secret)).map(({ name }) => name);

  expect(condition).toBe("github.event_name == 'workflow_dispatch' || vars.DAILY_RELEASE == 'on'");
  expect(workflow.on.workflow_dispatch.inputs.publish.default).toBe(false);
  expect(env["PUBLISH"]).toBe("${{ github.event_name == 'schedule' || inputs.publish }}");
  expect(env["HOURS"]).toBe("${{ vars.OWNER_BRIEF_HOURS || '19' }}");
  expect(steps.find(({ name }) => name === "Is the day's release due")?.run).toContain(
    'if [ "$GITHUB_EVENT_NAME" = schedule ]; then args=(--hours "$HOURS" --tz "$ZONE")',
  );
  expect(steps.find(({ name }) => name === "Release it")?.if).toBe(
    "steps.due.outputs.due == 'true' && env.PUBLISH == 'true'",
  );
  expect(holders("secrets.CLAUDE_CODE_OAUTH_TOKEN")).toEqual(["Plan the release"]);
  expect(holders("secrets.AGENTS_APP_KEY")).toEqual(["Release it"]);
});
