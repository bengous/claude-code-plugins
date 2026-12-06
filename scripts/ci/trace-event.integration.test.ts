import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "trace-event.ts");

interface Received {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

let received: Received[] = [];

let status = 200;

let server: ReturnType<typeof Bun.serve>;

let bin: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      received.push({
        path: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
        body: await request.json(),
      });

      return new Response("{}", { status });
    },
  });
  bin = mkdtempSync(join(tmpdir(), "trace-event-"));
  // A `gh` that answers any read of a pull request with one merged that closes #701.
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash\necho '{"body":"Closes #701.","head":{"sha":"abcdef1234"},"merged_at":"2026-12-07T10:40:00Z","merge_commit_sha":"fedcba9"}'\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
});

afterAll(async () => {
  await server.stop(true);
  rmSync(bin, { recursive: true, force: true });
});

async function run(args: readonly string[], token: string): Promise<{ code: number; out: string }> {
  received = [];

  const child = Bun.spawn(["bun", SCRIPT, ...args], {
    env: {
      PATH: `${bin}:${process.env["PATH"]}`,
      AXIOM_INGEST_TOKEN: token,
      AXIOM_URL: `http://localhost:${server.port}`,
      GITHUB_RUN_ID: "555",
      GITHUB_RUN_ATTEMPT: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { code: await child.exited, out: `${out}${err}` };
}

const DISPATCH = [
  "dispatch",
  "--repo",
  "o/r",
  "--issue",
  "701",
  "--by",
  "dispatch",
  "--session",
  "session_01abc",
];

test("without the token nothing leaves and the step succeeds", async () => {
  const { code, out } = await run(DISPATCH, "");

  expect(code).toBe(0);
  expect(out).toContain("trace: off, no AXIOM_INGEST_TOKEN");
  expect(received).toEqual([]);
});

test("a dispatch reaches the dataset as one OTLP log record with its issue and its session", async () => {
  status = 200;
  const { code, out } = await run(DISPATCH, "xaat-test-token");

  expect(code).toBe(0);
  expect(out).toContain("trace: sent factory.dispatch to claude-logs");
  expect(out).not.toContain("xaat-test-token");
  expect(received).toHaveLength(1);
  expect(received[0]?.path).toBe("/v1/logs");
  expect(received[0]?.headers).toMatchObject({
    authorization: "Bearer xaat-test-token",
    "x-axiom-dataset": "claude-logs",
    "content-type": "application/json",
  });
  expect(JSON.stringify(received[0]?.body)).toContain(
    `{"key":"ccr.session.id","value":{"stringValue":"cse_01abc"}}`,
  );
  expect(JSON.stringify(received[0]?.body)).toContain(
    `{"key":"factory.issue","value":{"stringValue":"701"}}`,
  );
});

test("a merge reads its pull request through gh and carries the issue its body closes", async () => {
  status = 200;
  const { code } = await run(["merge", "--repo", "o/r", "--pr", "750"], "xaat-test-token");

  expect(code).toBe(0);
  expect(JSON.stringify(received[0]?.body)).toContain(
    `{"key":"factory.issue","value":{"stringValue":"701"}}`,
  );
  expect(JSON.stringify(received[0]?.body)).toContain(
    `{"key":"factory.merge_sha","value":{"stringValue":"fedcba9"}}`,
  );
});

test("an Axiom that refuses the record leaves a warning and a step that succeeds", async () => {
  status = 500;
  const { code, out } = await run(DISPATCH, "xaat-test-token");

  expect(code).toBe(0);
  expect(out).toContain("::warning title=Trace not sent::Axiom answered 500 to factory.dispatch");
  expect(out).not.toContain("xaat-test-token");
});

test("a malformed call fails in one line, before any send", async () => {
  const { code, out } = await run(
    ["dispatch", "--repo", "o/r", "--issue", "seven", "--by", "dispatch"],
    "xaat-test-token",
  );

  expect(code).toBe(2);
  expect(out).toStartWith("usage: bun ./scripts/ci/trace-event.ts dispatch");
  expect(received).toEqual([]);
});
