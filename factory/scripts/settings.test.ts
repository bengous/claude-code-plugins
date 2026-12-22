import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { hookScripts, installedIn, mergeSettings } from "./settings.ts";
import { SETTINGS_FRAGMENT, TEMPLATES_DIR } from "./templates.ts";

const FRAGMENT = readFileSync(join(TEMPLATES_DIR, SETTINGS_FRAGMENT), "utf8");

const START = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/require-verify.sh" start';

const CLOUD_TOOLS = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/cloud-tools.sh"';

const RECORD = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/require-verify.sh" record';

const STOP = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/require-verify.sh" stop';

const PLUGIN = "github-flow@bengous-plugins";

const MARKETPLACE = {
  source: { source: "github", repo: "bengous/claude-code-plugins", ref: "main" },
};

interface Settings {
  readonly enabledPlugins?: Readonly<Record<string, boolean>>;
  readonly extraKnownMarketplaces?: Readonly<Record<string, typeof MARKETPLACE>>;
  readonly permissions?: { readonly allow?: readonly string[]; readonly deny?: readonly string[] };
  readonly hooks: Readonly<
    Record<
      string,
      readonly {
        readonly matcher?: string;
        readonly hooks: readonly {
          readonly type: string;
          readonly command: string;
          readonly timeout?: number;
        }[];
      }[]
    >
  >;
}

function merged(current: string | null): Settings {
  const result = mergeSettings(current, FRAGMENT);

  if (result.kind !== "merged") throw new Error(`not merged: ${JSON.stringify(result)}`);

  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- the assertions below fail on any other shape.
  return JSON.parse(result.text) as Settings;
}

