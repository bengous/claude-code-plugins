#!/usr/bin/env bun

/**
 * Whether a user gets what a release published: each plugin of the catalog installed by Claude Code itself, in a config
 * directory made for the run, and its version against the one HEAD's `plugin.json` holds. `daily-release.yml` runs it on
 * a checkout of `main` once a release is published; by hand, from such a checkout:
 *
 *   bun ./scripts/releasing/check-install.ts bengous/claude-code-plugins#main
 *
 * It reads and undoes nothing on GitHub: a published version is corrected by a higher one alone.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { messageOf } from "../../tools/platform/pure.ts";
import { type PluginDir, pluginDirAt } from "../lib/plugin-sources.ts";
import { type Run, run } from "../lib/run.ts";
import { catalogAt, commitAt, versionAt } from "./check-plugin-bumps.ts";

export interface Installed {
  /** The plugins at the version HEAD holds, `<plugin>@<version>`. */
  readonly right: readonly string[];
  /** One line per plugin a user does not get at that version. */
  readonly wrong: readonly string[];
}

/** The first line of what a refused command said, the one that names the cause. */
function whyOf({ err, out }: Run): string {
  return (err || out).split("\n")[0] ?? "";
}

/** Installs each plugin of HEAD's catalog from `marketplace`, a source as `claude plugin marketplace add` takes it. */
export function checkInstall(repo: PluginDir, marketplace: string): Installed {
  const head = commitAt(repo, "HEAD");
  const scratch = mkdtempSync(join(tmpdir(), "check-install-"));

  const claude = (...args: string[]) =>
    run(["claude", "plugin", ...args], scratch, undefined, {
      CLAUDE_CONFIG_DIR: join(scratch, "config"),
      DISABLE_AUTOUPDATER: "1",
    });

  try {
    const added = claude("marketplace", "add", marketplace);

    if (!added.ok) throw new Error(`no user can add ${marketplace}: ${whyOf(added)}`);

    const plugins = catalogAt(repo, head).map(({ name, source }) => ({
      name,
      version: versionAt(repo, head, source),
      install: claude("install", name, "--marketplace", marketplace),
    }));

    const listed = claude("list", "--json");

    if (!listed.ok) throw new Error(`claude plugin list failed: ${whyOf(listed)}`);

    // SAFETY: `claude plugin list --json` prints an array of the installed plugins, `id` being `<plugin>@<marketplace>`.
    const rows = JSON.parse(listed.out) as readonly { id: string; version: string }[];

    const right: string[] = [];
    const wrong: string[] = [];

    for (const { name, version, install } of plugins) {
      const got = rows.find(({ id }) => id.startsWith(`${name}@`))?.version;

      if (!install.ok) wrong.push(`${name} does not install: ${whyOf(install)}`);
      else if (got === version) right.push(`${name}@${version}`);
      else wrong.push(`${name} installs at ${got ?? "no version"}, and ${version} was published`);
    }

    return { right, wrong };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const WHAT_TO_DO =
  "The release stays published, and nothing was undone. Re-run this job alone first, which clears a network failure. Red again: fix the plugin on dev through a pull request, then release it again, since an installed plugin updates to a higher version alone.";

if (import.meta.main) {
  try {
    const [marketplace, ...extra] = process.argv.slice(2);

    if (marketplace === undefined || extra.length > 0) {
      throw new Error("usage: bun ./scripts/releasing/check-install.ts <marketplace>");
    }

    const repo = pluginDirAt(process.cwd());

    if (repo === null) throw new Error(`not a directory: ${process.cwd()}`);

    const { right, wrong } = checkInstall(repo, marketplace);

    for (const plugin of right) console.log(`installs ${plugin}`);

    for (const line of wrong) console.log(`::error::${line}`);

    if (wrong.length > 0) {
      console.log(`::error::${WHAT_TO_DO}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.log(`::error::check-install: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
