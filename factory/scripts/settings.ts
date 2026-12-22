/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this module IS the boundary parser of a repository's `.claude/settings.json`: a file the factory did not write, read as far as its hooks and plugins and kept as it is beyond them. */

/** What merging the factory's settings into a repository's settings file gives. */
export type SettingsMerge =
  | { readonly kind: "merged"; readonly text: string }
  | { readonly kind: "identical" }
  | { readonly kind: "refused"; readonly why: string };

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function commandsOf(group: unknown): string[] {
  if (!isRecord(group) || !Array.isArray(group["hooks"])) return [];

  const hooks: unknown[] = group["hooks"];

  return hooks.flatMap((hook) =>
    isRecord(hook) && typeof hook["command"] === "string" ? [hook["command"]] : [],
  );
}

function parseObject(text: string, name: string): Json | string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return `${name} is not JSON: ${error instanceof Error ? error.message : String(error)}`;
  }

  return isRecord(parsed) ? parsed : `${name} is not a JSON object`;
}

/** The deny rules of the factory's settings. */
function denyOf(wanted: Json): string[] {
  const permissions = wanted["permissions"];
  const deny = isRecord(permissions) ? permissions["deny"] : undefined;

  return Array.isArray(deny) ? deny.filter((rule) => typeof rule === "string") : [];
}

/** The settings the fragment adds entry by entry, each under its name, keeping the value a repository gave one. */
const NAMED = ["extraKnownMarketplaces", "enabledPlugins"] as const;

/**
 * `current` with each hook group of `fragment` added under its event, unless a group there already runs the same
 * command, each marketplace and plugin of `fragment` added unless `current` names it, and each deny rule of
 * `fragment` added after those `current` holds. Everything else `current` holds stays as it is; a file whose hooks,
 * plugins or deny rules do not read is refused, never rewritten.
 */
export function mergeSettings(current: string | null, fragment: string): SettingsMerge {
  const wanted = parseObject(fragment, "the factory's settings");

  if (typeof wanted === "string" || !isRecord(wanted["hooks"])) {
    throw new Error(typeof wanted === "string" ? wanted : "the factory's settings hold no hooks");
  }

  const settings = current === null ? {} : parseObject(current, ".claude/settings.json");

  if (typeof settings === "string") return { kind: "refused", why: settings };

  const merged = { ...settings };
  let added = false;

  for (const key of NAMED) {
    const entries = wanted[key];
    const present = settings[key] ?? {};

    if (!isRecord(present)) {
      return { kind: "refused", why: `.claude/settings.json: ${key} is not an object` };
    }

    const missing = isRecord(entries)
      ? Object.entries(entries).filter(([name]) => !Object.hasOwn(present, name))
      : [];

    if (missing.length > 0) {
      merged[key] = { ...present, ...Object.fromEntries(missing) };
      added = true;
    }
  }

  const permissions = settings["permissions"] ?? {};

  if (!isRecord(permissions)) {
    return { kind: "refused", why: ".claude/settings.json: permissions is not an object" };
  }

  const denied = permissions["deny"] ?? [];

  if (!Array.isArray(denied)) {
    return { kind: "refused", why: ".claude/settings.json: permissions.deny is not a list" };
  }

  const kept: unknown[] = denied;
  const missingDeny = denyOf(wanted).filter((rule) => !kept.includes(rule));

  if (missingDeny.length > 0) {
    merged["permissions"] = { ...permissions, deny: [...kept, ...missingDeny] };
    added = true;
  }

  const existing = settings["hooks"] ?? {};

  if (!isRecord(existing)) {
    return { kind: "refused", why: ".claude/settings.json: hooks is not an object" };
  }

  const hooks = { ...existing };

  for (const [event, groups] of Object.entries(wanted["hooks"])) {
    const present = hooks[event] ?? [];

    if (!Array.isArray(present) || !Array.isArray(groups)) {
      return { kind: "refused", why: `.claude/settings.json: hooks.${event} is not a list` };
    }

    const there: unknown[] = present;
    const offered: unknown[] = groups;
    const running = new Set(there.flatMap((group) => commandsOf(group)));
    const missing = offered.filter((group) => !commandsOf(group).every((cmd) => running.has(cmd)));

    if (missing.length > 0) {
      hooks[event] = [...there, ...missing];
      merged["hooks"] = hooks;
      added = true;
    }
  }

  return added
    ? { kind: "merged", text: `${JSON.stringify(merged, null, 2)}\n` }
    : { kind: "identical" };
}

/** The scripts of `.claude/hooks/` that `current` runs on `event`, or on every event when none is given. */
export function hookScripts(current: string, event?: string): string[] {
  const settings = parseObject(current, ".claude/settings.json");
  const hooks = typeof settings === "string" ? undefined : settings["hooks"];

  if (!isRecord(hooks)) return [];

  return Object.entries(hooks)
    .filter(([name]) => event === undefined || name === event)
    .flatMap(([, groups]) => (Array.isArray(groups) ? groups.flatMap((g) => commandsOf(g)) : []))
    .flatMap((command) => /\.claude\/hooks\/[\w.-]+/u.exec(command) ?? []);
}

/** Whether a script runs the hook `command` itself: its code quotes the command's script and its argument. */
function runsHook(script: string, command: string): boolean {
  const [, name, argument] = /\/([\w.-]+)"\s+([\w-]+)$/u.exec(command) ?? [];

  return (
    name !== undefined && script.includes(`${name}"`) && script.includes(`"${String(argument)}"`)
  );
}

/** What a settings file holds of the factory's settings. */
export interface Installed {
  /** The hooks, with the deny rules: the install merges both, and the factory's guards stand on both. */
  readonly hooks: boolean;
  readonly plugins: boolean;
}

/**
 * What `current` holds of `fragment`: all of its hooks and deny rules, and each of its plugins and marketplaces as
 * it gives them. A hook also counts when a script `current` runs on the same event runs it, as a repository does that
 * joins two Stop hooks in one: `scripts` holds the text of each, by its path.
 */
export function installedIn(
  current: string,
  fragment: string,
  scripts: ReadonlyMap<string, string> = new Map(),
): Installed {
  const wanted = parseObject(fragment, "the factory's settings");

  if (typeof wanted === "string") throw new Error(wanted);

  const settings = parseObject(current, ".claude/settings.json");

  if (typeof settings === "string") return { hooks: false, plugins: false };

  const plugins = NAMED.every((key) => {
    const entries = wanted[key];
    const present = settings[key];

    return (
      !isRecord(entries) ||
      (isRecord(present) &&
        Object.entries(entries).every(([name, value]) => Bun.deepEquals(present[name], value)))
    );
  });

  const sought = isRecord(wanted["hooks"]) ? { ...wanted["hooks"] } : undefined;

  for (const [event, groups] of Object.entries(sought ?? {})) {
    const texts = hookScripts(current, event).map((path) => scripts.get(path) ?? "");

    if (sought !== undefined && Array.isArray(groups)) {
      sought[event] = groups.filter(
        (group) => !commandsOf(group).every((cmd) => texts.some((text) => runsHook(text, cmd))),
      );
    }
  }

  const hooks = mergeSettings(
    current,
    JSON.stringify({ hooks: sought, permissions: { deny: denyOf(wanted) } }),
  );

  return { hooks: hooks.kind === "identical", plugins };
}
