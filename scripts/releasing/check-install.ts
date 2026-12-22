#!/usr/bin/env bun

/**
 * Whether Claude Code installs and loads every plugin of the checkout it runs in, in a config directory made for the
 * run. `daily-release.yml` runs it before anything is published:
 *
 *   bun ./scripts/releasing/check-install.ts
 *
 * Both commands are needed: `claude plugin install` exits 0 on a plugin whose hooks do not load, which `claude plugin
 * list` alone tells.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { messageOf } from "../../tools/platform/pure.ts";
import { type Run, run } from "../lib/run.ts";

/** The first line of what a refused command said, the one that names the cause. */
function whyOf({ err, out }: Run): string {
  return (err || out).split("\n")[0] ?? "";
}

export interface Checked {
  readonly plugins: number;
  /** One line per plugin that does not install, and per error of one that does not load. */
  readonly wrong: readonly string[];
}

/** Installs each plugin of the marketplace at the directory `marketplace`, then reads what Claude Code says of each. */
export async function checkInstall(marketplace: string): Promise<Checked> {
  // SAFETY: the catalog of a marketplace, which `validate-marketplace` holds to this shape.
  const { plugins } = (await Bun.file(
    join(marketplace, ".claude-plugin", "marketplace.json"),
  ).json()) as { plugins: readonly { name: string }[] };

  const scratch = mkdtempSync(join(tmpdir(), "check-install-"));

  const claude = (...args: string[]) =>
    run(["claude", "plugin", ...args], scratch, undefined, {
      CLAUDE_CONFIG_DIR: join(scratch, "config"),
      DISABLE_AUTOUPDATER: "1",
    });

  try {
    const refused = plugins.flatMap(({ name }) => {
      const install = claude("install", name, "--marketplace", marketplace);

      return install.ok ? [] : [`${name} does not install: ${whyOf(install)}`];
    });

    const listed = claude("list", "--json");

    if (!listed.ok) throw new Error(`claude plugin list failed: ${whyOf(listed)}`);

    // SAFETY: `claude plugin list --json` prints an array of the installed plugins, with `errors` on one that does not load.
    const rows = JSON.parse(listed.out) as readonly { id: string; errors?: readonly string[] }[];

    const broken = rows.flatMap(({ id, errors = [] }) =>
      errors.map((why) => `${id} does not load: ${why}`),
    );

    return { plugins: plugins.length, wrong: [...refused, ...broken] };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const { plugins, wrong } = await checkInstall(process.cwd());

    for (const line of wrong) console.log(`::error::${line}`);

    if (wrong.length > 0) {
      console.log(
        "::error::Nothing was published. Fix it on dev through a pull request, then start the release again.",
      );
      process.exitCode = 1;
    } else console.log(`check-install: ${plugins} plugins install and load`);
  } catch (error) {
    console.log(`::error::check-install: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
