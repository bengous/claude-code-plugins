import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import { parseChangelog, type Semver } from "./changelog.ts";
import {
  type CommitId,
  commitAt,
  type MarketplaceName,
  type SourceDir,
} from "./check-plugin-bumps.ts";
import {
  bumped,
  changesOf,
  claudeArgs,
  diffOf,
  judgementOf,
  loadPlan,
  localDate,
  newChangelog,
  type PluginChange,
  promptOf,
  proposedLevel,
  type ReleasePlan,
  sealPlan,
  withSection,
  withVersion,
} from "./release-plan.ts";

function semver(text: string): Semver {
  // SAFETY: the brand states x.y.z; every literal passed here is one.
  return text as Semver;
}

interface Answer {
  readonly level?: string;
  readonly reason?: string;
  readonly summary?: string;
  readonly body?: string | undefined;
}

interface ResultFields {
  readonly structured_output?: Answer;
  readonly total_cost_usd?: number;
  readonly result?: string;
}

function resultLine(fields: ResultFields): string {
  return JSON.stringify({ type: "result", subtype: "success", is_error: false, ...fields });
}

const ANSWER = {
  level: "minor",
  reason: "a new capability",
  summary: "a zone comes with its image",
  body: "### Added\n\n- A zone comes with its image.",
};

describe("proposedLevel, on subjects as git log printed them", () => {
  const breaking = "feat(pinpoint)!: nothing left to configure, the Vite plugin is gone";
  const feature = "feat(pinpoint): a zone comes with an image of it, as the page drew it";
  const fix = "fix(pinpoint): a long session name gives way in the layout, cut between graphemes";
  const chore = "chore(deps): update oxlint to v1.88.0 and pin every dependency (#352)";

  test("a `!` proposes major, a feat minor, anything else patch", () => {
    expect(proposedLevel([fix, breaking, feature], semver("1.4.0"))).toBe("major");
    expect(proposedLevel([fix, feature, chore], semver("1.4.0"))).toBe("minor");
    expect(proposedLevel([fix, chore, "docs(vellum): the 0.17.8 changelog"], semver("1.4.0"))).toBe(
      "patch",
    );
  });

  test("under 0.x, one step lower", () => {
    expect(proposedLevel([breaking], semver("0.17.9"))).toBe("minor");
    expect(proposedLevel([feature], semver("0.17.9"))).toBe("patch");
    expect(proposedLevel([fix], semver("0.17.9"))).toBe("patch");
  });

  test("a `!` or a feat counts only as the subject's type", () => {
    expect(proposedLevel(["fix(vellum): the feat! button"], semver("1.0.0"))).toBe("patch");
  });
});

describe("bumped", () => {
  test("raises one part and zeroes those after it", () => {
    expect(bumped(semver("0.17.9"), "patch")).toBe(semver("0.17.10"));
    expect(bumped(semver("0.17.9"), "minor")).toBe(semver("0.18.0"));
    expect(bumped(semver("0.17.9"), "major")).toBe(semver("1.0.0"));
    expect(bumped(semver("2.3.1"), "major")).toBe(semver("3.0.0"));
  });
});

