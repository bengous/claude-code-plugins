import type { EngineInterface, PluginOptions, Register } from "claude-code";
import { atom, read, update } from "claude-code";

import { baseNameOf, messageOf } from "../lib/platform/pure.ts";
import type { Finding, Todo, TodoScan } from "../types/index.d.ts";
import { COMMAND as FINDING_COMMAND, isPlainFindingCommand } from "./findings.ts";
import {
  addedTodos,
  DEFAULT_MARKERS,
  displayText,
  formatAge,
  isMine,
  isScannedPath,
  issueNumber,
  listedTodos,
  LIST_FILE,
  parseMarkers,
  pickedTodos,
  promptText,
  reviewText,
  shortenStart,
  sourceLabel,
  todoId,
} from "./parse.ts";
import {
  type Host,
  isExcludedPath,
  locate,
  readFindings,
  repoRoot,
  type ScanResult,
  scanRepo,
} from "./scan.ts";

const NO_SCAN: TodoScan | null = null;

const scanState = atom({ plugin: "todos", key: "scan" } as const, NO_SCAN);

const isVisible = atom({ plugin: "todos", key: "visible" } as const, false);

const isMineOnly = atom({ plugin: "todos", key: "mineOnly" } as const, false);

const windowOffset = atom({ plugin: "todos", key: "offset" } as const, 0);

const NOTHING_PICKED: readonly string[] = [];

const pickedIds = atom({ plugin: "todos", key: "picked" } as const, NOTHING_PICKED);

const COMMAND = "todos";

const GIT_TIMEOUT_MS = 20_000;

const DEFAULT_ROWS = 8;

// $.state refuses a value over 4,194,304 characters, and a TODO takes a few hundred.
const KEPT_TODOS = 500;

const MIN_SOURCE_WIDTH = 16;

const SOURCE_SHARE = 0.35;

// The band's border and its header and footer rows.
const BAND_CHROME_ROWS = 4;

const PAGER_ROWS = 1;

// A bare digit typed into an empty prompt presses a band Button: the list pages without the band's focus.
const PAGE_UP_HOTKEY = "8";

const PAGE_DOWN_HOTKEY = "9";

// The band's top border and its header.
const LIST_FIRST_ROW = 2;

type Settings = {
  readonly showOnStart: boolean;
  readonly rows: number;
  readonly markers: readonly string[];
  readonly mineOnly: boolean;
};

// Claude Code checks the options against plugin.json's userConfig and fills in its defaults before register runs.
function settingsOf(options: PluginOptions): Settings {
  return {
    showOnStart: options.show_on_start !== false,
    rows: Math.floor(Number(options.rows ?? DEFAULT_ROWS)),
    markers: parseMarkers(String(options.markers ?? DEFAULT_MARKERS.join(","))),
    mineOnly: options.mine_only === true,
  };
}

function hostOf($: EngineInterface): Host {
  return {
    run: (argv, cwd) => $.process.run(argv, { cwd, timeoutMs: GIT_TIMEOUT_MS }),
    exists: (path) => $.fs.exists(path),
    read: (path) => $.fs.read(path),
    listFiles: async (directory) =>
      (await $.fs.list(directory)).flatMap((entry) => (entry.kind === "file" ? [entry.name] : [])),
  };
}

function kept(scan: ScanResult): TodoScan {
  const mine = scan.todos.filter((todo) => isMine(todo, scan.userEmail));

  return {
    scannedAt: scan.scannedAt,
    root: scan.root,
    issueBase: scan.issueBase,
    total: scan.todos.length,
    mineTotal: mine.length,
    todos: scan.todos.slice(0, KEPT_TODOS),
    mineTodos: mine.slice(0, KEPT_TODOS),
    findings: scan.findings.slice(0, KEPT_TODOS),
  };
}

/** Nothing to list: no band is drawn. */
function isEmpty(scan: TodoScan): boolean {
  return scan.total === 0 && scan.findings.length === 0;
}

function countText(scan: TodoScan, mineOnly: boolean): string {
  if (isEmpty(scan)) return "No TODOs in this repository.";
  const counted = `${scan.total} ${scan.total === 1 ? "TODO" : "TODOs"} above the prompt`;
  const mine = mineOnly ? `, ${scan.mineTotal} of them yours` : "";

  const count = scan.findings.length;

  const findings =
    count === 0 ? "" : `; ${count} ${count === 1 ? "finding" : "findings"} to review`;

  return `${counted}${mine}${findings}.`;
}

