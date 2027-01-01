import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Tree } from "../../.github/factory/tier.ts";
import { askTrial, type Change, judge, MODEL } from "./tier-trial.ts";

/** Answers what the schema it is handed asks for, as Claude Code does: the trial's fields, or the gate's. */
const FAKE_CLAUDE = `#!/usr/bin/env bash
answer='{"tier":"low","reason":"the schema of the gate"}'
if [[ "$*" == *'"required":["harm","seen","undo","why"]'* ]]; then
  answer='{"harm":"limited","seen":"at-use","undo":"revert","why":"x"}'
fi
echo '{"type":"result","subtype":"success","is_error":false,"modelUsage":{"${MODEL}":{}},"structured_output":'"$answer"'}'
`;

const path = process.env.PATH;

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  writeFileSync(join(dir, "claude"), FAKE_CLAUDE);
  chmodSync(join(dir, "claude"), 0o755);
  process.env.PATH = `${dir}:${path ?? ""}`;
});

afterAll(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});

test("a reading is held to the trial's answers, not to the gate's", async () => {
  const tree: Tree = { paths: () => [], read: () => new Map() };

  const change: Change = {
    files: [{ path: "README.md", previous: null, lines: 1 }],
    before: () => null,
    after: () => null,
    diff: () => "diff of README.md",
  };

  const answer = { harm: "limited", seen: "at-use", undo: "revert" };

  expect(await judge(change, tree, false, askTrial)).toMatchObject({
    tier: "low",
    answers: [answer, answer],
  });
});