describe("mergeSettings", () => {
  test("a repository without settings gets the factory's hooks", () => {
    const settings = merged(null);

    expect(settings.hooks["SessionStart"]).toEqual([
      { hooks: [{ type: "command", command: START }] },
      { hooks: [{ type: "command", command: CLOUD_TOOLS, timeout: 240 }] },
    ]);
    expect(settings.hooks["PostToolUse"]).toEqual([
      { matcher: "Skill", hooks: [{ type: "command", command: RECORD }] },
    ]);
    expect(settings.hooks["Stop"]?.[0]?.hooks[0]?.command).toBe(STOP);
  });

  test("keeps what the file holds, its own hooks on the same events included", () => {
    const current = JSON.stringify({
      permissions: { allow: ["Bash(bun test:*)"] },
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "bun run typecheck" }] }],
        SessionStart: [{ hooks: [{ type: "command", command: "bun install" }] }],
      },
    });

    const settings = merged(current);

    expect(settings.permissions?.allow).toEqual(["Bash(bun test:*)"]);
    expect(settings.hooks["SessionStart"]?.[0]?.hooks[0]?.command).toBe("bun install");
    expect(settings.hooks["Stop"]?.map((group) => group.hooks[0]?.command)).toEqual([
      "bun run typecheck",
      STOP,
    ]);
    expect(settings.hooks["PostToolUse"]?.[0]?.matcher).toBe("Skill");
  });

  test("settings from before the start record get it, and keep their record and stop entries", () => {
    const older = JSON.stringify({
      hooks: {
        PostToolUse: [{ matcher: "Skill", hooks: [{ type: "command", command: RECORD }] }],
        Stop: [{ hooks: [{ type: "command", command: STOP }] }],
      },
    });

    const settings = merged(older);

    expect(settings.hooks["SessionStart"]?.[0]?.hooks[0]?.command).toBe(START);
    expect(settings.hooks["PostToolUse"]).toHaveLength(1);
    expect(settings.hooks["Stop"]).toHaveLength(1);
  });

  test("a repository without settings gets the github-flow plugin, from the marketplace's main branch", () => {
    const settings = merged(null);

    expect(settings.enabledPlugins).toEqual({ [PLUGIN]: true });
    expect(settings.extraKnownMarketplaces).toEqual({ "bengous-plugins": MARKETPLACE });
  });

  test("keeps the plugins and marketplaces the file names, a plugin it turned off included", () => {
    const current = JSON.stringify({
      enabledPlugins: { [PLUGIN]: false, "other@shop": true },
      extraKnownMarketplaces: { shop: { source: { source: "github", repo: "o/shop" } } },
    });

    const settings = merged(current);

    expect(settings.enabledPlugins).toEqual({ [PLUGIN]: false, "other@shop": true });
    expect(Object.keys(settings.extraKnownMarketplaces ?? {})).toEqual(["shop", "bengous-plugins"]);
  });

  test("a file that has the hooks but not the plugin gets the plugin", () => {
    const first = mergeSettings(null, FRAGMENT);

    if (first.kind !== "merged") throw new Error("not merged");

    // SAFETY: the merge of no file writes the fragment's own keys, which the test below reads.
    const { enabledPlugins: _, ...withoutPlugin } = JSON.parse(first.text) as Settings;

    expect(merged(JSON.stringify(withoutPlugin)).enabledPlugins).toEqual({ [PLUGIN]: true });
  });

  test("a second merge changes nothing", () => {
    const first = mergeSettings(null, FRAGMENT);

    if (first.kind !== "merged") throw new Error("not merged");

    expect(mergeSettings(first.text, FRAGMENT)).toEqual({ kind: "identical" });
  });

  test("adds only the hook that is missing", () => {
    const current = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: STOP }] }] },
    });

    const settings = merged(current);

    expect(settings.hooks["Stop"]).toHaveLength(1);
    expect(settings.hooks["PostToolUse"]).toHaveLength(1);
  });

  test("a repository without settings gets the deny rules of the owner's labels", () => {
    expect(merged(null).permissions?.deny).toEqual(
      expect.arrayContaining([
        "Bash(gh * --add-label human-approved*)",
        "Bash(gh * --add-label ready)",
        "Bash(gh api *labels[]=human-approved*)",
      ]),
    );
  });

  test("keeps the permissions the file holds and adds the deny rules after its own", () => {
    const current = JSON.stringify({
      permissions: { allow: ["Bash(ls *)"], deny: ["Bash(sudo *)"] },
      hooks: {},
    });

    const { permissions } = merged(current);

    expect(permissions?.allow).toEqual(["Bash(ls *)"]);
    expect(permissions?.deny?.[0]).toBe("Bash(sudo *)");
    expect(permissions?.deny).toContain("Bash(gh * --add-label ready)");
  });

  test.each([
    ["{ not json", ".claude/settings.json is not JSON"],
    ["[]", ".claude/settings.json is not a JSON object"],
    ['{"hooks": []}', ".claude/settings.json: hooks is not an object"],
    ['{"hooks": {"Stop": {}}}', ".claude/settings.json: hooks.Stop is not a list"],
    ['{"enabledPlugins": []}', ".claude/settings.json: enabledPlugins is not an object"],
    ['{"permissions": []}', ".claude/settings.json: permissions is not an object"],
    ['{"permissions": {"deny": {}}}', ".claude/settings.json: permissions.deny is not a list"],
  ])("refuses a file it cannot read, and rewrites nothing: %p", (current, why) => {
    const result = mergeSettings(current, FRAGMENT);

    expect(result.kind).toBe("refused");
    expect(JSON.stringify(result)).toContain(why);
  });
});

/** The settings file the install writes into a repository that had none. */
function full(): string {
  const result = mergeSettings(null, FRAGMENT);

  if (result.kind !== "merged") throw new Error("not merged");

  return result.text;
}

