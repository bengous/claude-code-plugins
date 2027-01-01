import { describe, expect, test } from "bun:test";

import { commandRefs, namedPaths, refLinks, runTexts } from "./extract-refs.ts";

const known = new Set([
  "scripts/build.ts",
  "scripts/lib/env.sh",
  "scripts/run.sh",
  "build.ts",
  ".claude/commands/review.md",
  ".github/actions/setup/action.yml",
  "tools/check.py",
  "app/jobs/nightly.py",
  "app/tool/__main__.py",
  "src/shop/cli.py",
  "conf/a.json",
  "plugin/build.ts",
]);

const refs = (line: string, from = "ci.sh", paths: readonly string[] = []) =>
  commandRefs(line, from, known, { paths }).map(({ target, kind }) => `${kind} ${target}`);

describe("commandRefs", () => {
  test("a runner, an assignment, a dot or nothing before a path starts it", () => {
    expect(refs("bun ./scripts/build.ts --out dist")).toEqual(["run scripts/build.ts"]);
    expect(refs("FAST=1 scripts/run.sh && . scripts/lib/env.sh")).toEqual([
      "run scripts/run.sh",
      "run scripts/lib/env.sh",
    ]);
    expect(refs("exec flock -w 5 /tmp/a.lock bun run scripts/build.ts")).toEqual([
      "run scripts/build.ts",
    ]);
    expect(refs("if ! scripts/run.sh; then exit 1; fi")).toEqual(["run scripts/run.sh"]);
    expect(refs("sudo -u ci env X=1 timeout 10 scripts/run.sh")).toEqual(["run scripts/run.sh"]);
    expect(refs("bash -lc 'cp conf/a.json . && scripts/run.sh'")).toEqual([
      "name conf/a.json",
      "run scripts/run.sh",
    ]);
    expect(refs("exec bun run build.ts")).toEqual(["run build.ts"]);
  });

  test("a path handed to another program is named, not started", () => {
    expect(refs("cp scripts/build.ts /tmp")).toEqual(["name scripts/build.ts"]);
    expect(refs("readonly ENV=scripts/lib/env.sh")).toEqual(["name scripts/lib/env.sh"]);
    expect(refs("files=(scripts/run.sh)")).toEqual(["name scripts/run.sh"]);
    expect(refs("chmod +x scripts/run.sh scripts/lib/env.sh")).toEqual([
      "name scripts/run.sh",
      "name scripts/lib/env.sh",
    ]);
    expect(refs("bunx linter scripts/build.ts")).toEqual(["name scripts/build.ts"]);
  });

  test("a runner starts one file, never the data it is given", () => {
    expect(refs("bun scripts/build.ts --config conf/a.json tools/check.py")).toEqual([
      "run scripts/build.ts",
      "name conf/a.json",
      "name tools/check.py",
    ]);
    expect(refs("tsx --tsconfig conf/a.json scripts/build.ts")).toEqual([
      "name conf/a.json",
      "run scripts/build.ts",
    ]);
  });

  test("python -m starts the module's file, a package's __main__.py", () => {
    expect(refs("python -m app.jobs.nightly --out conf/a.json")).toEqual([
      "run app/jobs/nightly.py",
      "name conf/a.json",
    ]);
    expect(refs("X=1 timeout 10 .venv/bin/python3.12 -um app.tool")).toEqual([
      "run app/tool/__main__.py",
    ]);
    expect(refs("uv run -m app.tool && poetry run python -m tools.check")).toEqual([
      "run app/tool/__main__.py",
      "run tools/check.py",
    ]);
    expect(refs("uv run --module app.tool")).toEqual(["run app/tool/__main__.py"]);
    expect(refs("$(PYTHON) -u -m app.tool")).toEqual(["run app/tool/__main__.py"]);
    expect(refs("python -m coverage run -m app.tool")).toEqual(["run app/tool/__main__.py"]);
    expect(refs("cd app && python -m jobs.nightly")).toEqual(["run app/jobs/nightly.py"]);
  });

  test("python -m reads the folder nearest to the file first", () => {
    const files = new Set(["api/worker.py", "worker/__main__.py"]);

    const started = (from: string) =>
      commandRefs("python -m worker", from, files).map(({ target }) => target);

    expect(started("api/run.sh")).toEqual(["api/worker.py"]);
    expect(started("run.sh")).toEqual(["worker/__main__.py"]);
  });

  test("python -m finds a module in the folders imports start from", () => {
    expect(refs("python -m shop.cli", "ci.sh", ["src/"])).toEqual(["run src/shop/cli.py"]);
    expect(refs("bash -c 'python -m shop.cli'", "ci.sh", ["lib", "src"])).toEqual([
      "run src/shop/cli.py",
    ]);
    expect(refs("python -m shop.cli")).toEqual([]);
  });

  test("an installed module, and the -m of another program, start nothing", () => {
    expect(refs("python -m pytest -m app.tool")).toEqual([]);
    expect(refs('git commit --author "$BOT" -m app.tool')).toEqual([]);
    expect(refs("git commit -m app.tool && uv run pytest -m app.tool")).toEqual([]);
    expect(refs("python gone.py -m app.tool")).toEqual([]);
  });

  test("a path after a cd is read from its folder, and from anywhere when the text computes it", () => {
    expect(refs("cd plugin && bun ./build.ts")).toEqual(["run plugin/build.ts"]);
    expect(refs("(cd plugin && bun build.ts); bun build.ts")).toEqual([
      "run plugin/build.ts",
      "run build.ts",
    ]);
    expect(refs("cd /tmp && bun build.ts")).toEqual([]);
    expect(refs('cd "$(dirname "$0")/.." && bun build.ts')).toEqual(["run build.ts"]);
    expect(refs('cd plugin && bun "$ROOT/build.ts"')).toEqual(["run build.ts"]);
  });

  test("a path behind a variable or an expression is read from where it can start", () => {
    expect(refs('bun "$ROOT/scripts/build.ts"')).toEqual(["run scripts/build.ts"]);
    expect(refs("bash ${CLAUDE_PLUGIN_ROOT}/run.sh", "scripts/hooks.json")).toEqual([
      "run scripts/run.sh",
    ]);
    expect(refs("node ${{ github.workspace }}/scripts/build.ts")).toEqual(["run scripts/build.ts"]);
    expect(refs("$/.github/actions/setup")).toEqual(["run .github/actions/setup/action.yml"]);
  });

  test("a printed message and a file that is not there give nothing", () => {
    expect(refs('echo "edit scripts/build.ts"; scripts/gone.sh')).toEqual([]);
    expect(refs("cat <<EOF\nbash scripts/run.sh\nEOF\n. scripts/lib/env.sh")).toEqual([
      "run scripts/lib/env.sh",
    ]);
  });

  test("a command inside a printed message runs", () => {
    expect(refs('echo "v=$(bun scripts/build.ts)" >> "$OUT"')).toEqual(["run scripts/build.ts"]);
    expect(refs("printf '%s' `scripts/run.sh`")).toEqual(["run scripts/run.sh"]);
  });

  test("a comment gives nothing, after a command too", () => {
    expect(refs("ls # bash scripts/run.sh\n# scripts/run.sh")).toEqual([]);
  });

  test("a prompt that is a slash command starts its file", () => {
    expect(refs("/review 12")).toEqual(["run .claude/commands/review.md"]);
  });
});