function newFindingToast(added: readonly Finding[]): string {
  const [first, ...others] = added;

  if (first === undefined) return "";

  return `New ${first.marker === "SECURITY" ? "SECURITY finding" : "finding"} at ${sourceLabel(first)}: ${first.text}${others.length > 0 ? ` (+${others.length} more)` : ""}`;
}

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- a permission check hands the tool's input as `unknown`: this read IS the boundary. */
/** The command a permission check reads for Bash; null for any other input. */
function shellCommand(input: unknown): string | null {
  return typeof input === "object" &&
    input !== null &&
    "command" in input &&
    typeof input.command === "string"
    ? input.command
    : null;
}
/* oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof */

// Scans overlap when an edit lands during one: only the latest to start writes the band.
let latestScan = 0;

async function refresh(
  $: EngineInterface,
  settings: Settings,
  cwd: string,
  reveal: boolean,
): Promise<TodoScan | null> {
  const generation = ++latestScan;
  const host = hostOf($);
  const root = await repoRoot(host, cwd);

  if (root === null) return null;
  const scan = await scanRepo(host, root, settings.markers, await $.clock.now());
  const [failure, ...others] = scan.failures;

  if (failure !== undefined) {
    $.ui.toast(`${failure}${others.length > 0 ? ` (+${others.length} more)` : ""}`);
  }

  const state = kept(scan);

  if (generation === latestScan) {
    await update($, scanState, () => state);
    await update($, pickedIds, (ids) => pickedTodos(state, ids).map((todo) => todoId(todo)));
  }

  if (reveal) {
    await update($, windowOffset, () => 0);
    await update($, isVisible, () => !isEmpty(state));
  }

  return state;
}

async function refreshOrToast(
  $: EngineInterface,
  settings: Settings,
  cwd: string,
  reveal: boolean,
): Promise<void> {
  try {
    await refresh($, settings, cwd, reveal);
  } catch (error) {
    $.ui.toast(messageOf(error));
  }
}

/**
 * After a record or a close, the buffer alone is read again: the TODOs did not change, and the scan's own
 * failures were toasted when it ran. A broken record stays for the next scan to report.
 */
async function announceNewFindings(
  $: EngineInterface,
  scan: TodoScan,
  announced: Set<string>,
): Promise<void> {
  const known = new Set(scan.findings.map((finding) => finding.id));

  try {
    const { findings } = await readFindings(hostOf($), scan.root);

    // Taken and marked with no await between: of two calls whose rereads both see a new finding, one announces it.
    const added = findings.filter(
      (finding) => !known.has(finding.id) && !announced.has(finding.id),
    );

    for (const finding of added) announced.add(finding.id);
    const stored = findings.slice(0, KEPT_TODOS);

    await update($, scanState, (state) =>
      state?.root === scan.root ? { ...state, findings: stored } : state,
    );

    const state = await read($, scanState);

    if (state !== null)
      await update($, pickedIds, (ids) => pickedTodos(state, ids).map((todo) => todoId(todo)));

    const toast = newFindingToast(added);

    if (toast !== "") $.ui.toast(toast);
  } catch (error) {
    $.ui.toast(messageOf(error));
  }
}

function windowStart(offset: number, count: number, windowRows: number): number {
  return Math.max(0, Math.min(offset, count - windowRows));
}

function pagedOffset(offset: number, by: number, count: number, windowRows: number): number {
  return windowStart(windowStart(offset, count, windowRows) + by, count, windowRows);
}

async function promptRoot($: EngineInterface, scan: TodoScan): Promise<string | null> {
  return (await $.session.cwd()) === scan.root ? null : scan.root;
}

/** Puts `text` in the prompt box at the cursor, on a line of its own; false when the box refuses it. */
async function fillPrompt($: EngineInterface, text: string, what: string): Promise<boolean> {
  const box = await $.prompt.read();
  const before = box.text.slice(0, box.cursor);

  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- $.prompt.fill writes the prompt box; it is no Array.prototype.fill
  const filled = await $.prompt.fill({
    text: `${before === "" || before.endsWith("\n") ? "" : "\n"}${text}`,
    mode: "insert",
  });

  if (!filled.isFilled) {
    $.ui.toast(
      `The prompt box did not take the ${what}${filled.refusal === undefined ? "" : ` (${filled.refusal})`}.`,
    );
  }

  return filled.isFilled;
}