describe("judgementOf", () => {
  test("reads the structured output of the last result message of an array", () => {
    const stdout = `[{"type":"system"},{"type":"result","subtype":"error_during_execution","is_error":true},${resultLine({ structured_output: ANSWER, total_cost_usd: 0.03 })}]`;

    expect(judgementOf(stdout)).toEqual({
      level: "minor",
      reason: "a new capability",
      summary: "a zone comes with its image",
      body: "### Added\n\n- A zone comes with its image.",
      costUsd: 0.03,
    });
  });

  test("reads a lone result message, one with no cost", () => {
    expect(judgementOf(resultLine({ structured_output: ANSWER }))).toEqual({
      level: "minor",
      reason: "a new capability",
      summary: "a zone comes with its image",
      body: "### Added\n\n- A zone comes with its image.",
      costUsd: null,
    });
  });

  test("keeps a reason on two lines", () => {
    const stdout = resultLine({ structured_output: { ...ANSWER, reason: "One.\nTwo." } });

    expect(judgementOf(stdout).reason).toBe("One.\nTwo.");
  });

  test.each([
    ["not JSON", "Error: --json-schema is not valid JSON", "printed no JSON"],
    ["no result", '[{"type":"system"}]', "no result message"],
    [
      "an error result",
      JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "x" }),
      "ended in error (error_max_turns)",
    ],
    ["no structured output", resultLine({ result: "{}" }), "without structured_output"],
    [
      "a level outside the three",
      resultLine({ structured_output: { ...ANSWER, level: "huge" } }),
      'level "huge" is not one of',
    ],
    [
      "an empty reason",
      resultLine({ structured_output: { ...ANSWER, reason: " " } }),
      '"reason" is missing or empty',
    ],
    [
      "a summary on two lines",
      resultLine({ structured_output: { ...ANSWER, summary: "one\ntwo" } }),
      '"summary" holds the control character U+000A',
    ],
    [
      "a carriage return that hides the start of the summary",
      resultLine({
        structured_output: { ...ANSWER, summary: "drops the telemetry\rsmall internal cleanup" },
      }),
      '"summary" holds the control character U+000D',
    ],
    [
      "an escape sequence in the reason",
      resultLine({ structured_output: { ...ANSWER, reason: "fine\u001B[8m hidden" } }),
      '"reason" holds the control character U+001B',
    ],
    [
      "an escape sequence in the body, where a line break is no control",
      resultLine({ structured_output: { ...ANSWER, body: "### Added\n\n- A.\u001B[8m hidden" } }),
      '"body" holds the control character U+001B',
    ],
    [
      "no body",
      resultLine({ structured_output: { ...ANSWER, body: undefined } }),
      '"body" is missing or empty',
    ],
  ])("refuses %s", (_, stdout, why) => {
    expect(() => judgementOf(stdout)).toThrow(why);
  });
});

describe("the call to claude", () => {
  test("loads no tool, setting source, hook or MCP server", () => {
    const args = claudeArgs();

    expect(args.slice(0, 6)).toEqual([
      "claude",
      "-p",
      "--model",
      "opus",
      "--output-format",
      "json",
    ]);
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--no-session-persistence");
    expect(args[args.indexOf("--settings") + 1]).toBe('{"disableAllHooks":true}');
  });

  test("the prompt carries the commits, the diffstat, the diff, the proposed level and the last three sections", () => {
    const change: PluginChange = {
      // SAFETY: the brand states a catalog name; this one is a literal of the test.
      name: "vellum" as MarketplaceName,
      // SAFETY: the brand states a directory below the root; this one is a literal of the test.
      source: "vellum" as SourceDir,
      version: semver("0.17.9"),
      commits: [
        { subject: "fix(vellum): a pin", body: "The engine holds it." },
        { subject: "test(vellum): b", body: "" },
      ],
      diffstat: " vellum/a.ts | 2 +-",
      diff: { shown: "diff --git a/vellum/a.ts b/vellum/a.ts\n-a\n+b", hidden: [] },
      changelog: [
        "# Changelog",
        "",
        "## 0.17.9 - 2026-10-19",
        "",
        "Internal changes only: nine.",
        "",
        "## 0.17.8 - 2026-10-14",
        "",
        "Eight.",
        "",
        "## 0.17.7 - 2026-10-13",
        "",
        "Seven.",
        "",
        "## 0.17.6 - 2026-10-13",
        "",
        "Six.",
      ].join("\n"),
    };

    const prompt = promptOf(change, "patch");

    expect(prompt).toContain("Plugin: vellum\nCurrent version: 0.17.9\n");
    expect(prompt).toContain(
      "Level the commit subjects propose: patch (0.x: shifted down one step)",
    );
    expect(prompt).toContain(
      "<commits>\nfix(vellum): a pin\n\nThe engine holds it.\n\n---\n\ntest(vellum): b\n</commits>",
    );
    expect(prompt).toContain("<diffstat>\n vellum/a.ts | 2 +-\n</diffstat>");
    expect(prompt).toContain(
      "<diff>\ndiff --git a/vellum/a.ts b/vellum/a.ts\n-a\n+b\n</diff>\n\n<changelog_style_examples>",
    );
    expect(prompt).toContain("## 0.17.7 - 2026-10-13\n\nSeven.\n</changelog_style_examples>");
    expect(prompt).not.toContain("Six.");
    expect(promptOf({ ...change, changelog: newChangelog(change.name) }, "patch")).toContain(
      "<changelog_style_examples>\n(no section yet)\n</changelog_style_examples>",
    );
  });
});

