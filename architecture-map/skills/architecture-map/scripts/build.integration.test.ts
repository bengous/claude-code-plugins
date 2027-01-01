import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HERE = import.meta.dir;

const EXAMPLES = join(HERE, "..", "examples");

let dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "architecture-map-test-"));

  dirs.push(dir);

  return dir;
}

test("the demo builds into a page and a preview, and reports its views and its journey", () => {
  const dir = scratch();
  const out = join(dir, "nested", "map.html");
  const preview = join(dir, "preview.html");

  const run = Bun.spawnSync([
    "bun",
    join(HERE, "build.ts"),
    "--graph",
    join(EXAMPLES, "demo.graph.json"),
    "--config",
    join(EXAMPLES, "demo.config.json"),
    "--out",
    out,
    "--preview",
    preview,
  ]);

  const stdout = run.stdout.toString();

  expect(run.exitCode).toBe(0);
  expect(stdout).toContain("29 files, 67 links");
  expect(stdout).toContain('view "today": ok 54, warn 5, bad 8');
  expect(stdout).toContain('view "proposal": ok 58, warn 9, bad 0; 9 file(s) moved, 20 stay');
  expect(stdout).toContain('view "moments": ok 67, warn 0, bad 0');
  expect(stdout).toContain(
    'journey "order": 7 step(s), 7 on a measured link, 0 on a text of the code',
  );
  expect(stdout).not.toContain("note:");
  expect(readFileSync(out, "utf8")).toStartWith("<title>Shop site plan</title>");
  expect(existsSync(preview)).toBe(true);
});

test("a config error is one line on stderr and exit 1", () => {
  const dir = scratch();

  const run = Bun.spawnSync([
    "bun",
    join(HERE, "build.ts"),
    "--graph",
    join(dir, "missing.json"),
    "--out",
    join(dir, "map.html"),
  ]);

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toStartWith("build: cannot read the graph");
});

const ISOLATED = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** A tree where a workflow starts a script that imports another and opens a page of GitHub. */
function shipTree(): string {
  const dir = scratch();

  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  mkdirSync(join(dir, "scripts"));
  writeFileSync(
    join(dir, ".github", "workflows", "ship.yml"),
    "name: ship\non: push\njobs:\n  ship:\n    steps:\n      - run: |\n          # bun scripts/old.ts\n          bun scripts/ship.ts\n",
  );
  writeFileSync(
    join(dir, "scripts", "ship.ts"),
    'import { tag } from "./tag.ts";\n\nawait fetch(`/repos/${tag}/releases`);\n',
  );
  writeFileSync(join(dir, "scripts", "tag.ts"), 'export const tag = "v1";\n');
  writeFileSync(join(dir, "scripts", "old.ts"), "export {};\n");

  return dir;
}

function script(name: string, ...args: readonly string[]) {
  const run = Bun.spawnSync(["bun", join(HERE, name), ...args], { env: ISOLATED });

  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
}

const SHIP_CONFIG = {
  source: "https://example.test/blob/{sha}/",
  pieces: { "github/release": { label: "The release" } },
  views: [
    {
      id: "ship",
      phases: ["Push", "Release"],
      lanes: [
        { label: "Scripts", cells: { Push: [".github/**"], Release: ["scripts/**"] } },
        { label: "GitHub", cells: { Release: ["github/*"] } },
      ],
    },
  ],
  journeys: [
    {
      id: "ship",
      label: "How does it ship?",
      steps: [
        { from: ".github/workflows/ship.yml", to: "scripts/ship.ts", say: "A push starts it." },
        {
          from: "scripts/ship.ts",
          to: "github/release",
          say: "It opens the release.",
          proof: ["scripts/ship.ts", "/releases`"],
        },
      ],
    },
  ],
};

test("a tree is measured, its workflow linked, and each step shows its line at the commit", () => {
  const tree = shipTree();
  const work = scratch();
  const graph = join(work, "graph.json");
  const config = join(work, "map.config.json");
  const page = join(work, "map.html");
  const build = ["--graph", graph, "--config", config, "--root", tree, "--out", page];

  const git = (...args: readonly string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: tree, env: ISOLATED })
      .stdout.toString()
      .trim();

  writeFileSync(join(tree, "gone.yml"), "run: bun scripts/ship.ts\n");
  writeFileSync(join(tree, "scripts", "gone.ts"), "export {};\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "ship");
  // Deleted, not staged: git still lists them.
  rmSync(join(tree, "gone.yml"));
  rmSync(join(tree, "scripts", "gone.ts"));

  expect(script("extract-js.ts", tree, "--out", graph).code).toBe(0);
  expect(script("extract-refs.ts", tree, "--graph", graph, "--out", graph).out).toStartWith(
    "1 config and shell files, 1 links added",
  );

  writeFileSync(config, JSON.stringify(SHIP_CONFIG));

  expect(script("build.ts", ...build).out).toContain(
    'journey "ship": 2 step(s), 1 on a measured link, 1 on a text of the code',
  );

  const html = readFileSync(page, "utf8");

  expect(html).toContain(`"source":"https://example.test/blob/${git("rev-parse", "HEAD")}/"`);
  expect(html).toContain('"at":".github/workflows/ship.yml:8"');
  expect(html).toContain('"at":"scripts/ship.ts:3"');

  rmSync(page);
  writeFileSync(join(tree, "scripts", "ship.ts"), 'import { tag } from "./tag.ts";\n');

  const stale = script("build.ts", ...build);

  expect(stale.code).toBe(1);
  expect(stale.err).toBe(
    'build: journey "ship", step 2 (scripts/ship.ts -> github/release): scripts/ship.ts no longer says "/releases`"\n',
  );
  expect(existsSync(page)).toBe(false);
});

