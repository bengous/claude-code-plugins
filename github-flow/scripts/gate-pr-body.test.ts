import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verdict } from "./gate-pr-body.ts";

const GOOD = readFileSync(
  join(import.meta.dir, "..", "skills", "pr", "references", "bodies", "fix.md"),
  "utf8",
);

const LEFT_OPEN = GOOD.replace(
  "<sub>",
  "**Left open** whether the hook should also read `--body-file`.\n\n<sub>",
);

let repo = "";

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "gate-pr-body-"));
  mkdirSync(join(repo, ".git"));
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("verdict", () => {
  test("lets through a body the pr skill's check passes", () => {
    expect(verdict(GOOD, repo)).toBeNull();
  });

  test("denies a body the check refuses, with the check's findings and the way back", () => {
    const reason = verdict(LEFT_OPEN, repo) ?? "";

    expect(reason).toStartWith("The pull request body breaks the shape of the pr skill:\nbody:");
    expect(reason).toEndWith("Rewrite it with the pr skill, then call again.");
  });

  test("denies the call when the repository's caps do not read", () => {
    mkdirSync(join(repo, ".github"));
    writeFileSync(join(repo, ".github", "github-flow.json"), JSON.stringify({ pr: { nope: 1 } }));

    expect(verdict(GOOD, repo)).toContain("could not judge the body: ");
    expect(verdict(GOOD, repo)).toContain('"pr.nope" is no cap');
  });

  test.each([undefined, "", "  \n"])("lets through a call that writes no body: %p", (body) => {
    expect(verdict(body, repo)).toBeNull();
  });
});