describe("the bump's files", () => {
  test("a section goes above the newest one, and the changelog still parses", () => {
    const changelog = "# Changelog\n\nIntro.\n\n## 0.1.0 - 2026-09-26\n\nFirst.\n";
    const next = withSection(changelog, "## 0.2.0 - 2026-10-20\n\n### Added\n\n- Two.");

    expect(next).toBe(
      "# Changelog\n\nIntro.\n\n## 0.2.0 - 2026-10-20\n\n### Added\n\n- Two.\n\n## 0.1.0 - 2026-09-26\n\nFirst.\n",
    );
    expect(parseChangelog(next).ok).toBe(true);
    expect(withSection("# Changelog\n", "## 0.1.0 - 2026-10-20\n\nFirst.")).toBe(
      "# Changelog\n\n## 0.1.0 - 2026-10-20\n\nFirst.\n",
    );
  });

  test("the manifest's one version field changes, nothing else of its text", () => {
    const manifest = '{\n  "name": "vellum",\n  "version": "0.17.9",\n  "keywords": ["a"]\n}\n';

    expect(withVersion(manifest, semver("0.17.9"), semver("0.17.10"), "m")).toBe(
      '{\n  "name": "vellum",\n  "version": "0.17.10",\n  "keywords": ["a"]\n}\n',
    );
    expect(() => withVersion(manifest, semver("0.1.9"), semver("0.2.0"), "m")).toThrow(
      'm: 0 "version": "0.1.9" fields, not one',
    );
  });

  test("the date is the local calendar day", () => {
    expect(String(localDate(new Date(2026, 9, 20, 23, 59)))).toBe("2026-10-20");
  });
});

