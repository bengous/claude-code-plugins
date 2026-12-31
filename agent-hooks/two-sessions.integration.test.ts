import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync, utimesSync } from "node:fs";
import path from "node:path";

import { recordField, stringField } from "./core/util/json.ts";
import { STATE_TTL_MS, writesPath } from "./state.ts";
import type { Json, TempRepo } from "./test-support.ts";
import {
  createTempRepo,
  fakeTool,
  fixtureIn,
  hookOutput,
  removeTempRepo,
  scrubGitEnv,
  writeConfig,
  writeRepoFile,
} from "./test-support.ts";
import { runVerify } from "./verify.ts";

/** Two sessions of one checkout, A and B, both started before either writes. */
let temp: TempRepo;

const LINT = '"lanes": { "lint": { "on": "**/*.ts", "takes": "files", "run": "lint {files}" } }';

beforeEach(async () => {
  scrubGitEnv();
  temp = createTempRepo({ "src/clean.ts": "ok\n", "src/old.ts": "ok\n" });
  fakeTool(temp.repo, "lint", 'grep -Hn bad "$@" && exit 1; exit 0');
  writeConfig(temp.repo, `{ ${LINT} }`);

  for (const session of ["A", "B"]) {
    await hookOutput(
      "session-start",
      fixtureIn("session-start-startup", temp.repo, { session_id: session }),
    );
  }
});

afterEach(() => {
  removeTempRepo(temp);
});

/** The Write tool: its hook, then the content the hook leaves it, on disk. */
async function toolWrite(session: string, file: string, content: string, agent: Json = {}) {
  const output = await hookOutput(
    "pre-edit",
    fixtureIn("pre-edit-write", temp.repo, {
      session_id: session,
      tool_input: { file_path: path.join(temp.repo, file), content },
      ...agent,
    }),
  );

  const specific = output === null ? undefined : recordField(output, "hookSpecificOutput");
  const updated = specific === undefined ? undefined : recordField(specific, "updatedInput");
  const left = updated === undefined ? undefined : stringField(updated, "content");
  writeRepoFile(temp.repo, file, left ?? content);
}

/** The end of a Bash command that Claude Code says changed `files`. */
async function bashEnds(session: string, ...files: string[]): Promise<void> {
  await hookOutput(
    "post-bash",
    fixtureIn("post-bash", temp.repo, {
      session_id: session,
      tool_response: {
        bashEditDiff: {
          files: [],
          moreFiles: files.length,
          changedFiles: files.map((file) => path.join(temp.repo, file)),
        },
      },
    }),
  );
}

/** The files the session's Stop blocks on, in the order of the report. */
async function blockedBy(session: string): Promise<string[]> {
  const output = await hookOutput(
    "stop",
    fixtureIn("stop", temp.repo, { session_id: session, background_tasks: [] }),
  );

  return output?.["decision"] === "block"
    ? [...String(output["reason"]).matchAll(/^(\S+?):\d+:/gmu)].map((match) => match[1] ?? "")
    : [];
}

/** What `verify` prints as its scope and exits with, run by `session` or, with null, from a terminal. */
async function verifiedBy(session: string | null): Promise<{ scope: string; code: number }> {
  const lines: string[] = [];

  const code = await runVerify({
    place: { checkout: temp.repo, configFile: path.join(temp.repo, ".claude/agent-hooks.jsonc") },
    cwd: temp.repo,
    session,
    all: false,
    files: [],
    print: (line) => lines.push(line),
  });

  return { scope: lines[0] ?? "", code };
}

