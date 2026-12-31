/**
 * The rules of `.claude/rules/skill-commands.md` a reader of the text can
 * decide: what an `allowed-tools` rule grants, whether a description says when
 * to use the skill, and which example commands prompt whatever the rules say.
 * No side effects.
 */

export interface CommandTrap {
  line: number;
  message: string;
}

/** `Tool(specifier)`; a bare tool name carries no specifier to get wrong. */
const RULE_RE = /\b(\w+)\(([^)]*)\)/gu;

const NEEDS_NO_APPROVAL: ReadonlySet<string> = new Set([
  "Grep",
  "Glob",
  "Agent",
  "AskUserQuestion",
]);

function ruleFlaw(tool: string, specifier: string): string | null {
  if (NEEDS_NO_APPROVAL.has(tool)) return `${tool} needs no approval: drop the rule`;

  if (tool === "Write") {
    return specifier === "*" ? null : "no write is matched against it: use Edit(path)";
  }

  if (tool === "Read" || tool === "Edit") {
    if (specifier.includes(":*")) return "a file rule takes a gitignore path, not `:*`";

    return specifier.includes("${CLAUDE_PLUGIN_ROOT}")
      ? "${CLAUDE_PLUGIN_ROOT} expands in Bash rules only"
      : null;
  }

  if (tool !== "Bash") return null;

  if (specifier === "*:*") return "it reads as a command named `*`: name the command";

  if (/:\*./su.test(specifier)) return "`:*` counts only at the end: one rule per command";

  return specifier.startsWith('"') ? "name the executable unquoted" : null;
}

/** Each `allowed-tools` rule whose form grants nothing, or less than it says. */
export function allowedToolsFlaws(allowedTools: string): string[] {
  return [...allowedTools.matchAll(RULE_RE)].flatMap(([rule, tool = "", specifier = ""]) => {
    const flaw = ruleFlaw(tool, specifier);

    return flaw === null ? [] : [`\`${rule}\`: ${flaw}`];
  });
}

/** Whether the description says when to use the skill: "Use when", "Use this skill when". */
export function saysWhenToUse(description: string): boolean {
  return /\buse\b.*\bwhen\b/isu.test(description);
}

const FENCE_RE = /^\s*(`{3,}|~{3,})\s*(\S*)/u;

const SHELL_FENCE_RE = /^(?:bash|sh|shell|zsh|console)$/u;

/** An inline code span; one behind a `!` is run by Claude Code as the skill loads, never copied. */
const INLINE_CODE_RE = /(?<![!`])`([^`]+)`(?!`)/gu;

const ASSIGNMENT_RE =
  /(?:^|&&|\|\|?|;)\s*(?:\$ )?[A-Za-z_]\w*=(?:"[^"]*"|[^\s"])*\s+(?![#&|;<>])\S/u;

/** `$((` is arithmetic; `$(...)`, the three dots written out, is prose naming the form. */
const SUBSTITUTION_RE = /\$\((?!\(|\.\.\.)/u;

function trapsOf(command: string): string[] {
  const read = command.replaceAll(/'[^']*'/gu, "''");
  const traps: string[] = [];

  if (ASSIGNMENT_RE.test(read)) {
    traps.push("an environment assignment before the command: no allow rule matches past it");
  }

  if (SUBSTITUTION_RE.test(read) || read.includes("`")) {
    traps.push("a command substitution: it prompts whatever the rule says");
  }

  return traps;
}

/** The commands a Markdown text shows: the lines of its shell fences, comments aside, and its inline code. */
function shownCommands(content: string): { line: number; command: string }[] {
  const shown: { line: number; command: string }[] = [];
  let fence: { mark: string; shell: boolean } | null = null;

  for (const [index, text] of content.split("\n").entries()) {
    const line = index + 1;
    const [, mark = "", language = ""] = FENCE_RE.exec(text) ?? [];

    if (fence === null && mark !== "") {
      fence = { mark, shell: SHELL_FENCE_RE.test(language) };
    } else if (fence === null) {
      for (const [, command = ""] of text.matchAll(INLINE_CODE_RE)) shown.push({ line, command });
    } else if (mark.startsWith(fence.mark) && language === "") {
      fence = null;
    } else if (fence.shell && !/^\s*#/u.test(text)) {
      shown.push({ line, command: text });
    }
  }

  return shown;
}

const LEADING_PIPE_RE = /^[ \t]*\|(?!\|)/u;

/**
 * The lines ending in `\` before one a pipe opens: Claude Code reads that backslash as part of the
 * command before it. In any fence, or none: a phase file shows its commands as pseudocode.
 */
export function findLeadingPipes(content: string): CommandTrap[] {
  const lines = content.split("\n");

  return lines.flatMap((text, index) =>
    text.endsWith("\\") && LEADING_PIPE_RE.test(lines[index + 1] ?? "")
      ? [
          {
            line: index + 1,
            message: "a pipe after a line break: no allow rule matches. End the line with the pipe",
          },
        ]
      : [],
  );
}

/** The example commands of a skill's text that prompt as written, whatever `allowed-tools` holds. */
export function findCommandTraps(content: string): CommandTrap[] {
  return shownCommands(content)
    .flatMap(({ line, command }) => trapsOf(command).map((message) => ({ line, message })))
    .concat(findLeadingPipes(content));
}