test("runTexts reads what runs, at any depth, and leaves the rest", () => {
  expect(
    runTexts({
      name: "bun scripts/name.ts",
      jobs: { a: { steps: [{ run: "one" }, { uses: "two", with: { path: "scripts" } }] } },
      scripts: { build: "three" },
      hooks: { Stop: [{ hooks: [{ command: "four 4", args: ["five", "a b"] }] }] },
      services: { web: { entrypoint: ["six", "seven"] } },
      agent: { prompt: "eight" },
    }),
  ).toEqual([
    { text: "one", starts: true },
    { text: "two", starts: true },
    { text: "three", starts: true },
    { text: "four 4 five 'a b'", starts: true },
    { text: "six seven", starts: true },
    { text: "eight", starts: false },
  ]);
});

test("namedPaths reads whole strings and joined ones, neither imports nor comments", () => {
  const source = [
    'import x from "./lib/x.ts";',
    '// "scripts/old.ts"',
    'const a = "scripts/build.ts";',
    'const b = join(import.meta.dir, "..", "lib", "env.sh");',
    'const c = "a sentence with scripts/build.ts inside";',
  ].join("\n");

  expect(namedPaths(source)).toEqual([
    { raw: "scripts/build.ts", line: 3 },
    { raw: "../lib/env.sh", line: 4 },
  ]);
});

const link = (files: Record<string, string>) =>
  refLinks(new Map(Object.entries(files)), new Set(Object.keys(files)));

/** A settings file whose server has the name of the module it starts. */
const moduleServer = (...args: readonly string[]) =>
  JSON.stringify({ mcpServers: { "app.server": { command: "uv", args } } }, null, 2);