test("a module under src/ that a workflow starts with python -m is linked to its step", () => {
  const tree = scratch();
  const graph = join(tree, "graph.json");

  mkdirSync(join(tree, ".github", "workflows"), { recursive: true });
  mkdirSync(join(tree, "src", "shop"), { recursive: true });
  writeFileSync(
    join(tree, ".github", "workflows", "nightly.yml"),
    "on: push\njobs:\n  a:\n    steps:\n      - run: python -m shop.nightly\n",
  );
  writeFileSync(join(tree, "src", "shop", "nightly.py"), "print(1)\n");

  script("extract-python.ts", tree, "--path", "src", "--no-git", "--out", graph);
  script("extract-refs.ts", tree, "--graph", graph, "--no-git", "--out", graph);

  expect(JSON.parse(readFileSync(graph, "utf8"))).toMatchObject({
    edges: [
      [
        ".github/workflows/nightly.yml",
        "src/shop/nightly.py",
        "run",
        ".github/workflows/nightly.yml:5",
      ],
    ],
  });
});

const note = (count: number, files: string) =>
  `  note: ${count} file(s) the page cites have uncommitted changes, so a line may differ at its commit: ${files}`;

test("a page at a commit names the files it cites that changed since, and no other", () => {
  const top = scratch();
  // Below the top of its repository, from where git names a file.
  const tree = join(top, "shop");
  const page = join(tree, "dist", "map.html");
  const graph = join(tree, "graph.json");
  const config = join(tree, "map.config.json");
  const build = ["--graph", graph, "--config", config, "--root", tree, "--out", page];
  const paths = ["src/link.ts", "src/step.ts", "src/idle.ts"];

  const git = (...args: readonly string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: top,
      env: ISOLATED,
    });

  const change = (path: string) => {
    writeFileSync(join(tree, path), "// Changed.\ngo();\n");
  };

  const notes = () => {
    const run = script("build.ts", ...build);

    expect(run.err).toBe("");

    return run.out.split("\n").filter((line) => line.includes("uncommitted"));
  };

  mkdirSync(join(tree, "src"), { recursive: true });

  for (const path of paths) writeFileSync(join(tree, path), "go();\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "shop");

  // The page cites a line of one file by a link, of another by a step, and none of the third.
  writeFileSync(
    graph,
    JSON.stringify({
      nodes: paths.map((path) => ({ path, size: 1 })),
      edges: [["src/link.ts", "src/idle.ts", "import", "src/link.ts:1"]],
    }),
  );
  writeFileSync(
    config,
    JSON.stringify({
      source: "https://example.test/blob/{sha}/",
      journeys: [
        {
          id: "go",
          label: "What goes?",
          steps: [
            {
              from: "src/step.ts",
              to: "src/idle.ts",
              say: "It goes.",
              proof: ["./src/step.ts", "go()"],
            },
          ],
        },
      ],
    }),
  );
  change("src/idle.ts");

  // The graph, the config and, from the second build on, the page itself are not committed.
  expect(notes()).toEqual([]);
  expect(notes()).toEqual([]);

  change("src/link.ts");

  expect(notes()).toEqual([note(1, "src/link.ts")]);

  change("src/step.ts");

  expect(notes()).toEqual([note(2, "src/link.ts, src/step.ts")]);

  // A folder no commit holds any more: git would name it alone.
  git("rm", "-rq", "--cached", "shop/src");
  git("commit", "-qm", "untrack");

  expect(notes()).toEqual([note(2, "src/link.ts, src/step.ts")]);

  rmSync(page);
  writeFileSync(join(top, ".git", "index"), "broken");

  const broken = script("build.ts", ...build);

  expect(broken.code).toBe(1);
  expect(broken.err).toStartWith("build: git status --porcelain");
  expect(existsSync(page)).toBe(false);
});

test("a tree outside git builds when no source address asks for its commit", () => {
  const tree = shipTree();
  const graph = join(tree, "graph.json");

  writeFileSync(graph, '{"nodes":[],"edges":[]}');

  const run = script("build.ts", "--graph", graph, "--root", tree, "--out", join(tree, "map.html"));

  expect(run.err).toBe("");
  expect(run.code).toBe(0);
});

test("a source address at {sha} asks for the tree", () => {
  const work = scratch();
  const graph = join(work, "graph.json");
  const config = join(work, "map.config.json");

  writeFileSync(graph, '{"nodes":[],"edges":[]}');
  writeFileSync(config, '{"source":"https://example.test/{sha}/"}');

  const run = script("build.ts", "--graph", graph, "--config", config, "--out", join(work, "x"));

  expect(run.code).toBe(1);
  expect(run.err).toContain("--root");
});
