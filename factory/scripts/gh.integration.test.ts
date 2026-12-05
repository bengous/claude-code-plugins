import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ghAnswer } from "./gh.ts";

const RESET =
  'Get "https://api.github.com/repos/o/r/labels": read tcp 10.0.0.2:4000->140.82.121.5:443: read: connection reset by peer';

/** Records each call, then fails as many as `FAKE_GH_FAILS` with `FAKE_GH_ERROR` before answering `ok`. */
const FAKE_GH = `#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_CALLS"
calls=$(wc -l <"$FAKE_GH_CALLS")
if (( calls <= FAKE_GH_FAILS )); then
  echo "$FAKE_GH_ERROR" >&2
  exit 1
fi
echo ok
`;

let dir: string;

let path: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  path = process.env.PATH;
  process.env.PATH = `${dir}:${path ?? ""}`;
  process.env.FAKE_GH_CALLS = join(dir, "calls");
  writeFileSync(process.env.FAKE_GH_CALLS, "");
});

afterEach(() => {
  process.env.PATH = path;
  delete process.env.FAKE_GH_CALLS;
  delete process.env.FAKE_GH_FAILS;
  delete process.env.FAKE_GH_ERROR;
  rmSync(dir, { recursive: true, force: true });
});

function failFirst(count: number, error: string): void {
  process.env.FAKE_GH_FAILS = String(count);
  process.env.FAKE_GH_ERROR = error;
}

const calls = (): number => readFileSync(join(dir, "calls"), "utf8").split("\n").length - 1;

describe("ghAnswer on a connection that drops", () => {
  test("tries a read again and answers what the second try printed", async () => {
    failFirst(1, RESET);

    expect(await ghAnswer(["api", "repos/o/r/labels"])).toEqual({ kind: "ok", stdout: "ok\n" });
    expect(calls()).toBe(2);
  });

  test("tries a PUT again, which sets the same state twice", async () => {
    failFirst(1, RESET);

    const answer = await ghAnswer(
      ["api", "-X", "PUT", "repos/o/r/rulesets/1", "--input", "-"],
      "{}",
    );

    expect(answer.kind).toBe("ok");
    expect(calls()).toBe(2);
  });

  test("does not try a POST again: GitHub may have created the thing before the answer was lost", async () => {
    failFirst(1, RESET);

    const answer = await ghAnswer(
      ["api", "-X", "POST", "repos/o/r/rulesets", "--input", "-"],
      "{}",
    );

    expect(answer).toEqual({ kind: "failed", reason: RESET });
    expect(calls()).toBe(1);
  });

  test("gives up after three tries and answers the last failure", async () => {
    failFirst(3, RESET);

    expect(await ghAnswer(["api", "repos/o/r/labels"])).toEqual({ kind: "failed", reason: RESET });
    expect(calls()).toBe(3);
  });

  test("does not try again a call whose body makes `gh api` send a POST", async () => {
    failFirst(1, RESET);

    const answer = await ghAnswer(["api", "repos/o/r/labels", "--input", "-"], "{}");

    expect(answer).toEqual({ kind: "failed", reason: RESET });
    expect(calls()).toBe(1);
  });

  test("does not try again a command other than `api` that may write", async () => {
    failFirst(1, RESET);

    const answer = await ghAnswer(["pr", "create", "--title", "t", "--body", "b"]);

    expect(answer).toEqual({ kind: "failed", reason: RESET });
    expect(calls()).toBe(1);
  });

  test("tries a `list` of another command again", async () => {
    failFirst(1, RESET);

    expect(await ghAnswer(["secret", "list", "--repo", "o/r"])).toEqual({
      kind: "ok",
      stdout: "ok\n",
    });
    expect(calls()).toBe(2);
  });

  test("does not try again an error GitHub answered", async () => {
    failFirst(1, "gh: Not Found (HTTP 404)");

    expect(await ghAnswer(["api", "repos/o/r/environments/factory"])).toEqual({
      kind: "failed",
      reason: "gh: Not Found (HTTP 404)",
    });
    expect(calls()).toBe(1);
  });
});