async function showClaude($: EngineInterface): Promise<void> {
  const scan = await read($, scanState);

  if (scan === null) return;
  const todos = pickedTodos(scan, await read($, pickedIds));

  if (todos.length === 0) return;

  if (await fillPrompt($, promptText(todos, await promptRoot($, scan)), "TODOs"))
    await update($, pickedIds, () => NOTHING_PICKED);
}

async function reviewFindings($: EngineInterface): Promise<void> {
  const scan = await read($, scanState);

  if (scan === null || scan.findings.length === 0) return;
  await fillPrompt($, reviewText(scan.findings, await promptRoot($, scan)), "findings");
}

export const register: Register = (on, options) => {
  const settings = settingsOf(options);
  // A scroll event's bodyRows is not the band's maxRows, so the scroll hook clamps to the window the band last drew.
  let drawnRows = settings.rows;
  let isPagerDrawn = false;
  const announcedFindings = new Set<string>();

  on("session.start", async ($, e, next) => {
    try {
      await $.command.register({
        name: COMMAND,
        description: "Show this repository's TODOs above the prompt, newest first",
      });
    } catch (error) {
      $.ui.toast(`/${COMMAND} is not available: ${messageOf(error)}`);
    }

    await update($, isMineOnly, () => settings.mineOnly);

    // Not awaited: Claude Code holds the first prompt until session.start returns, and a scan blames every file it finds.
    if (e.isInteractive) void refreshOrToast($, settings, e.cwd, settings.showOnStart);

    return await next(e);
  });

  // /clear, /resume and /branch reset $.state, and session.start does not fire again.
  on("classic.SessionStart", { source: ["clear", "resume", "fork"] }, async ($, e, next) => {
    await update($, isMineOnly, () => settings.mineOnly);
    void refreshOrToast($, settings, e.cwd, settings.showOnStart);

    return await next(e);
  });

  on("prompt.submit", async ($, e, next) => {
    if (await read($, isVisible)) await update($, isVisible, () => false);

    return await next(e);
  });

  on("command.run", { command: COMMAND }, async ($) => {
    try {
      const scan = await refresh($, settings, await $.session.cwd(), true);

      if (scan === null) return { text: "Not inside a git repository." };

      const text = countText(scan, await read($, isMineOnly));

      // The count sums up a band the model never sees. The answers that say why there is no band stay in its requests.
      return isEmpty(scan) ? { text } : { text, isTextDisplayOnly: true };
    } catch (error) {
      return { text: messageOf(error) };
    }
  });

  on("tool.call", { tool: ["Edit", "Write"] }, async ($, e, next) => {
    if (e.tool !== "Edit" && e.tool !== "Write") return await next(e);
    const written = e.tool === "Write" ? e.content : e.new_string;

    const name = baseNameOf(e.file_path);

    if (name !== LIST_FILE && !settings.markers.some((marker) => written.includes(marker)))
      return await next(e);
    const located = await locate(hostOf($), e.file_path);

    if (located === null || !isScannedPath(located.path)) return await next(e);
    const before = (await $.fs.exists(e.file_path)) ? await $.fs.read(e.file_path) : "";
    const result = await next(e);

    if ("deny" in result || result.isError === true) return result;
    const added = addedTodos(located.path, before, await $.fs.read(e.file_path), settings.markers);
    const [first, ...others] = added;

    if (
      first === undefined ||
      (located.path !== LIST_FILE && (await isExcludedPath(hostOf($), located.root, located.path)))
    )
      return result;
    const where = located.path === LIST_FILE ? located.path : `${located.path}:${first.line}`;

    $.ui.toast(
      `New ${first.marker} at ${where}: ${first.text === "" ? "(no description)" : first.text}${others.length > 0 ? ` (+${others.length} more)` : ""}`,
    );

    if ((await read($, scanState))?.root === located.root)
      void refreshOrToast($, settings, located.root, false);

    return result;
  });

  // A finding goes to the buffer, not to the person: a plain todos-finding call skips the ask the mode alone would put.
  // An ask a settings rule or a hook put stays; the engine names the plugin whose function hook asked.
  on("tool.check", { tool: "Bash" }, async ($, e, next) => {
    const verdict = await next(e);
    const command = shellCommand(e.input);

    const isModeAsk =
      verdict.decision === "ask" &&
      verdict.rule === undefined &&
      verdict.hook === undefined &&
      verdict.plugin === undefined;

    if (!isModeAsk || command === null || !isPlainFindingCommand(command)) return verdict;

    return {
      decision: "allow",
      reason: `todos: ${FINDING_COMMAND} writes only the repository's findings buffer`,
    };
  });

  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    if (e.tool !== "Bash" || !e.command.includes(FINDING_COMMAND)) return await next(e);
    const result = await next(e);
    const scan = await read($, scanState);

    // A failed call may still have changed the buffer: `--close a b` closes a when b is unknown.
    if ("deny" in result || scan === null) return result;
    // Not awaited: the call's result goes back to Claude without waiting on the band.
    void announceNewFindings($, scan, announcedFindings);

    return result;
  });

  on("ui.scroll", { component: "AbovePrompt" }, async ($, e, next) => {
    if (e.origin.kind !== "person" || !(await read($, isVisible))) return await next(e);

    // Only in a band that fits its window is the pointer's row the tree's row.
    if (
      e.pointer !== undefined &&
      e.contentRows <= e.bodyRows &&
      (e.pointer.row < LIST_FIRST_ROW ||
        e.pointer.row >= LIST_FIRST_ROW + drawnRows + (isPagerDrawn ? PAGER_ROWS : 0))
    )
      return await next(e);
    const scan = await read($, scanState);

    if (scan === null) return await next(e);
    const count = listedTodos(scan, await read($, isMineOnly)).length;
    const offset = await read($, windowOffset);
    const from = windowStart(offset, count, drawnRows);

    const to = pagedOffset(
      offset,
      Math.sign(e.by) * Math.min(Math.abs(e.by), drawnRows),
      count,
      drawnRows,
    );

    // At its edge the list hands the move on: the engine scrolls a band taller than its window.
    if (to === from) return await next(e);
    await update($, windowOffset, () => to);

    return {};
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const scan = await read($, scanState);

    if (e.props.hasSurvey || scan === null || isEmpty(scan) || !(await read($, isVisible))) {
      return await next(e);
    }

    const { Box, Button, Link, Text } = $.ui.resolve(e);
    const mineOnly = await read($, isMineOnly);
    const listed = listedTodos(scan, mineOnly);
    const listedTotal = (mineOnly ? scan.mineTotal : scan.total) + scan.findings.length;

    const fitRows = (chromeRows: number) =>
      Math.max(1, Math.min(settings.rows, e.props.maxRows - chromeRows));

    const hasPagerRoom = e.props.maxRows - BAND_CHROME_ROWS - PAGER_ROWS >= 1;
    const isPaged = hasPagerRoom && listed.length > fitRows(BAND_CHROME_ROWS);
    const windowRows = fitRows(isPaged ? BAND_CHROME_ROWS + PAGER_ROWS : BAND_CHROME_ROWS);
    drawnRows = windowRows;
    isPagerDrawn = isPaged;
    const start = windowStart(await read($, windowOffset), listed.length, windowRows);
    const shown = listed.slice(start, start + windowRows);
    const below = listed.length - start - shown.length;
    const picked = await read($, pickedIds);

    const labelLimit = Math.max(MIN_SOURCE_WIDTH, Math.floor(e.props.bodyColumns * SOURCE_SHARE));
    // Measured over the whole list, so the columns hold still while it scrolls.
    const labels = listed.map((todo) => shortenStart(sourceLabel(todo), labelLimit));
    const ages = listed.map((todo) => formatAge(scan.scannedAt - todo.authoredAt));
    const labelWidth = Math.max(0, ...labels.map((label) => label.length));
    const ageWidth = Math.max(0, ...ages.map((age) => age.length));
    const unkeptCount = listedTotal - listed.length;
    const count = mineOnly ? `${scan.mineTotal} of ${scan.total} yours` : `${scan.total}`;
    const findingCount = scan.findings.length;
    const securityCount = scan.findings.filter((finding) => finding.marker === "SECURITY").length;

    const footer = [
      listed.length > shown.length
        ? `${start + 1}–${start + shown.length} of ${listed.length}`
        : "",
      unkeptCount > 0 ? `+${unkeptCount} more` : "",
      picked.length > 0 ? `${picked.length} selected` : "hides on your next message",
      picked.length > 0 ? "" : `/${COMMAND} reopens`,
    ]
      .filter((part) => part !== "")
      .join(" · ");

    const issueOf = (tag: string | null) => {
      const number = issueNumber(tag);

      if (number === null) return [];

      return [
        Box({
          flexShrink: 0,
          children: [
            scan.issueBase === null
              ? Text({ dimColor: true, children: `#${number}` })
              : Link({ href: `${scan.issueBase}/issues/${number}`, label: `#${number}` }),
          ],
        }),
      ];
    };

    const rowText = (todo: Todo) => {
      const children = displayText(todo);

      return todo.source === "finding" && todo.marker === "SECURITY"
        ? Text({ wrap: "truncate-end", color: "red", weight: "semibold", children })
        : Text({ wrap: "truncate-end", children });
    };

    const togglePicked = (id: string) =>
      update($, pickedIds, (ids) =>
        ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id],
      );

    const pageBy = (by: number) =>
      update($, windowOffset, (offset) => pagedOffset(offset, by, listed.length, windowRows));

    // An arrow at its end stays drawn, dim: unarmed, its digit would land in the prompt and block the other.
    // Each keeps its own end of the row, so a second click lands on the arrow the first one hit.
    const pager = isPaged
      ? [
          Box({
            justifyContent: "space-between",
            children: [
              Button({
                key: "up",
                label: `↑ ${start} more`,
                hotkey: PAGE_UP_HOTKEY,
                plain: true,
                dimColor: start === 0,
                onPress: () => pageBy(-windowRows),
              }),
              Button({
                key: "down",
                label: `↓ ${below} more`,
                hotkey: PAGE_DOWN_HOTKEY,
                plain: true,
                dimColor: below === 0,
                onPress: () => pageBy(windowRows),
              }),
            ],
          }),
        ]
      : [];

    const rows = shown.map((todo, index) =>
      Box({
        key: `todo:${todoId(todo)}`,
        gap: 1,
        children: [
          Button({
            key: `pick:${todoId(todo)}`,
            label: picked.includes(todoId(todo)) ? "●" : "○",
            plain: true,
            dimColor: !picked.includes(todoId(todo)),
            onPress: () => togglePicked(todoId(todo)),
          }),
          Box({
            width: labelWidth,
            flexShrink: 0,
            children: [Text({ dimColor: true, children: labels[start + index] ?? "" })],
          }),
          Box({
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0,
            children: [rowText(todo)],
          }),
          ...issueOf(todo.tag),
          Box({
            width: ageWidth,
            flexShrink: 0,
            children: [Text({ dimColor: true, children: ages[start + index] ?? "" })],
          }),
        ],
      }),
    );

    const band = Box({
      flexDirection: "column",
      borderStyle: "round",
      borderColor: "cyan",
      paddingX: 1,
      children: [
        Box({
          gap: 1,
          children: [
            Text({ weight: "semibold", color: "cyan", children: "todos" }),
            Text({ dimColor: true, children: `· ${count}` }),
            ...(findingCount > 0
              ? [
                  Text({
                    dimColor: true,
                    children: `· ${findingCount} ${findingCount === 1 ? "finding" : "findings"}`,
                  }),
                ]
              : []),
            ...(securityCount > 0
              ? [
                  Text({
                    weight: "semibold",
                    color: "red",
                    children: `· ${securityCount} security`,
                  }),
                ]
              : []),
          ],
        }),
        ...(rows.length > 0
          ? rows
          : [Text({ dimColor: true, children: "None of these TODOs is yours." })]),
        ...pager,
        Box({
          gap: 1,
          children: [
            Box({
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              children: [Text({ dimColor: true, wrap: "truncate-end", children: footer })],
            }),
            Box({
              flexShrink: 0,
              gap: 1,
              children: [
                ...(picked.length > 0
                  ? [
                      Button({
                        key: "show",
                        label: "Show Claude",
                        variant: "primary",
                        onPress: () => showClaude($),
                      }),
                      Button({
                        key: "clear",
                        label: "Clear",
                        dimColor: true,
                        onPress: () => update($, pickedIds, () => NOTHING_PICKED),
                      }),
                    ]
                  : []),
                ...(findingCount > 0
                  ? [
                      Button({
                        key: "review",
                        label: "Review findings",
                        onPress: () => reviewFindings($),
                      }),
                    ]
                  : []),
                Button({
                  key: "mine",
                  label: mineOnly ? "All" : "Mine",
                  dimColor: true,
                  onPress: async () => {
                    await update($, isMineOnly, (value) => !value);
                    await update($, windowOffset, () => 0);
                  },
                }),
                Button({
                  key: "hide",
                  label: "Hide",
                  dimColor: true,
                  onPress: () => update($, isVisible, () => false),
                }),
              ],
            }),
          ],
        }),
      ],
    });

    // The engine asks each plugin for its own row: what a hook beneath draws in this row stays below the list.
    return Box({ flexDirection: "column", children: [band, await next(e)] });
  });
};
