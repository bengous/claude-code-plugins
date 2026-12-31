import { describe, expect, test, afterAll } from "bun:test";
import { mkdtemp, rm, cp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

const testDir = import.meta.dirname;

const scriptPath = join(testDir, "validate-marketplace.ts");

const fixturesDir = join(testDir, "fixtures");

/**
 * Helper to set up a test environment with a fixture
 */
async function setupTestRepo(fixtureName: string): Promise<string> {
  const tempDir = await mkdtemp(join(tmpdir(), "validate-marketplace-test-"));

  // Copy fixture to temp directory
  await cp(join(fixturesDir, fixtureName), tempDir, { recursive: true });

  // Initialize git repo (required by the script)
  await $`git init`.cwd(tempDir).quiet();

  return tempDir;
}

/** Commits everything in the test repo, and returns the commit as the gate prints it. */
async function commitAll(cwd: string): Promise<string> {
  await $`git add .`.cwd(cwd).quiet();
  await $`git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -m change`
    .cwd(cwd)
    .quiet();

  return (await $`git rev-parse HEAD`.cwd(cwd).text()).slice(0, 8);
}

async function writeManifest(cwd: string, version: string, description: string): Promise<void> {
  await writeFile(
    join(cwd, "plugin-a/.claude-plugin/plugin.json"),
    JSON.stringify({ name: "plugin-a", version, description }, null, 2),
  );
}

/** An edit that keeps plugin-a's version, beside one that moves the catalog's. */
async function editBesideVersion(cwd: string, version: string): Promise<void> {
  await writeManifest(cwd, version, "Another description");
  const catalog = join(cwd, ".claude-plugin/marketplace.json");
  await writeFile(catalog, (await Bun.file(catalog).text()).replace("1.0.0", version));
}

/**
 * Helper to run the validation script in a directory
 */
async function runValidation(cwd: string) {
  const result = await $`bun ${scriptPath}`.cwd(cwd).nothrow().quiet();

  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("validate-marketplace CLI", () => {
  const tempDirs: string[] = [];

  afterAll(async () => {
    // Clean up all temp directories
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("exits 0 for valid marketplace", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("All checks passed");
    expect(result.stdout).toContain("Name matches");
    expect(result.stdout).toContain("Version synced");
    expect(result.stdout).toContain("Required fields present");
  });

  test("exits 1 for version mismatch", async () => {
    const tempDir = await setupTestRepo("version-mismatch");
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Version mismatch");
    expect(result.stdout).toContain("marketplace=2.0.0");
    expect(result.stdout).toContain("plugin=1.0.0");
  });

  test("exits 1 for a version its changelog's headings cannot hold, staged or committed", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);
    await writeFile(join(tempDir, "plugin-a/CHANGELOG.md"), "## 1.0.0 - 2026-09-26\n\nFirst.\n");
    const first = await commitAll(tempDir);

    expect((await runValidation(tempDir)).exitCode).toBe(0);

    const refusal = `✗ version 2.0.0-rc is not x.y.z, as plugin-a/CHANGELOG.md's headings are; the commits to cover: git log ${first}..HEAD -- plugin-a\n`;
    await writeManifest(tempDir, "2.0.0-rc", "A test plugin");
    await $`git add .`.cwd(tempDir).quiet();
    const staged = await runValidation(tempDir);

    expect(staged.exitCode).toBe(1);
    expect(staged.stdout).toContain(refusal);

    await commitAll(tempDir);
    const committed = await runValidation(tempDir);

    expect(committed.exitCode).toBe(1);
    expect(committed.stdout).toContain(refusal);

    await editBesideVersion(tempDir, "2.0.0-rc");

    expect((await runValidation(tempDir)).stdout).toContain(refusal);
  });

  test("exits 1 for a version with no section, after one that was not x.y.z", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);
    await writeFile(join(tempDir, "plugin-a/CHANGELOG.md"), "## 0.9.0 - 2026-09-26\n\nFirst.\n");
    await commitAll(tempDir);

    // The plugin's first version: no commit set one before it.
    expect((await runValidation(tempDir)).stdout).toContain(
      '✗ plugin-a/CHANGELOG.md has no "## 1.0.0 - <YYYY-MM-DD>" section: write it in the commit that sets the version\n',
    );

    await writeManifest(tempDir, "2.0.0-rc", "A test plugin");
    const candidate = await commitAll(tempDir);
    await writeManifest(tempDir, "2.0.0", "A test plugin");
    await commitAll(tempDir);
    await editBesideVersion(tempDir, "2.0.0");
    await commitAll(tempDir);
    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `✗ plugin-a/CHANGELOG.md has no "## 2.0.0 - <YYYY-MM-DD>" section: write it in the commit that sets the version; the commits to cover: git log ${candidate}..HEAD -- plugin-a\n`,
    );
  });

  test("exits 1 for missing required fields", async () => {
    const tempDir = await setupTestRepo("missing-fields");
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Missing fields");
    expect(result.stdout).toContain("marketplace:description");
    expect(result.stdout).toContain("plugin:version");
    expect(result.stdout).toContain("plugin:description");
  });

  test("exits 1 for README version mismatch", async () => {
    const tempDir = await setupTestRepo("readme-mismatch");
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("README version mismatch");
    expect(result.stdout).toContain("plugin-a");
    expect(result.stdout).toContain("1.0.0");
    expect(result.stdout).toContain("2.0.0");
  });

  test("exits 1 when a description drifts from plugin.json", async () => {
    const tempDir = await setupTestRepo("description-drift");
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Description mismatch");
    expect(result.stdout).toContain("An older blurb");
    expect(result.stdout).toContain("The blurb plugin.json carries");
    expect(result.stdout).toContain("README description mismatch");
  });

  test("exits 1 for a plugin directory with no catalog entry", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);
    await cp(join(tempDir, "plugin-a"), join(tempDir, "plugin-b"), { recursive: true });
    await $`git add .`.cwd(tempDir).quiet();

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("No entry in marketplace.json for the plugin plugin-b/");
    expect(result.stdout).not.toContain("the plugin plugin-a/");
  });

  test("exits 1 for a plugin with no README row, prose that names it aside", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);
    await writeFile(join(tempDir, "README.md"), "# Test\n\nStart with [plugin-a](plugin-a/).\n");

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("No row in README.md's table for plugin-a");
  });

  test("exits 1 for a compiled binary a plugin ships, an image or a font aside", async () => {
    const tempDir = await setupTestRepo("valid");
    tempDirs.push(tempDir);
    const bytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1, 2]);
    await writeFile(join(tempDir, "plugin-a/icon.png"), bytes);
    await writeFile(join(tempDir, "plugin-a/Inter.ttf"), bytes);
    await $`git add .`.cwd(tempDir).quiet();

    expect((await runValidation(tempDir)).exitCode).toBe(0);

    await writeFile(join(tempDir, "plugin-a/tool"), bytes);
    await $`git add .`.cwd(tempDir).quiet();
    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Binary file, ship its source: plugin-a/tool");
    expect(result.stdout).not.toContain("icon.png");
    expect(result.stdout).not.toContain("Inter.ttf");
  });

  test("exits 2 when not in a git repo", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "validate-marketplace-test-"));
    tempDirs.push(tempDir);

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Not in a git repository");
  });

  test("exits 2 when marketplace.json is missing", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "validate-marketplace-test-"));
    tempDirs.push(tempDir);

    // Initialize git but don't create marketplace.json
    await $`git init`.cwd(tempDir).quiet();

    const result = await runValidation(tempDir);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("not found");
  });
});
