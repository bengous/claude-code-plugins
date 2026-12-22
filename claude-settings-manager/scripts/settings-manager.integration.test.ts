import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CLI = join(import.meta.dir, "settings-manager.ts");

/** The programs the CLI and the scripts it generates call; nothing else is on the PATH. */
const TOOLS = ["bun", "bash", "sh", "env", "git", "grep", "diff", "tar", "cat", "dirname"];

const JSONC = `// Claude Code Settings
{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  /* block
     comment */
  "permissions": {
    "allow": ["Bash(git:*)", "Read"], // trailing comment
    "deny": ["Bash(rm -rf:*)"]
  },
  "url": "http://example.com/a//b",
  "quote": "say \\"hi\\" // not a comment",
  "hooks": { "PreToolUse": [] }
}
`;

const SYNCED = `{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "permissions": {
    "allow": [
      "Bash(git:*)",
      "Read"
    ],
    "deny": [
      "Bash(rm -rf:*)"
    ]
  },
  "url": "http://example.com/a//b",
  "quote": "say \\"hi\\" // not a comment",
  "hooks": {
    "PreToolUse": []
  }
}
`;

const BAD_JSONC = `{
  "permissions": { "allow": ["Read",], },
}
`;

const INVALID_SETTINGS = `{
  // allow should be an array
  "permissions": { "allow": "Read", "deny": {} },
  "hooks": { "PreToolCall": [], "Stop": [] }
}
`;

/** Answers two lines and records the arguments it was given in `$HOME/claude-args.txt`. */
const FAKE_CLAUDE = `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/claude-args.txt"
echo "The event PreToolCall does not exist."
echo "Use PreToolUse."
`;

let base = "";

let work = "";

let home = "";

let bin = "";

type Run = { readonly code: number | null; readonly stdout: string; readonly stderr: string };

