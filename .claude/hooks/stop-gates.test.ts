import { describe, expect, test } from "bun:test";

import { parseStopInput, skipsGates } from "./stop-gates.ts";

const FIRST_STOP = {
  cwd: "/repo",
  sessionId: undefined,
  continuing: false,
  planMode: false,
  editing: false,
};

describe("parseStopInput", () => {
  test("returns null on invalid JSON and on JSON that is no object", () => {
    for (const raw of ["not json", "", "null", "5", '"text"', "[]"]) {
      expect(parseStopInput(raw)).toBeNull();
    }
  });

  test("reads a first Stop in the default mode", () => {
    const raw = JSON.stringify({
      cwd: "/repo",
      stop_hook_active: false,
      permission_mode: "default",
      background_tasks: [],
    });

    expect(parseStopInput(raw)).toEqual(FIRST_STOP);
    expect(parseStopInput("{}")).toEqual({ ...FIRST_STOP, cwd: undefined });
  });

  test("reads the session's id", () => {
    expect(parseStopInput('{"session_id":"abc"}')?.sessionId).toBe("abc");
    expect(parseStopInput('{"session_id":7}')?.sessionId).toBeUndefined();
  });

  test("reads the Stop that follows a block, and plan mode", () => {
    expect(parseStopInput('{"stop_hook_active":true}')?.continuing).toBe(true);
    expect(parseStopInput('{"permission_mode":"plan"}')?.planMode).toBe(true);
  });

  test("reads a subagent, a workflow or a teammate that is running or pending as editing", () => {
    for (const type of ["subagent", "workflow", "teammate"]) {
      for (const status of ["running", "pending"]) {
        const raw = JSON.stringify({ background_tasks: [{ type, status }] });

        expect(parseStopInput(raw)?.editing).toBe(true);
      }
    }
  });

  test("reads a finished task and a background shell as not editing", () => {
    const finished = JSON.stringify({ background_tasks: [{ type: "subagent", status: "done" }] });
    const shell = JSON.stringify({ background_tasks: [{ type: "shell", status: "running" }] });

    expect(parseStopInput(finished)?.editing).toBe(false);
    expect(parseStopInput(shell)?.editing).toBe(false);
  });

  test("reads fields of another type as absent", () => {
    const raw = JSON.stringify({
      cwd: 42,
      stop_hook_active: "true",
      permission_mode: ["plan"],
      background_tasks: [null, "subagent", 7, { type: 1, status: 2 }],
    });

    expect(parseStopInput(raw)).toEqual({ ...FIRST_STOP, cwd: undefined });
    expect(parseStopInput('{"background_tasks":"running"}')?.editing).toBe(false);
  });
});

describe("skipsGates", () => {
  test("runs the gates on a first Stop", () => {
    expect(skipsGates(FIRST_STOP)).toBe(false);
  });

  test("skips the Stop that follows a block, plan mode, and a session whose task still edits", () => {
    expect(skipsGates({ ...FIRST_STOP, continuing: true })).toBe(true);
    expect(skipsGates({ ...FIRST_STOP, planMode: true })).toBe(true);
    expect(skipsGates({ ...FIRST_STOP, editing: true })).toBe(true);
  });
});