describe("two sessions in one checkout", () => {
  test("a file one writes with a file tool blocks that session alone, fixed before the write or not", async () => {
    fakeTool(temp.repo, "tag", 'printf "// tag\\n" >> "$1"');
    writeConfig(
      temp.repo,
      `{ "fixers": { "tag": { "on": "src/x.ts", "file": "tag {file}" } }, ${LINT} }`,
    );
    await toolWrite("B", "src/x.ts", "bad\n");
    await toolWrite("B", "src/y.ts", "bad\n");
    await toolWrite("A", "src/clean.ts", "still ok\n");

    expect(await blockedBy("A")).toEqual([]);
    expect(await blockedBy("B")).toEqual(["src/x.ts", "src/y.ts"]);
  });

  test("a file written by a session started elsewhere, whose Stop runs no check here, does not block the other", async () => {
    writeRepoFile(temp.repo, "src/old.ts", "ok\nbad\n");
    process.env["CLAUDE_PROJECT_DIR"] = temp.dir;
    await toolWrite("B", "src/x.ts", "bad\n");
    await hookOutput(
      "pre-edit",
      fixtureIn("pre-edit-edit", temp.repo, {
        session_id: "B",
        tool_input: {
          file_path: path.join(temp.repo, "src/clean.ts"),
          old_string: "ok",
          new_string: "bad",
        },
      }),
    );
    writeRepoFile(temp.repo, "src/clean.ts", "bad\n");

    expect(await blockedBy("B")).toEqual([]);

    process.env["CLAUDE_PROJECT_DIR"] = temp.repo;

    expect(await blockedBy("A")).toEqual(["src/old.ts"]);
  });

  test("a file one writes with Bash blocks that session alone when Claude Code lists it", async () => {
    writeRepoFile(temp.repo, "src/x.ts", "bad\n");
    await bashEnds("B", "src/x.ts");

    expect(await blockedBy("A")).toEqual([]);
    expect(await blockedBy("B")).toEqual(["src/x.ts"]);
  });

  test("a file no session is known to have written blocks both", async () => {
    writeRepoFile(temp.repo, "src/x.ts", "bad\n");
    await bashEnds("B");

    expect(await blockedBy("A")).toEqual(["src/x.ts"]);
    expect(await blockedBy("B")).toEqual(["src/x.ts"]);
  });

  test("a file both wrote blocks both, the second write unlisted or not", async () => {
    await toolWrite("B", "src/x.ts", "bad\n");
    writeRepoFile(temp.repo, "src/x.ts", "still bad\n");
    await toolWrite("A", "src/y.ts", "bad\n");
    await toolWrite("B", "src/y.ts", "still bad\n");

    expect(await blockedBy("A")).toEqual(["src/x.ts", "src/y.ts"]);
    expect(await blockedBy("B")).toEqual(["src/x.ts", "src/y.ts"]);
  });

  test("a file one wrote with a listed Bash command still blocks it once the other edits that file", async () => {
    writeRepoFile(temp.repo, "src/x.ts", "bad\n");
    await bashEnds("A", "src/x.ts");
    await toolWrite("B", "src/x.ts", "bad\nand more\n");

    expect(await blockedBy("A")).toEqual(["src/x.ts"]);
    expect(await blockedBy("B")).toEqual(["src/x.ts"]);
  });

  test("a file one writes while the other's Bash command runs blocks its writer alone, though the command lists it", async () => {
    await toolWrite("A", "src/x.ts", "bad\n");
    await bashEnds("B", "src/x.ts");

    expect(await blockedBy("A")).toEqual(["src/x.ts"]);
    expect(await blockedBy("B")).toEqual([]);
  });

  test("so does a file its writer then reformats with a Bash command, though the other's command lists that too", async () => {
    await toolWrite("A", "src/x.ts", "bad\n");
    writeRepoFile(temp.repo, "src/x.ts", "bad;\n");
    await bashEnds("A", "src/x.ts");
    await bashEnds("B", "src/x.ts");

    expect(await blockedBy("A")).toEqual(["src/x.ts"]);
    expect(await blockedBy("B")).toEqual([]);
  });

  test("a subagent's file blocks its session, not the other", async () => {
    await toolWrite("B", "src/x.ts", "bad\n", { agent_id: "a1", agent_type: "general-purpose" });

    expect(await blockedBy("A")).toEqual([]);
    expect(await blockedBy("B")).toEqual(["src/x.ts"]);
  });

  test("a file the writer's own Stop fixers rewrite stays its own", async () => {
    fakeTool(temp.repo, "tag", 'printf "// tag\\n" >> "$1"');
    writeConfig(
      temp.repo,
      `{ "fixers": { "tag": { "on": "**/*.ts", "file": "tag {file}", "at": "stop" } }, ${LINT} }`,
    );
    await toolWrite("B", "src/x.ts", "bad\n");
    writeRepoFile(temp.repo, "src/unknown.ts", "bad\n");

    expect(await blockedBy("B")).toEqual(["src/unknown.ts", "src/x.ts"]);
    expect(await blockedBy("A")).toEqual(["src/unknown.ts"]);

    // A command of A that ran through that Stop lists what the fixers left.
    await bashEnds("A", "src/x.ts");

    expect(await blockedBy("A")).toEqual([]);
    expect(await verifiedBy("A")).toMatchObject({ scope: expect.not.stringContaining("src/x.ts") });
  });

  test.each(["A", "B"])(
    "a log of %s that does not read whole keeps the file checked",
    async (session) => {
      await toolWrite("B", "src/x.ts", "bad\n");
      appendFileSync(writesPath(session, temp.repo), '{"file":"src/');

      expect(await blockedBy("A")).toEqual(["src/x.ts"]);
    },
  );

  test("`verify` leaves out the other session's files too", async () => {
    await toolWrite("B", "src/x.ts", "bad\n");
    await toolWrite("A", "src/clean.ts", "still ok\n");
    await blockedBy("A");

    expect(await verifiedBy("A")).toEqual({ scope: "scope: src/clean.ts", code: 0 });
  });

  test("`verify` checks the files of the session that runs it, whichever was saved last", async () => {
    await toolWrite("B", "src/x.ts", "bad\n");
    await blockedBy("A");

    expect(await verifiedBy("B")).toEqual({ scope: "scope: src/x.ts", code: 1 });
  });

  test("`verify` run outside any session keeps the other's file, changed since the last one started", async () => {
    await toolWrite("B", "src/x.ts", "bad\n");
    await blockedBy("A");

    expect(await verifiedBy(null)).toMatchObject({
      scope: expect.stringContaining("src/x.ts"),
      code: 1,
    });
  });

  test("a session's start removes the logs no session wrote to for the states' time to live", async () => {
    await toolWrite("B", "src/x.ts", "ok\n");
    const log = writesPath("B", temp.repo);
    await hookOutput("session-start", fixtureIn("session-start-startup", temp.repo));

    expect(existsSync(log)).toBeTrue();

    const old = new Date(Date.now() - STATE_TTL_MS - 1000);
    utimesSync(log, old, old);
    await hookOutput("session-start", fixtureIn("session-start-startup", temp.repo));

    expect(readdirSync(temp.stateDir)).not.toContain(path.basename(log));
  });
});