describe("refLinks", () => {
  test("each link shows its line, a start wins over a name, and a comment gives none", () => {
    expect(
      link({
        "scripts/run.sh": "# bash scripts/old.sh\ncat scripts/lib.sh\nsource scripts/lib.sh\n",
        "scripts/lib.sh": "",
        "scripts/old.sh": "",
      }),
    ).toEqual([["scripts/run.sh", "scripts/lib.sh", "run", "scripts/run.sh:3"]]);
  });

  test("a command escaped in JSON shows the line that holds the file's name", () => {
    expect(
      link({
        "hooks.json": '{\n  "Stop": [\n    { "command": "bash \\"$DIR/stop.sh\\"" }\n  ]\n}\n',
        "stop.sh": "",
      }),
    ).toEqual([["hooks.json", "stop.sh", "run", "hooks.json:3"]]);
  });

  test("a server's command and its arguments are one command", () => {
    const servers = { a: { command: "bun", args: ["server.ts", "--config", "conf/a.json"] } };

    expect(
      link({
        ".mcp.json": JSON.stringify({ mcpServers: servers }, null, 2),
        "server.ts": "",
        "conf/a.json": "",
      }),
    ).toEqual([
      [".mcp.json", "server.ts", "run", ".mcp.json:6"],
      [".mcp.json", "conf/a.json", "name", ".mcp.json:8"],
    ]);
  });

  test("python -m shows its line, in a step and in a list of arguments", () => {
    const modules = { "app/server.py": "", "app/jobs/nightly.py": "" };

    expect(
      link({
        ...modules,
        ".github/workflows/nightly.yml":
          "jobs:\n  a:\n    steps:\n      - run: |\n          python -m pytest\n          python -m app.jobs.nightly\n",
        ".mcp.json": moduleServer("run", "-m", "app.server"),
        "long.json": moduleServer("run", "--module", "app.server"),
      }),
    ).toEqual([
      [
        ".github/workflows/nightly.yml",
        "app/jobs/nightly.py",
        "run",
        ".github/workflows/nightly.yml:6",
      ],
      [".mcp.json", "app/server.py", "run", ".mcp.json:8"],
      ["long.json", "app/server.py", "run", "long.json:8"],
    ]);
  });

  test("a recipe, an image, a tox command and a process start files; a dependency and a list name them", () => {
    const scripts = { "scripts/a.sh": "", "scripts/b.ts": "", "scripts/c.py": "" };

    const kinds = (path: string, source: string): string[] =>
      link({ ...scripts, [path]: source }).map(
        ([, to, kind, at]) => `${kind} ${to} ${at?.split(":")[1]}`,
      );

    expect(kinds("Makefile", "all: scripts/b.ts\n\t@scripts/a.sh \\\n\t  scripts/c.py\n")).toEqual([
      "name scripts/b.ts 1",
      "run scripts/a.sh 2",
      "name scripts/c.py 3",
    ]);
    expect(kinds("Dockerfile", "COPY scripts/b.ts .\nRUN ./scripts/a.sh\n")).toEqual([
      "name scripts/b.ts 1",
      "run scripts/a.sh 2",
    ]);
    expect(kinds("Dockerfile", 'CMD ["python3", "scripts/c.py"]')).toEqual(["run scripts/c.py 1"]);
    expect(kinds("Procfile", "web: scripts/a.sh\n")).toEqual(["run scripts/a.sh 1"]);
    expect(
      kinds(
        "tox.ini",
        "[testenv]\ncommands =\n  scripts/a.sh\nomit =\n  scripts/c.py\n; scripts/b.ts\n",
      ),
    ).toEqual(["run scripts/a.sh 3", "name scripts/c.py 5"]);
    expect(
      kinds("a.toml", 'include = [\n  "scripts/b.ts",\n]\n[tasks]\ncheck = "scripts/a.sh"\n'),
    ).toEqual(["name scripts/b.ts 2", "run scripts/a.sh 5"]);
  });

  test("the end of a workflow wakes the one that waits on its name", () => {
    expect(
      link({
        ".github/workflows/ci.yml": "name: Tests\non: push\n",
        ".github/workflows/merge.yml":
          "name: Merge\non:\n  workflow_run:\n    workflows: [Tests, Gone]\n",
        ".github/workflows/odd.yml": "on: { workflow_run: { workflows: Tests } }\n",
        ".github/workflows/one.yml": "on: { workflow_run: { workflows: [Merge] } }\n",
      }),
    ).toEqual([
      [
        ".github/workflows/ci.yml",
        ".github/workflows/merge.yml",
        "wake",
        ".github/workflows/merge.yml:4",
      ],
      [
        ".github/workflows/merge.yml",
        ".github/workflows/one.yml",
        "wake",
        ".github/workflows/one.yml:1",
      ],
    ]);
  });

  test("a sparse checkout lists files and starts none", () => {
    expect(
      link({
        ".github/workflows/ci.yml":
          "jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n        with:\n          sparse-checkout: scripts/a.ts\n",
        "scripts/a.ts": "",
      }),
    ).toEqual([]);
  });

  test("a config that does not parse gives no link and stops nothing", () => {
    expect(link({ "a.json": "{ run: ", "b.yml": "a: [\n\t- b", "c.sh": "" })).toEqual([]);
  });
});