describe("installedIn", () => {
  test("a file the install wrote holds the hooks and the plugin", () => {
    expect(installedIn(full(), FRAGMENT)).toEqual({ hooks: true, plugins: true });
  });

  test("a file that turned the plugin off, or names another source for its marketplace, has no plugin", () => {
    const off = full().replace(`"${PLUGIN}": true`, `"${PLUGIN}": false`);

    const elsewhere = full().replace(
      '"repo": "bengous/claude-code-plugins"',
      '"repo": "fork/plugins"',
    );

    expect(installedIn(off, FRAGMENT)).toEqual({ hooks: true, plugins: false });
    expect(installedIn(elsewhere, FRAGMENT)).toEqual({ hooks: true, plugins: false });
  });

  test("a file without the deny rules does not hold the hooks", () => {
    // SAFETY: the merge of no file writes the fragment's own keys, which the test reads.
    const { permissions: _, ...withoutDeny } = JSON.parse(full()) as Settings;

    expect(installedIn(JSON.stringify(withoutDeny), FRAGMENT).hooks).toBe(false);
  });

  test("a file with the plugin and no hook has no hooks", () => {
    // SAFETY: the merge of no file writes every key of the fragment, the hooks included.
    const { hooks: _, ...plugins } = JSON.parse(full()) as Settings;

    expect(installedIn(JSON.stringify(plugins), FRAGMENT)).toEqual({ hooks: false, plugins: true });
  });

  describe("a script on the same event that runs a hook", () => {
    const PUBLISH = ".claude/hooks/publish.ts";

    /** The full settings with their verify hook on Stop replaced by `PUBLISH`, on `event`. */
    const joined = (event: string): string => {
      // SAFETY: the merge of no file writes the fragment's own keys, which the test reads.
      const { hooks, ...rest } = JSON.parse(full()) as Settings;
      const { Stop: _, ...others } = hooks;
      const publish = { type: "command", command: `bun "$CLAUDE_PROJECT_DIR/${PUBLISH}"` };

      return JSON.stringify({ ...rest, hooks: { ...others, [event]: [{ hooks: [publish] }] } });
    };

    const running = (mode: string): ReadonlyMap<string, string> =>
      new Map([[PUBLISH, `await run(["bash", join(root, "require-verify.sh"), "${mode}"]);`]]);

    test("counts as that hook", () => {
      expect(installedIn(joined("Stop"), FRAGMENT, running("stop")).hooks).toBe(true);
    });

    test("does not count when it runs it in another mode, on another event, or only names it", () => {
      const named = new Map([[PUBLISH, "// `require-verify.sh stop` runs beside this hook\n"]]);

      expect(installedIn(joined("Stop"), FRAGMENT, running("record")).hooks).toBe(false);
      expect(installedIn(joined("PreToolUse"), FRAGMENT, running("stop")).hooks).toBe(false);
      expect(installedIn(joined("Stop"), FRAGMENT, named).hooks).toBe(false);
      expect(installedIn(joined("Stop"), FRAGMENT).hooks).toBe(false);
    });
  });

  test("this repository's settings hold every hook, one through the script that runs it", () => {
    const root = join(TEMPLATES_DIR, "../..");
    const here = readFileSync(join(root, ".claude/settings.json"), "utf8");

    const scripts = new Map(
      hookScripts(here).map((path) => [path, readFileSync(join(root, path), "utf8")]),
    );

    expect(installedIn(here, FRAGMENT, scripts)).toEqual({ hooks: true, plugins: true });
  });

  test("a file that does not read holds nothing", () => {
    expect(installedIn("{ not json", FRAGMENT)).toEqual({ hooks: false, plugins: false });
  });
});

describe("the deny rules", () => {
  test("this repository's settings hold every deny rule the install gives", () => {
    // SAFETY: the expectation below fails on any other shape.
    const here = JSON.parse(
      readFileSync(join(TEMPLATES_DIR, "../../.claude/settings.json"), "utf8"),
    ) as Settings;

    const factory = merged(null);

    expect(here.permissions?.deny).toEqual(
      expect.arrayContaining([...(factory.permissions?.deny ?? [])]),
    );
  });
});
