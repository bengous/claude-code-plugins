import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The directories of the repository that hold a `package.json` and a `bun.lock`. */
const PACKAGES = [".", "atlas", "pinpoint"];

let root = "";

let upstream = "";

let checkout = "";

function run(cwd: string, ...command: string[]) {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });

  if (result.exitCode !== 0) throw new Error(`${command.join(" ")}: ${result.stderr.toString()}`);
}

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function commit(repo: string, message: string) {
  run(repo, "git", "add", "-A");
  run(repo, "git", "commit", "-qm", message);
}

/** Commits upstream a lockfile for each package, which depends on the `names`, folders of the repository. */
function lockUpstream(...names: string[]) {
  for (const directory of PACKAGES) {
    const at = join(upstream, directory);

    for (const name of names) {
      write(join(at, "deps", name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }

    const dependencies = Object.fromEntries(names.map((name) => [name, `file:./deps/${name}`]));

    write(join(at, "package.json"), JSON.stringify({ name: "fixture", dependencies }));
    run(at, "bun", "install");
  }

  commit(upstream, `lock ${names.join(" ")}`);
}

/** The packages of the checkout whose `node_modules` holds `name`. */
function installed(name: string): string[] {
  return PACKAGES.filter((directory) =>
    existsSync(join(checkout, directory, "node_modules", name, "package.json")),
  );
}

function configure(repo: string) {
  run(repo, "git", "config", "user.email", "test@example.com");
  run(repo, "git", "config", "user.name", "Test");
  run(repo, "git", "config", "commit.gpgsign", "false");
}

// A checkout of a repository with this one's lefthook.yml, its packages installed, then a lockfile change upstream.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "install-after-pull-"));
  upstream = join(root, "upstream");
  checkout = join(root, "checkout");
  mkdirSync(upstream);
  run(upstream, "git", "init", "-q", "-b", "dev");
  configure(upstream);
  copyFileSync(join(import.meta.dir, "..", "..", "lefthook.yml"), join(upstream, "lefthook.yml"));
  write(join(upstream, ".gitignore"), "node_modules\n");
  lockUpstream("before");

  run(root, "git", "clone", "-q", upstream, checkout);
  configure(checkout);

  for (const directory of PACKAGES) {
    run(join(checkout, directory), "bun", "install", "--frozen-lockfile");
  }

  run(checkout, "lefthook", "install");
  lockUpstream("before", "added");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("a fast-forward pull installs what each lockfile gained", () => {
  expect(installed("added")).toEqual([]);

  run(checkout, "git", "pull", "-q", "--ff-only");

  expect(installed("added")).toEqual(PACKAGES);
});

test("a pull that rebases a local commit installs what each lockfile gained", () => {
  write(join(checkout, "local.txt"), "local\n");
  run(checkout, "git", "add", "local.txt");
  run(checkout, "git", "commit", "-qm", "local", "--no-verify");

  run(checkout, "git", "pull", "-q", "--rebase");

  expect(installed("added")).toEqual(PACKAGES);
});

test("the commit that ends a conflicted merge installs what each lockfile gained", () => {
  write(join(upstream, "shared.txt"), "upstream\n");
  commit(upstream, "upstream");
  write(join(checkout, "shared.txt"), "local\n");
  run(checkout, "git", "add", "shared.txt");
  run(checkout, "git", "commit", "-qm", "local", "--no-verify");

  expect(() => run(checkout, "git", "pull", "-q", "--no-rebase")).toThrow();
  expect(installed("added")).toEqual([]);

  write(join(checkout, "shared.txt"), "both\n");
  run(checkout, "git", "add", "shared.txt");
  run(checkout, "git", "commit", "-qm", "merge", "--no-verify");

  expect(installed("added")).toEqual(PACKAGES);
});

test("a commit with one parent installs nothing", () => {
  rmSync(join(checkout, "node_modules"), { recursive: true });
  write(join(checkout, "local.txt"), "local\n");
  run(checkout, "git", "add", "local.txt");
  run(checkout, "git", "commit", "-qm", "local", "--no-verify");

  expect(installed("before")).toEqual(["atlas", "pinpoint"]);
});

test("a node_modules linked from another checkout is left as it is", () => {
  const shared = join(root, "shared");

  renameSync(join(checkout, "node_modules"), shared);
  symlinkSync(shared, join(checkout, "node_modules"));

  run(checkout, "git", "pull", "-q", "--ff-only");

  expect(installed("before")).toEqual(PACKAGES);
  expect(installed("added")).toEqual(["atlas", "pinpoint"]);
});