function spawn(argv: string[], cwd: string, extra: Record<string, string> = {}): Run {
  const done = Bun.spawnSync(argv, {
    cwd,
    env: { PATH: bin, HOME: home, ...extra },
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: done.exitCode,
    stdout: Bun.stripANSI(done.stdout.toString()),
    stderr: Bun.stripANSI(done.stderr.toString()),
  };
}

function cli(args: string[], extra: Record<string, string> = {}): Run {
  return spawn(["bun", CLI, ...args], work, extra);
}

function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function read(path: string): string {
  return readFileSync(join(work, path), "utf8");
}

function isExecutable(path: string): boolean {
  return (statSync(join(work, path)).mode & 0o111) !== 0;
}

function fake(name: string, body: string): void {
  writeFileSync(join(bin, name), body);
  chmodSync(join(bin, name), 0o755);
}

function git(...args: string[]): void {
  const done = spawn(
    ["git", "-c", "user.email=me@example.com", "-c", "user.name=Me", ...args],
    work,
  );

  if (done.code !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "settings-manager-")));
  work = join(base, "work");
  home = join(base, "home");
  bin = join(base, "bin");

  for (const dir of [work, home, bin]) mkdirSync(dir);

  for (const tool of TOOLS) {
    const path = Bun.which(tool);

    if (path !== null) symlinkSync(path, join(bin, tool));
  }
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("sync", () => {
  test("writes the JSONC without its comments, strings kept whole, into a new directory", () => {
    put(work, "src.jsonc", JSONC);

    const run = cli(["sync", "--source", "src.jsonc", "--target", "out/deep/settings.json"]);

    expect(run).toEqual({
      code: 0,
      stdout: "Syncing settings...\nSynced: src.jsonc -> out/deep/settings.json\n",
      stderr: "",
    });
    expect(read("out/deep/settings.json")).toBe(SYNCED);
  });

  test("leaves the target as it was when the JSONC does not parse", () => {
    put(work, "src.jsonc", BAD_JSONC);
    put(work, "settings.json", "keep");

    const run = cli(["sync", "--source", "src.jsonc", "--target", "settings.json"]);

    expect(run.code).toBe(1);
    expect(run.stderr).toStartWith("JSONC parse error: ");
    expect(run.stderr).toEndWith("Error: Failed to parse JSONC\n");
    expect(read("settings.json")).toBe("keep");
  });

  test("refuses a missing flag or a missing source", () => {
    expect(cli(["sync", "--target", "x.json"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "Error: --source is required\nUsage: settings-manager sync --source PATH --target PATH\n",
    });
    expect(cli(["sync", "--source", "nope.jsonc", "--target", "x.json"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "Error: nope.jsonc not found\n",
    });
  });
});

describe("check", () => {
  test("answers in sync, a target without its final newline included", () => {
    put(work, "src.jsonc", JSONC);
    put(work, "settings.json", SYNCED.trimEnd());

    expect(cli(["check", "--source", "src.jsonc", "--target", "settings.json"])).toEqual({
      code: 0,
      stdout: "In sync\n",
      stderr: "",
    });
  });

  test("prints the diff, expected against actual, when the target drifted", () => {
    put(work, "src.jsonc", JSONC);
    put(work, "settings.json", SYNCED.replace('"Read"', '"Write"'));

    const run = cli(["check", "--source", "src.jsonc", "--target", "settings.json"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toBe(
      'Out of sync\n\nDiff (expected vs actual):\n6c6\n<       "Read"\n---\n>       "Write"\n',
    );
  });

  test("exits 2 when a file is missing", () => {
    put(work, "src.jsonc", JSONC);

    expect(cli(["check", "--source", "src.jsonc", "--target", "settings.json"])).toEqual({
      code: 2,
      stdout: "",
      stderr: "Warning: settings.json not found\n",
    });
  });
});

describe("validate", () => {
  test("passes valid settings", () => {
    put(work, "src.jsonc", JSONC);

    expect(cli(["validate", "--source", "src.jsonc"])).toEqual({
      code: 0,
      stdout:
        "Validating src.jsonc...\nJSONC syntax: valid\nStructure checks: passed (permissions arrays, hook event names)\n",
      stderr: "",
    });
  });

  test("names each permission list that is no array and each unknown hook event", () => {
    put(work, "src.jsonc", INVALID_SETTINGS);

    expect(cli(["validate", "--source", "src.jsonc"])).toEqual({
      code: 1,
      stdout: [
        "Validating src.jsonc...",
        "JSONC syntax: valid",
        "Validation errors:",
        "  - permissions.allow must be an array",
        "  - permissions.deny must be an array",
        "  - Unknown hook event: PreToolCall",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("names each character of a hooks value written as a string, as the bash script did", () => {
    put(work, "src.jsonc", '{ "hooks": "Stop" }');

    const run = cli(["validate", "--source", "src.jsonc"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toEndWith(
      "Validation errors:\n  - Unknown hook event: 0\n  - Unknown hook event: 1\n  - Unknown hook event: 2\n  - Unknown hook event: 3\n",
    );
  });

  test("reports a syntax error on stderr", () => {
    put(work, "src.jsonc", BAD_JSONC);

    const run = cli(["validate", "--source", "src.jsonc"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toBe("Validating src.jsonc...\n");
    expect(run.stderr).toStartWith("JSONC syntax error\nJSONC parse error: ");
  });

  test("--ai-explain frames headless Claude's answer, given the errors and the file", () => {
    put(work, "src.jsonc", INVALID_SETTINGS);
    fake("claude", FAKE_CLAUDE);

    const run = cli(["validate", "--source", "src.jsonc", "--ai-explain"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toEndWith(
      [
        "  - Unknown hook event: PreToolCall",
        "",
        "┌─ AI Analysis ─────────────────────────────────────┐",
        "│ The event PreToolCall does not exist.",
        "│ Use PreToolUse.",
        "└───────────────────────────────────────────────────┘",
        "",
      ].join("\n"),
    );

    const args = readFileSync(join(home, "claude-args.txt"), "utf8");

    expect(args).toStartWith("-p\nYou are analyzing a Claude Code settings.json validation error.");
    expect(args).toContain("Error message:\nValidation errors:\n  - permissions.allow");
    expect(args).toContain(`File content (JSONC):\n${INVALID_SETTINGS.trimEnd()}\n\nProvide:`);
    expect(args).toEndWith("--model\nhaiku\n");
  });

  test("SETTINGS_AI_EXPLAIN=1 without Claude Code installed says so", () => {
    put(work, "src.jsonc", INVALID_SETTINGS);

    const run = cli(["validate", "--source", "src.jsonc"], { SETTINGS_AI_EXPLAIN: "1" });

    expect(run.code).toBe(1);
    expect(run.stderr).toBe("Note: Install Claude Code CLI for AI-powered error explanations\n");
  });
});

describe("setup", () => {
  const FLAGS = ["--source", ".claude/__settings.jsonc", "--target", ".claude/settings.json"];

  test.each(["lefthook", "husky", "chezmoi", "none"])(
    "--dry-run with --hook-system %s says what it would write and writes nothing",
    (hooks) => {
      const run = cli(["setup", ...FLAGS, "--hook-system", hooks, "--dry-run", "--install-global"]);

      expect(run.code).toBe(0);
      expect(run.stdout).toContain("Would create: .claude/__settings.jsonc\n");
      expect(run.stdout).toContain(`Would install: ${home}/.local/bin/settings-manager\n`);
      expect(run.stdout).toContain("Setup complete!");
      expect(readdirSync(work)).toEqual([]);
      expect(readdirSync(home)).not.toContain(".local");
    },
  );

  test("lefthook: the generated scripts sync the target and refuse it staged alone", () => {
    git("init", "-q");
    put(work, ".claude/settings.json", '{"model":"opus","$schema":"old"}');

    const run = cli(["setup", ...FLAGS, "--hook-system", "lefthook"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      [
        "Converting existing .claude/settings.json",
        "Created: .claude/__settings.jsonc",
        "Created: scripts/claude/settings-sync.sh",
        "Created: scripts/claude/settings-manager.js",
        "Created: scripts/git/block-settings-json.sh",
        "Created: lefthook.yml",
        "Note: Run 'lefthook install' to activate hooks",
        "Updated: .gitattributes",
      ].join("\n"),
    );
    expect(read(".claude/__settings.jsonc")).toEndWith(
      '//\n// Schema: https://json.schemastore.org/claude-code-settings.json\n\n{\n  "$schema": "https://json.schemastore.org/claude-code-settings.json",\n  "model": "opus"\n}\n',
    );
    expect(read("lefthook.yml")).toContain("run: ./scripts/git/block-settings-json.sh\n");
    expect(read(".gitattributes")).toBe(".claude/settings.json linguist-generated=true\n");
    expect(isExecutable("scripts/claude/settings-sync.sh")).toBe(true);

    put(work, ".claude/__settings.jsonc", JSONC);
    const synced = spawn(["bash", "scripts/claude/settings-sync.sh"], work);

    expect(synced.code).toBe(0);
    expect(read(".claude/settings.json")).toBe(SYNCED);

    git("add", ".claude/settings.json");
    const blocked = spawn(["bash", "scripts/git/block-settings-json.sh"], work);

    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toContain("ERROR: Direct edits to .claude/settings.json are blocked.");

    git("add", ".claude/__settings.jsonc");

    expect(spawn(["bash", "scripts/git/block-settings-json.sh"], work).code).toBe(0);
  });

  test("lefthook: an existing configuration gets the jobs to add, not an edit", () => {
    put(work, "lefthook.yml", "pre-push:\n  jobs: []\n");

    const run = cli(["setup", ...FLAGS, "--hook-system", "lefthook"]);

    expect(run.stdout).toContain("Manual step: Add to lefthook.yml:\npre-commit:\n  jobs:\n");
    expect(read("lefthook.yml")).toBe("pre-push:\n  jobs: []\n");
  });

  test("husky: writes an executable pre-commit that runs both scripts", () => {
    const run = cli(["setup", ...FLAGS, "--hook-system", "husky"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      "Created: .husky/pre-commit\nNote: Run 'npx husky install' to activate hooks\n",
    );
    expect(isExecutable(".husky/pre-commit")).toBe(true);
    expect(read(".husky/pre-commit")).toContain(String.raw`grep -q "^\\.claude/settings\\.json$"`);
    expect(read(".husky/pre-commit")).toContain("  ./scripts/claude/settings-sync.sh\n");
  });

  test("chezmoi: the run_onchange_ script syncs ~/.claude through the copy in the source directory", () => {
    const run = cli([
      "setup",
      "--source",
      "./dot_claude/__settings.jsonc",
      "--target",
      "dot_claude/settings.json",
      "--hook-system",
      "chezmoi",
    ]);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      "Created: run_onchange_after_claude-settings.sh.tmpl\nCreated: dot_local/bin/settings-manager.js\nUpdated: .chezmoiignore\n",
    );
    expect(read(".chezmoiignore")).toBe("dot_claude/settings.json\n");

    const template = read("run_onchange_after_claude-settings.sh.tmpl");

    expect(template).toContain('# hash: {{ include "dot_claude/__settings.jsonc" | sha256sum }}');

    // What chezmoi renders: the hash line, and the source directory, this one.
    const rendered = template
      .replace(/\{\{ include .* \}\}/u, "0")
      .replace("{{ .chezmoi.sourceDir }}", work);

    put(work, "rendered.sh", rendered);
    put(home, ".claude/__settings.jsonc", JSONC);

    expect(spawn(["bash", join(work, "rendered.sh")], home).code).toBe(0);
    expect(readFileSync(join(home, ".claude/settings.json"), "utf8")).toBe(SYNCED);
  });

  test("chezmoi: an absolute --scripts-path is run where it is, not under the source directory", () => {
    const scripts = join(base, "dotfiles/bin");

    const run = cli([
      "setup",
      "--source",
      "dot_claude/__settings.jsonc",
      "--target",
      "dot_claude/settings.json",
      "--hook-system",
      "chezmoi",
      "--scripts-path",
      scripts,
    ]);

    expect(run.code).toBe(0);
    expect(existsSync(join(scripts, "settings-manager.js"))).toBe(true);
    expect(read("run_onchange_after_claude-settings.sh.tmpl")).toContain(
      `bun "${scripts}/settings-manager.js" sync`,
    );
  });

  test("none: creates the source alone and leaves an existing one unless --force", () => {
    put(work, ".claude/__settings.jsonc", "// mine\n{}");

    const kept = cli(["setup", ...FLAGS, "--hook-system", "none"]);

    expect(kept.stdout).toContain(
      "Skipping: .claude/__settings.jsonc exists (use --force)\nSkipping hook setup (--hook-system none)\n",
    );
    expect(read(".claude/__settings.jsonc")).toBe("// mine\n{}");

    cli(["setup", ...FLAGS, "--hook-system", "none", "--force"]);

    expect(read(".claude/__settings.jsonc")).toStartWith("// Claude Code Settings (JSONC");
    expect(readdirSync(work)).toEqual([".claude"]);
  });

  test("--install-global installs one file that runs alone, outside the plugin", () => {
    const run = cli(["setup", ...FLAGS, "--hook-system", "none", "--install-global"]);
    const installed = join(home, ".local/bin/settings-manager");

    expect(run.stdout).toContain(`Installed: ${installed}\n`);

    put(home, "elsewhere/src.jsonc", INVALID_SETTINGS);

    const validated = spawn(
      [installed, "validate", "--source", "src.jsonc"],
      join(home, "elsewhere"),
    );

    expect(validated.code).toBe(1);
    expect(validated.stdout).toContain("  - Unknown hook event: PreToolCall\n");
  });

  test("refuses an unknown hook system, and a missing flag with the usage", () => {
    expect(cli(["setup", ...FLAGS, "--hook-system", "pre-commit"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "Error: Invalid hook system: pre-commit\nValid options: lefthook, husky, chezmoi, none\n",
    });

    const missing = cli(["setup", "--source", "a.jsonc"]);

    expect(missing.code).toBe(1);
    expect(missing.stderr).toBe("Error: --target is required\n");
    expect(missing.stdout).toStartWith("Usage: settings-manager setup [options]\n");
  });
});

/** A cached extraction, as `schema-extract` writes it. */
function extraction(version: string, descriptions: string[]): string {
  return `${JSON.stringify(
    {
      version,
      extractedAt: "2026-01-01T00:00:00.000Z",
      totalDescribeStrings: descriptions.length,
      propertyMappings: 1,
      descriptions,
      properties: { model: "The model | to use" },
    },
    null,
    2,
  )}\n`;
}

describe("schema", () => {
  const CACHE = ".cache/claude-settings-manager";

  beforeEach(() => {
    put(home, `${CACHE}/describe-strings-1.0.0.json`, extraction("1.0.0", ["Enable the hook"]));
    put(
      home,
      `${CACHE}/describe-strings-2.0.0.json`,
      extraction("2.0.0", ["Enable the hook", "Run a bash command"]),
    );
  });

  test("schema-extract writes the schema, the reference and the extraction from a fresh cache", () => {
    const run = cli(["schema-extract", "--version", "1.0.0", "--output-dir", "out"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Using cached extraction...\n");
    expect(readdirSync(join(work, "out")).toSorted()).toEqual([
      "claude-code-1.0.0-reference.md",
      "claude-code-1.0.0.schema.json",
      "describe-strings-1.0.0.json",
    ]);
    expect(read("out/claude-code-1.0.0-reference.md")).toContain(
      "| `model` | The model \\| to use |\n",
    );
    expect(JSON.parse(read("out/claude-code-1.0.0.schema.json"))).toMatchObject({
      properties: { model: { description: "The model | to use" } },
      "x-extracted": { categories: { settings: 1, tools: 0, internal: 0 } },
    });
  });

  test("schema-diff --json names the descriptions the compared version adds", () => {
    const run = cli(["schema-diff", "--base", "1.0.0", "--compare", "2.0.0", "--json"]);

    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout.slice(run.stdout.indexOf("{")))).toEqual({
      base: "1.0.0",
      compare: "2.0.0",
      properties: { onlyInBase: [], onlyInCompare: [], inBoth: ["model"] },
      descriptions: {
        baseCount: 1,
        compareCount: 2,
        newCount: 1,
        newDescriptions: ["Run a bash command"],
      },
    });
  });

  test("refuses an unknown format", () => {
    expect(cli(["schema-extract", "--format", "pdf"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "Invalid format: pdf (use json, md, or both)\n",
    });
  });
});

test("an unknown command points at the help", () => {
  expect(cli(["frobnicate"])).toEqual({
    code: 1,
    stdout: "",
    stderr: "Error: Unknown command: frobnicate\nRun 'settings-manager help' for usage\n",
  });
  expect(cli([]).stdout).toStartWith("Usage: settings-manager <command> [options]\n");
  expect(existsSync(join(work, "settings.json"))).toBe(false);
});
