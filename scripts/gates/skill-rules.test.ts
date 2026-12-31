import { expect, test } from "bun:test";

import { allowedToolsFlaws, findCommandTraps, saysWhenToUse } from "./skill-rules.ts";

test.each([
  ["Write(//tmp/*)", "Edit(path)"],
  ["Write(*:*)", "Edit(path)"],
  ["Read(*:*)", "gitignore path"],
  ["Edit(src:*)", "gitignore path"],
  ["Read(${CLAUDE_PLUGIN_ROOT}/x)", "Bash rules only"],
  ["Grep(*:*)", "needs no approval"],
  ["Glob(docs/**)", "needs no approval"],
  ["Agent(*:*)", "needs no approval"],
  ["AskUserQuestion(*:*)", "needs no approval"],
  ["Bash(*:*)", "name the command"],
  ["Bash(ls:*, cat:*)", "only at the end"],
  ["Bash(git:* push)", "only at the end"],
  ['Bash("${CLAUDE_PLUGIN_ROOT}/scripts/x.ts":*)', "unquoted"],
])("allowed-tools refuses %s", (rule, reason) => {
  const flaws = allowedToolsFlaws(`Read, ${rule}, Bash(git log:*)`);

  expect(flaws).toHaveLength(1);
  expect(flaws[0]).toStartWith(`\`${rule}\`: `);
  expect(flaws[0]).toContain(reason);
});

test("allowed-tools takes bare names and the rules that grant", () => {
  const rules = [
    "Read, Write, Grep, Glob, Agent, AskUserQuestion",
    "Write(*)",
    "Read(./**)",
    "Edit(~/.cache/x/**)",
    "Bash(git log:*)",
    "Bash(gh api repos/*/pulls/*/comments*)",
    "Bash(${CLAUDE_PLUGIN_ROOT}/scripts/x.ts *)",
    'Bash(ln -sf "${CLAUDE_PLUGIN_ROOT}/x" *)',
    "WebFetch(domain:*.example.com)",
  ];

  expect(allowedToolsFlaws(rules.join(", "))).toEqual([]);
  expect(allowedToolsFlaws("")).toEqual([]);
});

test("a description says when to use its skill", () => {
  expect(saysWhenToUse("Commits. Use when the user asks to commit.")).toBe(true);
  expect(saysWhenToUse("Builds CLIs. Use this skill when the user\nasks for one.")).toBe(true);
  expect(saysWhenToUse("Commits the current work.")).toBe(false);
  expect(saysWhenToUse("Use to cross-check a design.")).toBe(false);
  expect(saysWhenToUse("When asked, reuse the last plan.")).toBe(false);
});

const ASSIGNMENT = "an environment assignment";

const SUBSTITUTION = "a command substitution";

/** The first words of each trap `command` holds, shown in a fence of `language` on line 2. */
function trapsIn(command: string, language = "bash"): string[] {
  return findCommandTraps(`\`\`\`${language}\n${command}\n\`\`\``).map(({ line, message }) => {
    expect(line).toBe(2);

    return message.split(/ before| ?:/u, 1)[0] ?? "";
  });
}

test.each([
  ["FOO=1 git push", [ASSIGNMENT]],
  ['FOO="a b" git push', [ASSIGNMENT]],
  ["FOO='a b' git push", [ASSIGNMENT]],
  ["$ FOO=1 git push", [ASSIGNMENT]],
  ["cd x && FOO=1 git push", [ASSIGNMENT]],
  ["git branch backup-$(date +%s)", [SUBSTITUTION]],
  ['test -d "$(git rev-parse --show-toplevel)/x"', [SUBSTITUTION]],
  ["git branch backup-`date +%s`", [SUBSTITUTION]],
  ["FOO=$(date) git push", [ASSIGNMENT, SUBSTITUTION]],
])("the example command `%s` prompts as written", (command, traps) => {
  expect(trapsIn(command)).toEqual(traps);
});

test.each([
  "git -c user.name=x commit -F msg",
  "gh api repos/o/r -f state=closed",
  "FOO=1",
  "FOO=1 # a comment",
  "FOO=1 && git push",
  "echo $((1 + 2))",
  "awk '{ print $(NF) }' file",
  "# rename `x`, or run $(date)",
])("the example command `%s` is taken", (command) => {
  expect(trapsIn(command)).toEqual([]);
});

test.each(["", "bash"])(
  "a pipe that opens a continued line prompts, in a `%s` fence",
  (language) => {
    const text = [`\`\`\`${language}`, "printf x \\", '  | "a.ts" --save', "```"].join("\n");

    expect(findCommandTraps(text)).toEqual([
      { line: 2, message: expect.stringContaining("End the line with the pipe") },
    ]);
  },
);

test("a continued line that opens on anything else is taken", () => {
  for (const command of ["x |\n  y", "x \\\n  --flag y", "x \\\n  && y", "x \\\n  || y"]) {
    expect(findCommandTraps(`\`\`\`bash\n${command}\n\`\`\``)).toEqual([]);
  }
});

test("only shell fences hold commands", () => {
  expect(trapsIn("FOO=1 git push", "sh")).toEqual([ASSIGNMENT]);
  expect(trapsIn("FOO=1 git push", "make")).toEqual([]);
  expect(trapsIn("FOO=1 git push", "")).toEqual([]);
});

test("inline code holds commands too, one Claude Code runs at load aside", () => {
  const text = [
    "Run `git diff $(git merge-base HEAD main)`.",
    '- pending: !`test -f "$(git rev-parse --git-dir)/x"`',
    "Never write `$(...)`, nor a sum as `$((1 + 2))`.",
    "```text",
    "a `$(date)` in a block of prose",
    "```",
    "Then `FOO=1 git push`.",
  ].join("\n");

  expect(findCommandTraps(text).map((trap) => trap.line)).toEqual([1, 7]);
});

test("a fence closes on its own mark alone", () => {
  const text = "````md\n```bash\nFOO=1 git push\n```\n````\n~~~sh\nFOO=1 git push\n~~~\n";

  expect(findCommandTraps(text).map((trap) => trap.line)).toEqual([7]);
});
