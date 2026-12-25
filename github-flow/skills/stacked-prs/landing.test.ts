import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SKILL = readFileSync(join(import.meta.dir, "SKILL.md"), "utf8");

const GIT_DOC = readFileSync(
  join(import.meta.dir, "..", "..", "..", "docs", "repo-ops", "git.md"),
  "utf8",
);

const GATED_HEADING = "## Under the factory gate";

function gatedSection(): string {
  const start = SKILL.indexOf(GATED_HEADING);

  expect(start).toBeGreaterThan(-1);

  const end = SKILL.indexOf("\n## ", start + GATED_HEADING.length);

  return SKILL.slice(start, end === -1 ? undefined : end);
}

// The steps a session follows are the numbered items and the paragraph on a moving dev.
function gatedSteps(): string[] {
  return gatedSection()
    .split("\n")
    .filter(
      (line) =>
        /^\d+\. /u.test(line) || line.startsWith("When `<trunk>` or a layer takes a commit"),
    );
}

const REWRITES = [
  /gh stack (submit|link|sync|rebase|push|modify|merge)/u,
  /git rebase/u,
  /--force/u,
  /gh pr merge(?! <n> --auto --squash)/u,
];

describe("stacked-prs under the factory gate", () => {
  test("names the directory that marks the gate", () => {
    expect(gatedSection()).toContain("git ls-files :/.github/factory");
  });

  test("no step groups the layers, rewrites a pushed one or lands the stack at once", () => {
    const steps = gatedSteps();

    expect(steps.length).toBeGreaterThanOrEqual(7);

    for (const step of steps) for (const rewrite of REWRITES) expect(step).not.toMatch(rewrite);
  });

  test("opens each layer on the one below, with the default branch as trunk, whatever its name", () => {
    // Without `--fill`, gh asks for a title, which an agent's terminal cannot answer.
    expect(gatedSteps().join("\n")).toContain(
      "gh pr create --head <layer> --base <layer-below> --fill",
    );
    expect(gatedSection()).toContain("`<trunk>` is the repository's default branch");
    expect(gatedSection()).not.toContain("`dev`");
  });

  test("lands bottom to top: base to the trunk, the trunk in by merge, plain push", () => {
    const steps = gatedSteps().join("\n");

    const order = ["-f base=<trunk>", "git merge origin/<trunk>", "`git push`, plain"].map((s) =>
      steps.indexOf(s),
    );

    for (const at of order) expect(at).toBeGreaterThan(-1);

    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  test("a layer carries every commit of the layer below before it takes the trunk", () => {
    const steps = gatedSteps();
    const merge = steps.find((step) => step.startsWith("5. "));

    expect(merge).toBeDefined();

    const below = merge?.indexOf("git merge FETCH_HEAD") ?? -1;

    expect(merge).toContain("git fetch origin pull/<n-below>/head");
    expect(below).toBeGreaterThan(-1);
    expect(below).toBeLessThan(merge?.indexOf("git merge origin/<trunk>") ?? -1);
    expect(steps.join("\n")).toContain(
      "merges the layer below (`git merge <layer-below>`) as soon as that one takes a commit",
    );
  });

  test("forbids every command that groups, rewrites or lands at once", () => {
    const never = gatedSection()
      .split("\n")
      .find((line) => line.startsWith("Never, on a pushed layer"));

    for (const cmd of [
      "gh stack rebase",
      "gh stack sync",
      "gh stack push",
      "gh stack submit",
      "gh stack link",
      "gh stack modify",
      "gh stack merge",
      "git rebase",
      "--force-with-lease",
    ]) {
      expect(never).toContain(cmd);
    }
  });

  test("the git procedures send a stack to the skill's gated section", () => {
    const bullet = GIT_DOC.split("\n").find((line) =>
      line.startsWith("- A stack (`github-flow:stacked-prs`)"),
    );

    expect(bullet).toContain(GATED_HEADING.slice(3));
    expect(bullet).toContain("with a merge");
  });
});
