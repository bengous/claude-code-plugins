import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import { type Semver, semverOf } from "./changelog.ts";
import {
  type CommitId,
  commitAt,
  type MarketplaceName,
  type SourceDir,
} from "./check-plugin-bumps.ts";
import { pageOf, type PluginUpdate, type TagName } from "./release-page.ts";
import { localDate } from "./release-plan.ts";

const FACTS = { date: localDate(new Date(2026, 11, 22)), url: "https://github.com/o/r" };

let root = "";

let repo: PluginDir;

let shipped: CommitId;

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });

  if (result.exitCode !== 0) throw new Error(result.stderr.toString());

  return result.stdout.toString().trim();
}

function write(path: string, content: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** A commit whose marketplace lists `plugins`, each in the directory of its name. */
function listing(...plugins: string[]): CommitId {
  write(
    ".claude-plugin/marketplace.json",
    JSON.stringify({
      name: "shop",
      plugins: plugins.map((name) => ({ name, source: `./${name}` })),
    }),
  );
  git("add", "-A");
  git("commit", "--quiet", "--allow-empty", "-m", "listing");

  return commitAt(repo, "HEAD");
}

function semver(text: string): Semver {
  const checked = semverOf(text);

  if (checked === null) throw new Error(`not x.y.z: ${text}`);

  return checked;
}

function update(name: string, from: string, to: string, notes: string): PluginUpdate {
  return {
    // SAFETY: the brand states a catalog name; every one passed here is a literal of the test.
    name: name as MarketplaceName,
    // SAFETY: the brand states a directory below the root; `listing` puts each plugin in the one of its name.
    source: name as SourceDir,
    // SAFETY: the brand states a tag's name; this one is made of the test's literals.
    tag: `${name}-v${to}` as TagName,
    from: semver(from),
    version: semver(to),
    notes: `## ${to} - 2026-12-22\n\n${notes}`,
    summary: `what ${name} changed`,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-page-"));

  const dir = pluginDirAt(root);

  if (dir === null) throw new Error(`not a directory: ${root}`);

  repo = dir;
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  shipped = listing("a", "b", "c", "d", "e", "f", "g", "kept", "gone", "lost");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the release's page", () => {
  test("sorts what changed by what it means to a user, and names what joined and what left", () => {
    write("fresh/.claude-plugin/plugin.json", '{"description":"Does @this <now>."}');
    write("archive/gone/README.md", "# gone (archived)\n");

    const head = listing("a", "b", "c", "d", "e", "f", "g", "kept", "fresh");

    const page = pageOf(repo, { shipped, head, ...FACTS }, [
      update("a", "1.2.0", "2.0.0", "### Removed\n\n- A."),
      update("b", "0.2.1", "0.3.0", "### Changed\n\n- B."),
      update("c", "1.2.0", "1.3.0", "### Changed\n\n- C."),
      update("d", "0.2.1", "0.2.2", "### Added\n\n- D."),
      { ...update("e", "1.0.0", "1.0.1", "### Fixed\n\n- E."), summary: null },
      update("f", "1.0.0", "1.0.1", "Internal changes only: tests."),
      update("g", "1.0.0", "1.0.1", "Internal changes only: a lockfile."),
      { ...update("fresh", "0.1.0", "0.1.0", "### Added\n\n- Fresh."), from: null },
    ]);

    expect(page).toMatchObject({
      tag: "release-2026-12-22",
      title: "Release 2026-12-22",
      notes: `Plugins: 7 updated, 1 added, 2 removed. A version links to its changelog.

## Breaking changes

- **a** [2.0.0](https://github.com/o/r/blob/a-v2.0.0/a/CHANGELOG.md): what a changed
- **b** [0.3.0](https://github.com/o/r/blob/b-v0.3.0/b/CHANGELOG.md): what b changed

## Removed plugins

- **gone**: [why, and what replaces it](https://github.com/o/r/tree/release-2026-12-22/archive/gone)
- **lost**

An installed copy no longer loads. To delete its files: \`claude plugin uninstall <plugin>@shop\`.

## New plugins

- **[fresh](https://github.com/o/r/tree/release-2026-12-22/fresh)**: Does &#64;this &lt;now>.

## New features

- **c** [1.3.0](https://github.com/o/r/blob/c-v1.3.0/c/CHANGELOG.md): what c changed
- **d** [0.2.2](https://github.com/o/r/blob/d-v0.2.2/d/CHANGELOG.md): what d changed

## Improvements and fixes

- **e** [1.0.1](https://github.com/o/r/blob/e-v1.0.1/e/CHANGELOG.md)

## Internal changes only

**f** [1.0.1](https://github.com/o/r/blob/f-v1.0.1/f/CHANGELOG.md), **g** [1.0.1](https://github.com/o/r/blob/g-v1.0.1/g/CHANGELOG.md)

To update: in Claude Code, open \`/plugin\`, tab *Marketplaces*, select \`shop\`, then *Update marketplace*.`,
    });
  });

  test("gives a new plugin's description whole, however long", () => {
    const description = `${"Does this and that. ".repeat(30)}Last words.`;
    write("fresh/.claude-plugin/plugin.json", JSON.stringify({ description }));

    const head = listing("a", "b", "c", "d", "e", "f", "g", "kept", "gone", "lost", "fresh");

    expect(pageOf(repo, { shipped, head, ...FACTS }, [])?.notes).toContain(`: ${description}\n`);
  });

  test("a section with something for the user among internal ones is no internal change", () => {
    const head = listing("a");

    const page = pageOf(repo, { shipped: head, head, ...FACTS }, [
      update(
        "a",
        "1.0.0",
        "1.0.2",
        "Internal changes only: tests.\n\n## 1.0.1 - 2026-12-21\n\n### Fixed\n\n- A.",
      ),
    ]);

    expect(page?.notes).toContain("## Improvements and fixes\n\n- **a** [1.0.2]");
  });

  test("there is none when main moves with nothing a plugin's user sees", () => {
    write("notes.md", "docs alone\n");

    const names = ["a", "b", "c", "d", "e", "f", "g", "kept", "gone", "lost"];

    expect(pageOf(repo, { shipped, head: listing(...names), ...FACTS }, [])).toBeNull();
  });

  test("a second release on a day takes the next number, on its tag and in its title", () => {
    const head = listing("a");

    git("tag", "release-2026-12-22");
    git("tag", "release-2026-12-22.2");

    expect(pageOf(repo, { shipped, head, ...FACTS }, [])).toMatchObject({
      tag: "release-2026-12-22.3",
      title: "Release 2026-12-22.3",
    });
  });
});
