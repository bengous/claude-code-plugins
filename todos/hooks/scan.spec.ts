import { describe, expect, test } from "bun:test";

import { type Host, isExcludedPath, locate, repoRoot, type RunResult, scanRepo } from "./scan.ts";

const ROOT = "/work/repo";

const NOW = Date.UTC(2026, 9, 2);

const DAY = 86_400_000;

const COMMON = `${ROOT}/.git`;

const BUFFER = `${COMMON}/todos/findings`;

const ok = (stdout: string, isStdoutTruncated = false): RunResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  isStdoutTruncated,
});

const failed = (exitCode: number, stderr: string): RunResult => ({
  exitCode,
  stdout: "",
  stderr,
  isStdoutTruncated: false,
});

function porcelain(
  line: number,
  authoredAt: number,
  sha = "9b6920bb8d4e6b85dc8012b168a827d4219fd016",
): string {
  return [
    `${sha} ${line} ${line} 1`,
    "author-mail <me@example.com>",
    `author-time ${authoredAt / 1000}`,
    "\tline",
    "",
  ].join("\n");
}

type Fake = { readonly host: Host; readonly calls: (readonly string[])[] };

function fakeHost(answers: {
  grep: RunResult;
  blame?: Record<string, RunResult>;
  list?: string;
  email?: RunResult;
  remote?: RunResult;
  cpus?: RunResult | Error;
  findings?: Record<string, string>;
  gone?: readonly string[];
}): Fake {
  const calls: (readonly string[])[] = [];

  const host: Host = {
    run: (argv) => {
      calls.push(argv);

      if (argv[0] === "getconf") {
        return answers.cpus instanceof Error
          ? Promise.reject(answers.cpus)
          : Promise.resolve(answers.cpus ?? failed(1, ""));
      }

      if (argv.includes("--git-common-dir")) return Promise.resolve(ok(`${COMMON}\n`));

      if (argv[1] === "rev-parse") return Promise.resolve(ok(`${ROOT}\n`));

      if (argv[1] === "grep") return Promise.resolve(answers.grep);

      if (argv[1] === "config") return Promise.resolve(answers.email ?? failed(1, ""));

      if (argv[1] === "remote")
        return Promise.resolve(answers.remote ?? failed(2, "error: No such remote 'origin'"));

      return Promise.resolve(
        answers.blame?.[argv.at(-1) ?? ""] ?? failed(128, "fatal: unexpected blame"),
      );
    },
    exists: (path) => {
      if (path === BUFFER) return Promise.resolve(answers.findings !== undefined);

      if (path.startsWith(`${BUFFER}/`))
        return Promise.resolve(path.slice(BUFFER.length + 1) in (answers.findings ?? {}));

      return Promise.resolve(answers.list !== undefined);
    },
    read: (path) => {
      if (!path.startsWith(`${BUFFER}/`)) return Promise.resolve(answers.list ?? "");
      const text = answers.findings?.[path.slice(BUFFER.length + 1)];

      return text === undefined
        ? Promise.reject(new Error(`ENOENT: ${path}`))
        : Promise.resolve(text);
    },
    listFiles: () =>
      Promise.resolve([...Object.keys(answers.findings ?? {}), ...(answers.gone ?? [])]),
  };

  return { host, calls };
}