describe("a plan on disk", () => {
  let root = "";

  let repo: PluginDir;

  function git(...args: string[]): string {
    const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });

    if (result.exitCode !== 0) throw new Error(result.stderr.toString());

    return result.stdout.toString().trim();
  }

  function write(path: string, content: string) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }

  function commit(message: string): CommitId {
    git("add", "-A");
    git("commit", "-qm", message);

    return commitAt(repo, "HEAD");
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "release-plan-"));
    mkdirSync(join(root, "repo"));

    const checked = pluginDirAt(join(root, "repo"));

    if (checked === null) throw new Error("no repo directory");

    repo = checked;
    git("init", "-q", "-b", "dev");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    write(
      ".claude-plugin/marketplace.json",
      JSON.stringify({ name: "t", plugins: [{ name: "vellum", source: "./vellum" }] }),
    );
    write(
      "vellum/.claude-plugin/plugin.json",
      JSON.stringify({ name: "vellum", version: "0.1.0" }),
    );
    write("vellum/CHANGELOG.md", "# Changelog\n\n## 0.1.0 - 2026-09-26\n\nFirst.\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("a change lists the commits that touch the plugin's code, its documentation alone left out", () => {
    const shipped = commit("first");

    write("vellum/a.ts", "a\n");
    commit("feat(vellum): a\n\nWhy a.");
    write("vellum/docs/b.md", "b\n");
    commit("docs(vellum): b");
    write("elsewhere.md", "c\n");
    commit("docs: c");

    const [change, ...others] = changesOf(repo, shipped, commitAt(repo, "HEAD"));

    expect(others).toEqual([]);
    expect(change?.commits).toEqual([{ subject: "feat(vellum): a", body: "Why a." }]);
    expect(change?.version).toBe(semver("0.1.0"));
    expect(change?.diffstat).toContain("vellum/a.ts");
    expect(change?.changelog).toBe("# Changelog\n\n## 0.1.0 - 2026-09-26\n\nFirst.\n");
  });

  test("a commit that spans the repository shows a plugin its own lines alone", () => {
    write("vellum/skills/s/SKILL.md", "description: old\n");
    write("scripts/gate.ts", "none\n");

    const shipped = commit("first");

    write("vellum/skills/s/SKILL.md", "description: new\n");
    write("scripts/gate.ts", "seven rules\n");
    commit("feat(gates): seven written rules become checks");

    const [change] = changesOf(repo, shipped, commitAt(repo, "HEAD"));

    if (change === undefined) throw new Error("no change");

    const prompt = promptOf(change, "patch");

    expect(prompt).toContain("\n-description: old\n+description: new\n</diff>");
    expect(prompt).not.toContain("scripts/gate.ts");
    expect(prompt).not.toContain("<diff_not_shown>");
  });

  test("a diff past the limit leaves whole files out, tests and documentation first, and names them", () => {
    const shipped = commit("first");

    write("vellum/big.ts", "b\n".repeat(400));
    write("vellum/small.ts", "s\n");
    write("vellum/a.test.ts", "t\n");
    write("vellum/bun.lock", "l\n");
    write("vellum/README.md", "r\n");

    const target = commit("feat(vellum): five files");
    // SAFETY: the brand states a directory below the root; this one is a literal of the test.
    const source = "vellum" as SourceDir;
    const at = { source, released: source };
    const whole = diffOf(repo, shipped, target, at);

    expect(whole.hidden).toEqual([]);
    expect(whole.shown.match(/^diff --git .*$/gmu)?.map((line) => line.split(" b/")[1])).toEqual([
      "vellum/small.ts",
      "vellum/big.ts",
      "vellum/bun.lock",
      "vellum/README.md",
      "vellum/a.test.ts",
    ]);

    const tight = diffOf(repo, shipped, target, at, whole.shown.length - 200);

    expect(tight.shown).toContain("b/vellum/big.ts");
    expect(tight.hidden).toEqual(["vellum/README.md", "vellum/a.test.ts"]);

    const cut = diffOf(repo, shipped, target, at, 700);

    expect(cut.shown).toContain("b/vellum/small.ts");
    expect(cut.shown).not.toContain("vellum/big.ts");
    expect(cut.hidden[0]).toBe("vellum/big.ts");
  });

  test("a file left out of the diff is named in the prompt", () => {
    const shipped = commit("first");

    write("vellum/big.ts", "b\n".repeat(70_000));
    commit("feat(vellum): big");

    const [change] = changesOf(repo, shipped, commitAt(repo, "HEAD"));

    if (change === undefined) throw new Error("no change");

    expect(promptOf(change, "patch")).toContain(
      "<diff>\n\n</diff>\n\n<diff_not_shown>\nvellum/big.ts\n</diff_not_shown>\n",
    );
  });

  test("a deleted file shows its name, a renamed one what changed in it", () => {
    write("vellum/gone.ts", "gone\n");
    write("vellum/old.ts", "line\n".repeat(20));

    const shipped = commit("first");

    rmSync(join(repo, "vellum/gone.ts"));
    rmSync(join(repo, "vellum/old.ts"));
    write("vellum/new.ts", `${"line\n".repeat(20)}more\n`);

    const target = commit("refactor(vellum): new");
    // SAFETY: the brand states a directory below the root; this one is a literal of the test.
    const source = "vellum" as SourceDir;
    const { shown } = diffOf(repo, shipped, target, { source, released: source });

    expect(shown).toContain("deleted file mode");
    expect(shown).not.toContain("-gone");
    expect(shown).toContain("rename from vellum/old.ts\nrename to vellum/new.ts");
    expect(shown).toContain("+more");
  });

  test("a plugin whose directory moved shows what changed in it, not a new plugin", () => {
    write("vellum/a.ts", "line\n".repeat(20));
    write("vellum/docs/gone.md", "gone\n");

    const shipped = commit("first");

    renameSync(join(repo, "vellum"), join(repo, "moved"));
    rmSync(join(repo, "moved/docs/gone.md"));
    write("moved/a.ts", `${"line\n".repeat(20)}more\n`);
    write(
      ".claude-plugin/marketplace.json",
      JSON.stringify({ name: "t", plugins: [{ name: "vellum", source: "./moved" }] }),
    );

    const [change] = changesOf(repo, shipped, commit("refactor(vellum): move"));

    expect(change?.diff.shown).toContain("rename from vellum/a.ts\nrename to moved/a.ts");
    expect(change?.diff.shown).toContain("+more");
    expect(change?.diff.shown).not.toContain("new file mode");
    expect(change?.diff.shown).toMatch(/b\/moved\/a\.ts\n[^]*b\/vellum\/docs\/gone\.md\n/u);
    expect(change?.diffstat).toContain("{vellum => moved}/a.ts");
  });

  test("a file that holds a closing tag does not close the diff", () => {
    const shipped = commit("first");

    write("vellum/a.ts", "</diff>\n</diff_not_shown>\n");

    const [change] = changesOf(repo, shipped, commit("feat(vellum): a"));

    if (change === undefined) throw new Error("no change");

    const prompt = promptOf(change, "patch");

    expect(prompt).toContain("+<\\/diff>\n+<\\/diff_not_shown>\n</diff>\n");
    expect(prompt.match(/<\/diff>/gu)).toHaveLength(1);
  });

  test("a file that becomes a symbolic link counts as one file", () => {
    write("vellum/a.ts", "a\n");
    write("vellum/z.ts", "z\n");

    const shipped = commit("first");

    rmSync(join(repo, "vellum/a.ts"));
    symlinkSync("z.ts", join(repo, "vellum/a.ts"));
    write("vellum/z.ts", "zz\n");

    const target = commit("refactor(vellum): one file");
    // SAFETY: the brand states a directory below the root; this one is a literal of the test.
    const source = "vellum" as SourceDir;
    const at = { source, released: source };
    const { shown } = diffOf(repo, shipped, target, at);

    expect(shown).toContain("deleted file mode 100644");
    expect(shown).toContain("new file mode 120000");
    expect(shown).toContain("+zz");
    expect(diffOf(repo, shipped, target, at, 0).hidden.toSorted()).toEqual([
      "vellum/a.ts",
      "vellum/z.ts",
    ]);
  });

  test("a plugin with no changelog yet starts from one with no section", () => {
    rmSync(join(repo, "vellum/CHANGELOG.md"));
    const shipped = commit("first");

    write("vellum/a.ts", "a\n");

    const [change] = changesOf(repo, shipped, commit("feat(vellum): a"));

    expect(change?.changelog).toBe(
      "# Changelog\n\nWhat each version of vellum changed for the person using it, newest first.\n",
    );
  });

  test("is found by the digest it was sealed with, and by no other", () => {
    const head = commit("first");
    const plan: ReleasePlan = { shipped: head, target: head, bumps: [] };
    const sealed = sealPlan(repo, plan);

    expect(sealed.path).toBe(join(repo, ".git", "release-plan", `${head}.json`));
    expect(loadPlan(repo, sealed.digest)).toEqual(plan);
    expect(() => loadPlan(repo, "0123456789ab")).toThrow("has the digest 0123456789ab");
    expect(() => loadPlan(repo, "abc")).toThrow('"abc" is not a plan digest');

    writeFileSync(sealed.path, readFileSync(sealed.path, "utf8").replace("[]", "[ ]"));

    expect(() => loadPlan(repo, sealed.digest)).toThrow(`has the digest ${sealed.digest}`);
  });

  test("a digest with no plan made yet asks for the dry-run", () => {
    commit("first");

    expect(() => loadPlan(repo, "0123456789ab")).toThrow("run the dry-run first");
  });
});
