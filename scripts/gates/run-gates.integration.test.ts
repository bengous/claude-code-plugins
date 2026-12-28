import { expect, test } from "bun:test";
import { tmpdir } from "node:os";

import { runGate } from "./run-gates.ts";

test("a gate gets the environment without what a cloud thread sets for its own children", async () => {
  const command = 'echo "${KEPT:-unset} ${CLAUDE_CODE_MCP_SERVE_CHILD:-unset}"';
  const env = { PATH: process.env["PATH"], KEPT: "kept", CLAUDE_CODE_MCP_SERVE_CHILD: "1" };

  expect(await runGate(tmpdir(), "a-gate", command, env)).toEqual({
    gate: "a-gate",
    command,
    exitCode: 0,
    output: "kept unset",
  });
});
