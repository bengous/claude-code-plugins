import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { OUTPUT_GRACE_MS } from "../core/util/exec.ts";
import { isRecord, recordField, stringField } from "../core/util/json.ts";
import { DEADLINES_MS, PROBE_TIMEOUT_MS, SCRATCH_STALE_MS } from "../hook.ts";

const DEADLINES: ReadonlyMap<string, number> = new Map([
  ["session-start", DEADLINES_MS["session-start"]],
  ["pre-edit", DEADLINES_MS["pre-edit"]],
  ["post-bash", DEADLINES_MS["post-bash"]],
  ["stop", DEADLINES_MS.stop],
]);

const manifest: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dir, "hooks.json"), "utf8"),
);

const commands = Object.entries(
  (isRecord(manifest) ? recordField(manifest, "hooks") : undefined) ?? {},
).flatMap(([event, groups]) =>
  (Array.isArray(groups) ? groups : [])
    .flatMap((group): unknown[] => {
      const hooks = isRecord(group) ? group["hooks"] : undefined;

      return Array.isArray(hooks) ? hooks : [];
    })
    .flatMap((hook) => {
      const command = isRecord(hook) ? stringField(hook, "command") : undefined;
      const subcommand = /agent-hooks\.ts"\s+(\S+)$/u.exec(command ?? "")?.[1];

      return subcommand === undefined || !isRecord(hook)
        ? []
        : [[event, subcommand, hook["timeout"], command ?? ""] as const];
    }),
);

describe("doctor's probe and SessionStart's cleanup", () => {
  test("a probe's scratch copy, its killed fixer's output grace included, dies before SessionStart may remove it", () => {
    expect(PROBE_TIMEOUT_MS + OUTPUT_GRACE_MS).toBeLessThan(SCRATCH_STALE_MS);
  });
});

describe("hooks/hooks.json", () => {
  test("wires every subcommand of the kit's Claude Code hooks", () => {
    expect(new Set(commands.map(([event, subcommand]) => `${event} ${subcommand}`))).toEqual(
      new Set([
        "SessionStart session-start",
        "PreToolUse pre-edit",
        "PostToolUse post-bash",
        "Stop stop",
        "SubagentStop stop",
      ]),
    );
  });

  test.each(commands)(
    "%s %s: its timeout outlasts the kit's deadline, so the kit answers before the harness cuts it",
    (_event, subcommand, timeout) => {
      expect(timeout).toBeNumber();
      expect(Number(timeout) * 1000).toBeGreaterThan(
        DEADLINES.get(subcommand) ?? Number.POSITIVE_INFINITY,
      );
    },
  );

  test.each([
    ["starts nothing where no directory above holds the kit's config", false],
    ["starts the kit in a subdirectory of a checkout that holds it", true],
  ])("PostToolUse post-bash %s", (_what, configured) => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "agent-hooks-guard-")));
    const command = commands.find(([, subcommand]) => subcommand === "post-bash")?.[3] ?? "";
    const cwd = path.join(dir, "repo", "with space", "deep");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(path.join(dir, "bin", "bun"), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });

    if (configured) {
      mkdirSync(path.join(dir, "repo", ".claude"));
      writeFileSync(path.join(dir, "repo", ".claude", "agent-hooks.jsonc"), "{}");
    }

    const ran = Bun.spawnSync(["sh", "-c", command], {
      cwd,
      env: {
        ...process.env,
        PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env["PATH"] ?? ""}`,
        CLAUDE_PLUGIN_ROOT: "/plugin",
      },
    });

    rmSync(dir, { recursive: true, force: true });

    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString()).toBe(configured ? "/plugin/agent-hooks.ts post-bash\n" : "");
  });
});
