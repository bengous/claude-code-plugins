/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- this module is the boundary parser those rules ask for: the JSONC a user writes and the JSON the registry answers arrive here, and the rest of the plugin reads them only through these readers. */

import { messageOf } from "./platform/pure.ts";

/** The text of a JSONC document without its `//` and `/* *\/` comments; strings are kept whole. */
export function stripComments(input: string): string {
  let result = "";
  let inString = false;
  let index = 0;

  while (index < input.length) {
    const char = input.charAt(index);

    if (inString) {
      if (char === "\\" && index + 1 < input.length) {
        result += char + input.charAt(index + 1);
        index += 2;
        continue;
      }

      if (char === '"') inString = false;
      result += char;
      index += 1;
      continue;
    }

    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }

    if (char === "/" && input.charAt(index + 1) === "/") {
      while (index < input.length && input.charAt(index) !== "\n") index += 1;
      continue;
    }

    if (char === "/" && input.charAt(index + 1) === "*") {
      index += 2;

      while (
        index + 1 < input.length &&
        !(input.charAt(index) === "*" && input.charAt(index + 1) === "/")
      ) {
        index += 1;
      }

      // An unclosed comment runs to the end of the text.
      index += 2;
      continue;
    }

    result += char;
    index += 1;
  }

  return result;
}

export type Parsed =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

/** JSONC text parsed, or the line that says why it does not parse. */
export function parseJsonc(text: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(stripComments(text)) };
  } catch (cause) {
    return { ok: false, error: `JSONC parse error: ${messageOf(cause)}` };
  }
}

/** A value as Claude Code's settings.json holds it: two-space indented, one newline at the end. */
export function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Mirrors properties.hooks of json.schemastore.org/claude-code-settings.json. */
const HOOK_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "PermissionRequest",
  "PermissionDenied",
  "Notification",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "MessageDisplay",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "TaskCreated",
  "TaskCompleted",
  "TeammateIdle",
  "PreCompact",
  "PostCompact",
  "Elicitation",
  "ElicitationResult",
  "SessionStart",
  "SessionEnd",
  "Setup",
  "InstructionsLoaded",
  "CwdChanged",
  "FileChanged",
  "ConfigChange",
  "DirectoryAdded",
  "WorktreeCreate",
  "WorktreeRemove",
]);

/** What `validate` refuses in parsed settings: a permission list that is no array, an unknown hook event. */
export function structureErrors(settings: unknown): string[] {
  if (!isRecord(settings)) return [];
  const errors: string[] = [];
  const { permissions, hooks } = settings;

  if (isRecord(permissions)) {
    for (const list of ["allow", "deny"]) {
      const value = permissions[list];

      if (value !== undefined && !Array.isArray(value)) {
        errors.push(`permissions.${list} must be an array`);
      }
    }
  }

  // As `Object.keys` read any truthy value: a string's keys are its characters' indices.
  if (isRecord(hooks) || Array.isArray(hooks) || (typeof hooks === "string" && hooks !== "")) {
    for (const event of Object.keys(hooks)) {
      if (!HOOK_EVENTS.has(event)) errors.push(`Unknown hook event: ${event}`);
    }
  }

  return errors;
}

/** The text a `setup` writes under the header of a new `__settings.jsonc`: `existing` with `$schema` first. */
export function withSchemaFirst(existing: string, schema: string): string {
  try {
    const parsed: unknown = JSON.parse(existing);

    if (!isRecord(parsed)) return "{}\n";
    const { $schema: _replaced, ...rest } = parsed;

    return toJson({ $schema: schema, ...rest });
  } catch {
    return "{}\n";
  }
}

/** The `version` of the registry's answer for a dist-tag, or `null`. */
export function versionOf(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);

    if (!isRecord(parsed)) return null;
    const { version } = parsed;

    return typeof version === "string" && version !== "" ? version : null;
  } catch {
    return null;
  }
}