describe("scanRepo", () => {
  test("merges TODO.md items and code comments, newest first", async () => {
    const { host } = fakeHost({
      grep: ok(
        "src/a.ts\u000010\u0000// TODO: recent comment\nsrc/b.sh\u00003\u0000# FIXME: old comment\n",
      ),
      blame: {
        "src/a.ts": ok(porcelain(10, NOW - 2 * DAY)),
        "src/b.sh": ok(porcelain(3, NOW - 400 * DAY)),
        "TODO.md": ok(porcelain(1, NOW - 30 * DAY)),
      },
      list: "- list item\n",
    });

    const scan = await scanRepo(host, ROOT, ["TODO", "FIXME"], NOW);

    expect(scan.failures).toEqual([]);
    expect(scan.scannedAt).toBe(NOW);
    expect(scan.todos.map((item) => [item.source, item.text, item.commit])).toEqual([
      ["comment", "recent comment", "9b6920bb"],
      ["list", "list item", "9b6920bb"],
      ["comment", "old comment", "9b6920bb"],
    ]);
  });

  test("dates an untracked file's comments to the scan", async () => {
    const { host } = fakeHost({
      grep: ok("new.ts\u00001\u0000// TODO: brand new\n"),
      blame: { "new.ts": failed(128, "fatal: no such path 'new.ts' in HEAD") },
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual([]);
    expect(scan.todos).toEqual([
      {
        source: "comment",
        path: "new.ts",
        line: 1,
        marker: "TODO",
        tag: null,
        text: "brand new",
        commit: null,
        authoredAt: NOW,
        authorEmail: null,
      },
    ]);
  });

  test("reports a blame that fails for another reason", async () => {
    const { host } = fakeHost({
      grep: ok("a.ts\u00001\u0000// TODO: x\n"),
      blame: { "a.ts": failed(128, "fatal: bad revision") },
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual(["git blame a.ts: fatal: bad revision"]);
    expect(scan.todos).toHaveLength(1);
  });

  test("keeps the other TODOs when one blame rejects", async () => {
    const { host } = fakeHost({
      grep: ok("a.ts\u00001\u0000// TODO: x\nb.ts\u00002\u0000// TODO: y\n"),
      blame: { "b.ts": ok(porcelain(2, NOW - DAY)) },
    });

    const rejecting: Host = {
      ...host,
      run: (argv, cwd) =>
        argv[1] === "blame" && argv.at(-1) === "a.ts"
          ? Promise.reject(new Error("process.run timed out after 20000 ms"))
          : host.run(argv, cwd),
    };

    const scan = await scanRepo(rejecting, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual(["git blame a.ts: process.run timed out after 20000 ms"]);
    expect(scan.todos.map((item) => item.text)).toEqual(["x", "y"]);
  });

  test("dates every line to the scan in a repository with no commit yet", async () => {
    const { host } = fakeHost({
      grep: ok("a.ts\u00001\u0000// TODO: first\n"),
      blame: { "a.ts": failed(128, "fatal: no such ref: HEAD") },
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual([]);
    expect(scan.todos[0]?.authoredAt).toBe(NOW);
  });

  test("says when git grep output was cut", async () => {
    const { host } = fakeHost({
      grep: ok("a.ts\u00001\u0000// TODO: x\na.ts\u00002\u0000// TO", true),
      blame: { "a.ts": ok(porcelain(1, NOW)) },
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual(["git grep printed over 4 MiB: the list is cut"]);
    expect(scan.todos).toHaveLength(1);
  });

  test("finds nothing when git grep matches nothing and there is no TODO.md", async () => {
    const { host, calls } = fakeHost({ grep: failed(1, "") });
    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.todos).toEqual([]);
    expect(calls.filter((argv) => argv[1] === "blame")).toEqual([]);
  });

  test("throws when git grep fails", async () => {
    const { host } = fakeHost({ grep: failed(128, "fatal: not a git repository") });

    await expect(scanRepo(host, ROOT, ["TODO"], NOW)).rejects.toThrow(
      "git grep failed: fatal: not a git repository",
    );
  });

  test("leaves prose and data files out of the grep, and blames only the matched lines", async () => {
    const { host, calls } = fakeHost({
      grep: ok("a.ts\u00004\u0000// TODO: x\na.ts\u00009\u0000// TODO: y\n"),
      blame: { "a.ts": ok(porcelain(4, NOW) + porcelain(9, NOW)) },
    });

    await scanRepo(host, ROOT, ["TODO", "FIXME"], NOW);
    const grep = calls.find((argv) => argv[1] === "grep") ?? [];

    expect(grep).toContain("--no-recurse-submodules");
    expect(grep).toContain("--no-color");
    expect(grep).toContain(":(exclude,icase)*.md");
    expect(grep).toContain(":(exclude,icase)*.jsonl");
    expect(grep).toContain(":(exclude,icase)*.patch");
    expect(grep).toContain(":(exclude,attr:-todos)");
    expect(grep).toContain(":(exclude,attr:linguist-vendored)");
    expect(grep).toContain(":(exclude,attr:linguist-generated=true)");
    expect(grep.join(" ")).toContain("-e TODO -e FIXME");
    expect(calls.find((argv) => argv[1] === "blame")).toEqual([
      "git",
      "blame",
      "--line-porcelain",
      "-L",
      "4,4",
      "-L",
      "9,9",
      "--",
      "a.ts",
    ]);
  });
});

function record(why: string, kind: string, recordedAt: number): string {
  return JSON.stringify({
    path: "src/a.ts",
    line: 3,
    why,
    kind,
    recordedAt: new Date(recordedAt).toISOString(),
  });
}

describe("findings", () => {
  test("reads the buffer from the git common directory, apart from the TODOs, newest first", async () => {
    const { host, calls } = fakeHost({
      grep: ok("src/b.sh\u00003\u0000# FIXME: old comment\n"),
      blame: { "src/b.sh": ok(porcelain(3, NOW - 400 * DAY)) },
      findings: {
        "a1b2c3d4.json": record("retries forever", "finding", NOW - DAY),
        "9f8e7d6c.json": record("prints the token", "security", NOW - 2 * DAY),
        ".0badc0de.tmp": "half a fin",
        "notes.txt": "not a finding",
      },
    });

    const scan = await scanRepo(host, ROOT, ["FIXME"], NOW);

    expect(scan.failures).toEqual([]);
    expect(scan.todos.map((item) => [item.source, item.text])).toEqual([
      ["comment", "old comment"],
    ]);
    expect(scan.findings.map((finding) => [finding.id, finding.marker])).toEqual([
      ["a1b2c3d4", "FINDING"],
      ["9f8e7d6c", "SECURITY"],
    ]);
    expect(calls).toContainEqual([
      "git",
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
  });

  test("reports a finding it cannot read and keeps the others", async () => {
    const { host } = fakeHost({
      grep: failed(1, ""),
      findings: {
        "a1b2c3d4.json": record("retries forever", "finding", NOW),
        "0badc0de.json": record("", "finding", NOW),
      },
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual([`finding ${BUFFER}/0badc0de.json: \`why\` is empty`]);
    expect(scan.findings.map((finding) => finding.id)).toEqual(["a1b2c3d4"]);
  });

  test("skips a finding closed between the listing and its read", async () => {
    const { host } = fakeHost({
      grep: failed(1, ""),
      findings: { "a1b2c3d4.json": record("retries forever", "finding", NOW) },
      gone: ["0badc0de.json"],
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect(scan.failures).toEqual([]);
    expect(scan.findings.map((finding) => finding.id)).toEqual(["a1b2c3d4"]);
  });

  test("reads no buffer where none was recorded", async () => {
    const { host } = fakeHost({ grep: failed(1, "") });
    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect([scan.todos, scan.findings, scan.failures]).toEqual([[], [], []]);
  });
});

describe("blame concurrency", () => {
  const files = Array.from({ length: 20 }, (_, index) => `f${index}.ts`);

  async function peakBlames(cpus: RunResult | Error): Promise<number> {
    const { host } = fakeHost({
      grep: ok(files.map((file) => `${file}\u00001\u0000// TODO: x`).join("\n")),
      blame: Object.fromEntries(files.map((file) => [file, ok(porcelain(1, NOW))])),
      cpus,
    });

    let inFlight = 0;
    let peak = 0;

    const counting: Host = {
      ...host,
      run: (argv, cwd) => {
        if (argv[1] !== "blame") return host.run(argv, cwd);
        inFlight += 1;
        peak = Math.max(peak, inFlight);

        return host.run(argv, cwd).finally(() => {
          inFlight -= 1;
        });
      },
    };

    await scanRepo(counting, ROOT, ["TODO"], NOW);

    return peak;
  }

  test("runs as many blames at once as getconf counts CPUs", async () => {
    expect(await peakBlames(ok("16\n"))).toBe(16);
  });

  test("runs at most sixteen at once on a larger machine", async () => {
    expect(await peakBlames(ok("128\n"))).toBe(16);
  });

  test("runs six at once where getconf is missing or fails", async () => {
    expect(await peakBlames(new Error("Executable not found in $PATH: getconf"))).toBe(6);
    expect(await peakBlames(failed(1, "getconf: Invalid argument"))).toBe(6);
  });
});

describe("scanRepo context", () => {
  test("reports the root, the git email and the GitHub address of origin", async () => {
    const { host } = fakeHost({
      grep: failed(1, ""),
      email: ok("me@example.com\n"),
      remote: ok("git@github.com:bengous/claude-code-plugins.git\n"),
    });

    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect([scan.root, scan.userEmail, scan.issueBase]).toEqual([
      ROOT,
      "me@example.com",
      "https://github.com/bengous/claude-code-plugins",
    ]);
  });

  test("has no email or address when git has none", async () => {
    const { host } = fakeHost({ grep: failed(1, "") });
    const scan = await scanRepo(host, ROOT, ["TODO"], NOW);

    expect([scan.userEmail, scan.issueBase]).toEqual([null, null]);
  });

  test("runs no git grep without markers", async () => {
    const { host, calls } = fakeHost({ grep: failed(128, "should not run") });
    const scan = await scanRepo(host, ROOT, [], NOW);

    expect(scan.todos).toEqual([]);
    expect(calls.some((argv) => argv[1] === "grep")).toBe(false);
  });
});

function answering(answer: RunResult | Error): Host & { cwds: string[] } {
  const cwds: string[] = [];

  return {
    cwds,
    run: (_argv, cwd) => {
      cwds.push(cwd);

      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    exists: () => Promise.resolve(true),
    read: () => Promise.resolve(""),
    listFiles: () => Promise.resolve([]),
  };
}

describe("locate", () => {
  test("asks git from the file's directory", async () => {
    const asked = answering(ok(`${ROOT}\nsrc/\n`));

    expect(await locate(asked, "/link/to/repo/src/c.ts")).toEqual({ root: ROOT, path: "src/c.ts" });
    expect(asked.cwds).toEqual(["/link/to/repo/src"]);
  });

  test("reads a Windows path", async () => {
    const asked = answering(ok("C:/work/repo\nsrc/\n"));

    expect(await locate(asked, String.raw`C:\work\repo\src\c.ts`)).toEqual({
      root: "C:/work/repo",
      path: "src/c.ts",
    });
    expect(asked.cwds).toEqual([String.raw`C:\work\repo\src`]);
  });

  test("is null outside a repository, or when the directory is gone", async () => {
    expect(
      await locate(answering(failed(128, "fatal: not a git repository")), "/tmp/a.ts"),
    ).toBeNull();
    expect(await locate(answering(new Error("ENOENT")), "/gone/a.ts")).toBeNull();
  });
});

describe("isExcludedPath", () => {
  test("asks git check-attr for the excluding attributes from the root", async () => {
    const asked = answering(ok("archive/a.py\0todos\0unset\0"));
    const argv: (readonly string[])[] = [];

    const host: Host = {
      ...asked,
      run: (args, cwd) => {
        argv.push(args);

        return asked.run(args, cwd);
      },
    };

    expect(await isExcludedPath(host, ROOT, "archive/a.py")).toBe(true);
    expect(asked.cwds).toEqual([ROOT]);
    expect(argv[0]).toEqual([
      "git",
      "check-attr",
      "-z",
      "todos",
      "linguist-vendored",
      "linguist-generated",
      "--",
      "archive/a.py",
    ]);
  });

  test("is false for a path no attribute marks", async () => {
    expect(await isExcludedPath(answering(ok("a.ts\0todos\0unspecified\0")), ROOT, "a.ts")).toBe(
      false,
    );
  });

  test("throws when git check-attr fails", async () => {
    await expect(
      isExcludedPath(answering(failed(128, "fatal: not a git repository")), ROOT, "a.ts"),
    ).rejects.toThrow("git check-attr a.ts failed: fatal: not a git repository");
  });
});

describe("repoRoot", () => {
  test("is null outside a git repository", async () => {
    const host: Host = {
      run: () => Promise.resolve(failed(128, "fatal: not a git repository")),
      exists: () => Promise.resolve(false),
      read: () => Promise.resolve(""),
      listFiles: () => Promise.resolve([]),
    };

    expect(await repoRoot(host, "/tmp")).toBeNull();
  });
});
