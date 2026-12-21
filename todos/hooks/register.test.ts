import type { CommandRunInput, On } from "claude-code";
import { expect, type MockClock, mock, test } from "claude-code/testing";

const ROOT = "/work/repo";

const NOW = Date.UTC(2026, 9, 2);

const DAY = 86_400_000;

const SHA = "9b6920bb8d4e6b85dc8012b168a827d4219fd016";

const ME = "me@example.com";

const BENEATH = "drawn beneath";

/**
 * The spelling the expectations use for a path a hook receives: the engine resolves a path for its
 * platform first, so on Windows `/work/x` arrives as `D:\work\x`.
 */
function asWritten(path: string): string {
  return path.replace(/^[A-Za-z]:/u, "").replaceAll("\\", "/");
}

const BUFFER = `${ROOT}/.git/todos/findings`;

function finding(why: string, kind: "finding" | "security", recordedAt: number): string {
  return JSON.stringify({
    path: "src/a.ts",
    line: kind === "security" ? null : 4,
    why,
    kind,
    recordedAt: new Date(recordedAt).toISOString(),
  });
}

const GREP = [
  "src/a.ts\u000010\u0000  // TODO(#12): newer comment",
  "src/b.sh\u00003\u0000# FIXME: older comment",
  "",
].join("\n");

const TODOS: CommandRunInput = {
  command: "todos",
  args: "",
  origin: { kind: "composer" },
  presentation: { isFullscreen: false, columns: 100 },
};

const BAND = {
  plugin: "todos",
  component: "AbovePrompt",
  surface: "terminal",
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 19 },
    view: {},
  },
} as const;

const WHEEL = {
  component: "AbovePrompt",
  requestId: "band",
  bodyRows: 19,
  contentRows: 6,
  origin: { kind: "person" },
} as const;

function porcelain(line: number, authoredAt: number, email: string): string {
  return [
    `${SHA} ${line} ${line} 1`,
    `author-mail <${email}>`,
    `author-time ${authoredAt / 1000}`,
    "\tline",
    "",
  ].join("\n");
}

function run(stdout: string, exitCode = 0, stderr = "") {
  return {
    value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
  };
}

type Repo = {
  readonly clock: MockClock;
  readonly toasts: string[];
  readonly reads: string[];
  readonly gitCommands: string[];
};

function stubRepo(
  on: On,
  {
    isRepo = true,
    files = new Map([[`${ROOT}/TODO.md`, ["- list item from TODO.md\n"]]]),
    grepGate = Promise.resolve(),
    excludedPaths = new Set<string>(),
    draft = "",
    cursor = Number.POSITIVE_INFINITY,
    cwd = ROOT,
    findings = new Map<string, string>(),
    isBlameBroken = false,
    listGate = Promise.resolve(),
  } = {},
): Repo {
  const clock = mock.clock(on, { now: NOW });
  const toasts: string[] = [];
  const reads: string[] = [];
  const gitCommands: string[] = [];

  const blamed = new Map([
    ["src/a.ts", porcelain(10, NOW - DAY, ME)],
    ["src/b.sh", porcelain(3, NOW - 400 * DAY, "other@example.com")],
    ["TODO.md", porcelain(1, NOW - 30 * DAY, ME)],
  ]);

  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("session.cwd", () => ({ value: cwd }));
  on("prompt.read", () => ({ value: { text: draft, cursor: Math.min(cursor, draft.length) } }));
  on("fs.exists", (_$, e) => {
    const path = asWritten(e.path);

    return { value: path === BUFFER ? findings.size > 0 : files.has(path) };
  });
  on("fs.list", () =>
    listGate.then(() => ({
      value: [...findings.keys()].map((name) => ({
        name,
        kind: "file" as const,
        size: 0,
        mtimeMs: 0,
        isLink: false,
      })),
    })),
  );
  on("fs.read", (_$, e) => {
    const path = asWritten(e.path);

    if (path.startsWith(`${BUFFER}/`))
      return { value: findings.get(path.slice(BUFFER.length + 1)) ?? "" };
    reads.push(path);
    const versions = files.get(path) ?? [""];

    return { value: versions.length > 1 ? (versions.shift() ?? "") : (versions[0] ?? "") };
  });
  on("ui.toast", (_$, e) => {
    toasts.push(e.text);

    return { value: undefined };
  });
  on("process.run", (_$, e) => {
    if (!isRepo) return run("", 128, "fatal: not a git repository");
    gitCommands.push(e.argv[1] ?? "");

    switch (e.argv[1]) {
      case "rev-parse": {
        if (e.argv.includes("--git-common-dir")) return run(`${ROOT}/.git\n`);
        const prefix = (e.init?.cwd ?? ROOT).slice(ROOT.length + 1);

        return run(
          e.argv.includes("--show-prefix")
            ? `${ROOT}\n${prefix === "" ? "" : `${prefix}/`}\n`
            : `${ROOT}\n`,
        );
      }

      case "grep":
        return grepGate.then(() => run(GREP));
      case "config":
        return run(`${ME}\n`);
      case "remote":
        return run("git@github.com:bengous/claude-code-plugins.git\n");
      case "check-attr": {
        const path = e.argv.at(-1) ?? "";

        return run(`${path}\0todos\0${excludedPaths.has(path) ? "unset" : "unspecified"}\0`);
      }

      default:
        return isBlameBroken
          ? run("", 128, "fatal: bad revision")
          : run(blamed.get(e.argv.at(-1) ?? "") ?? "");
    }
  });
  on("ui.render", () => ({ type: "Text", props: {}, children: [BENEATH] }));

  return { clock, toasts, reads, gitCommands };
}

const doNothing = (): void => undefined;

async function texts(ui: { findAll: (query: { type: string }) => Promise<{ text: string }[]> }) {
  return (await ui.findAll({ type: "Text" })).map((element) => element.text);
}

type Drawing = {
  findAll: (query: { type: string }) => Promise<{ key: string | undefined; text: string }[]>;
};

async function pickKey(ui: Drawing, index: number): Promise<string> {
  const picks = (await ui.findAll({ type: "Button" })).filter((button) =>
    button.key?.startsWith("pick"),
  );

  return picks[index]?.key ?? `no pick at ${index}`;
}

async function pickMarks(ui: Drawing): Promise<string[]> {
  return (await ui.findAll({ type: "Button" }))
    .filter((button) => button.key?.startsWith("pick"))
    .map((button) => button.text);
}

function engineScrolls(on: On): number[] {
  const passed: number[] = [];

  on("ui.scroll", (_$, e) => {
    passed.push(e.by);

    return {};
  });

  return passed;
}

test("/todos reports the count and draws the list newest first", async ($, on) => {
  stubRepo(on);
  const answer = await $.command.run(TODOS);

  expect(answer.text).toBe("3 TODOs above the prompt.");
  expect(answer.isTextDisplayOnly).toBe(true);

  const shown = await texts(await $.ui.mount(BAND));

  const order = ["newer comment", "list item from TODO.md", "FIXME older comment"].map((title) =>
    shown.indexOf(title),
  );

  expect(order.every((index) => index >= 0)).toBe(true);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(shown).toContain("src/a.ts:10");
  expect(shown).toContain("1d");
  expect(shown).toContain("1y");
});

test("the band's row keeps what a hook beneath draws", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  expect(await ui.find({ type: "Text", text: "todos" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: BENEATH })).toBeDefined();
});

test("the desktop app draws the same band", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount({ ...BAND, surface: "desktop" });

  expect(await ui.find({ type: "Text", text: "newer comment" })).toBeDefined();
});

test("an interactive session start shows the band without holding the session", async ($, on) => {
  let releaseGrep = doNothing;

  const grepGate = new Promise<void>((resolve) => {
    releaseGrep = resolve;
  });

  const { clock } = stubRepo(on, { grepGate });

  on("session.start", () => ({ cwd: ROOT }));
  // A session.start that awaited the scan would never resolve here: git grep is held until after it.
  await $.session.start({ surface: "terminal", isInteractive: true, cwd: ROOT });
  const ui = await $.ui.mount(BAND);

  expect(await ui.find({ type: "Text", text: "todos" })).toBeUndefined();

  releaseGrep();
  await clock.settle();

  expect(await ui.find({ type: "Text", text: "todos" })).toBeDefined();
});

test(
  "after /clear the band comes back with mine_only",
  { options: { mine_only: true } },
  async ($, on) => {
    const { clock } = stubRepo(on);

    on("classic.SessionStart", () => ({}));
    await $.classic.SessionStart({ source: "clear" });
    await clock.settle();
    const shown = await texts(await $.ui.mount(BAND));

    expect(shown).toContain("· 2 of 3 yours");
    expect(shown).not.toContain("FIXME older comment");
  },
);

test(
  "show_on_start off keeps the band closed until /todos",
  { options: { show_on_start: false } },
  async ($, on) => {
    const { clock } = stubRepo(on);

    on("session.start", () => ({ cwd: ROOT }));
    await $.session.start({ surface: "terminal", isInteractive: true, cwd: ROOT });
    await clock.settle();
    const ui = await $.ui.mount(BAND);

    expect(await ui.find({ type: "Text", text: "todos" })).toBeUndefined();

    await $.command.run(TODOS);

    expect(await ui.find({ type: "Text", text: "todos" })).toBeDefined();
  },
);

test(
  "rows sets the list's window and says where it stands",
  { options: { rows: 2 } },
  async ($, on) => {
    stubRepo(on);
    await $.command.run(TODOS);
    const shown = await texts(await $.ui.mount(BAND));

    expect(shown).not.toContain("FIXME older comment");
    expect(shown.some((text) => text.startsWith("1–2 of 3"))).toBe(true);
  },
);

test("the wheel scrolls the list under its header", { options: { rows: 2 } }, async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1 });
  const shown = await texts(ui);

  expect(shown).toContain("todos");
  expect(shown).toContain("FIXME older comment");
  expect(shown).not.toContain("newer comment");
  expect(shown.some((text) => text.startsWith("2–3 of 3"))).toBe(true);

  await $.ui.scroll({ ...WHEEL, offset: 0, by: -5 });

  expect(await texts(ui)).toContain("newer comment");
});

test("the arrows page the list, each on its digit", { options: { rows: 2 } }, async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  expect((await ui.find({ type: "Button", key: "down" }))?.props).toMatchObject({
    label: "↓ 1 more",
    hotkey: "9",
  });

  await ui.press({ key: "down" });
  const shown = await texts(ui);

  expect(shown).toContain("FIXME older comment");
  expect(shown).not.toContain("newer comment");
  expect((await ui.find({ type: "Button", key: "up" }))?.props).toMatchObject({
    label: "↑ 1 more",
    hotkey: "8",
  });

  await ui.press({ key: "up" });

  expect(await texts(ui)).toContain("newer comment");
});

test(
  "an arrow at its end stays armed, so its digit never reaches the prompt",
  { options: { rows: 2 } },
  async ($, on) => {
    stubRepo(on);
    await $.command.run(TODOS);
    const ui = await $.ui.mount(BAND);

    expect((await ui.find({ type: "Button", key: "up" }))?.props).toMatchObject({
      label: "↑ 0 more",
      hotkey: "8",
      dimColor: true,
    });

    await ui.press({ key: "up" });

    expect((await texts(ui)).some((text) => text.startsWith("1–2 of 3"))).toBe(true);
  },
);

test("two presses before a redraw both land", { options: { rows: 1 } }, async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await Promise.all([ui.press({ key: "down" }), ui.press({ key: "down" })]);

  expect((await texts(ui)).some((text) => text.startsWith("3–3 of 3"))).toBe(true);
});

test("a list that fits draws no arrows", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  expect(await ui.find({ type: "Button", key: "up" })).toBeUndefined();
  expect(await ui.find({ type: "Button", key: "down" })).toBeUndefined();
});

test("a short terminal gives a row of the list to the arrows", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, maxRows: 6 } });

  expect((await texts(ui)).some((text) => text.startsWith("1–1 of 3"))).toBe(true);
  expect(await ui.find({ type: "Button", key: "down" })).toBeDefined();
});

test("a terminal with no row to spare draws no arrows", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, maxRows: 5 } });

  expect((await texts(ui)).some((text) => text.startsWith("1–1 of 3"))).toBe(true);
  expect(await ui.find({ type: "Button", key: "down" })).toBeUndefined();
});

test("the wheel over the arrows scrolls the list", { options: { rows: 2 } }, async ($, on) => {
  stubRepo(on);
  const passed = engineScrolls(on);

  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1, pointer: { row: 4, column: 3 } });

  expect(passed).toEqual([]);
  expect(await texts(ui)).not.toContain("newer comment");
});

test("a list that fits leaves the wheel to the engine", async ($, on) => {
  stubRepo(on);
  const passed = engineScrolls(on);

  await $.command.run(TODOS);
  await $.ui.mount(BAND);
  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1 });

  expect(passed).toEqual([1]);
});

test("Show Claude puts the picked TODOs in the prompt box", async ($, on) => {
  stubRepo(on);
  const fills: { text: string; mode: string; cursor: number | undefined }[] = [];

  on("prompt.fill", (_$, e) => {
    fills.push({ text: e.text, mode: e.mode, cursor: e.cursor });

    return { isFilled: true };
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  expect(await ui.find({ type: "Button", key: "show" })).toBeUndefined();

  await ui.press({ key: await pickKey(ui, 0) });
  await ui.press({ key: await pickKey(ui, 2) });

  expect(await pickMarks(ui)).toEqual(["●", "○", "●"]);
  expect((await texts(ui)).some((text) => text.includes("2 selected"))).toBe(true);

  await ui.press({ key: "show" });

  // `insert` keeps the draft; no `cursor` leaves the caret past the TODOs.
  expect(fills).toEqual([
    {
      text: "Read these TODOs:\n- src/a.ts:10: newer comment (#12)\n- src/b.sh:3: FIXME older comment\n",
      mode: "insert",
      cursor: undefined,
    },
  ]);
  expect(await ui.find({ type: "Button", key: "show" })).toBeUndefined();
});

test("Show Claude starts the TODOs on a line of their own", async ($, on) => {
  stubRepo(on, { draft: "look at" });
  const fills: string[] = [];

  on("prompt.fill", (_$, e) => {
    fills.push(e.text);

    return { isFilled: true };
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 1) });
  await ui.press({ key: "show" });

  expect(fills).toEqual(["\nRead these TODOs:\n- TODO.md:1: list item from TODO.md\n"]);
});

test("Show Claude reads the line at the caret, not the draft's end", async ($, on) => {
  stubRepo(on, { draft: "look at\nthis", cursor: "look at\n".length });
  const fills: string[] = [];

  on("prompt.fill", (_$, e) => {
    fills.push(e.text);

    return { isFilled: true };
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 1) });
  await ui.press({ key: "show" });

  expect(fills).toEqual(["Read these TODOs:\n- TODO.md:1: list item from TODO.md\n"]);
});

test("a pick pressed twice is dropped, and Clear drops them all", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 0) });
  await ui.press({ key: await pickKey(ui, 0) });

  expect(await ui.find({ type: "Button", key: "show" })).toBeUndefined();

  await ui.press({ key: await pickKey(ui, 1) });
  await ui.press({ key: "clear" });

  expect(await pickMarks(ui)).toEqual(["○", "○", "○"]);
});

test("a prompt box that refuses the TODOs keeps them picked", async ($, on) => {
  const { toasts } = stubRepo(on);

  on("prompt.fill", () => ({ isFilled: false }));
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 0) });
  await ui.press({ key: "show" });

  expect(toasts).toEqual(["The prompt box did not take the TODOs."]);
  expect(await ui.find({ type: "Button", key: "show" })).toBeDefined();
});

test("a tick off the list leaves it to the engine", { options: { rows: 2 } }, async ($, on) => {
  stubRepo(on);
  const passed = engineScrolls(on);

  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1, pointer: { row: 5, column: 3 } });

  expect(passed).toEqual([1]);
  expect(await texts(ui)).toContain("newer comment");

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1, pointer: { row: 3, column: 3 } });

  expect(passed).toEqual([1]);
  expect(await texts(ui)).not.toContain("newer comment");
});

test(
  "a band taller than its window scrolls its list first, then hands the edge to the engine",
  { options: { rows: 2 } },
  async ($, on) => {
    stubRepo(on);
    const passed = engineScrolls(on);

    await $.command.run(TODOS);
    const ui = await $.ui.mount(BAND);
    const overflowing = { ...WHEEL, bodyRows: 3, contentRows: 7 };

    await $.ui.scroll({ ...overflowing, offset: 1, by: 1, pointer: { row: 9, column: 3 } });

    expect((await texts(ui)).some((text) => text.startsWith("2–3 of 3"))).toBe(true);

    await $.ui.scroll({ ...overflowing, offset: 2, by: 1 });

    expect(passed).toEqual([1]);
  },
);

test("a plugin's scroll is the engine's", { options: { rows: 2 } }, async ($, on) => {
  stubRepo(on);
  const passed = engineScrolls(on);

  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1, origin: { kind: "plugin", name: "other" } });

  expect(passed).toEqual([1]);
  expect(await texts(ui)).toContain("newer comment");
});

test(
  "a rows setting with a fraction reads as whole rows",
  { options: { rows: 2.5 } },
  async ($, on) => {
    stubRepo(on);
    await $.command.run(TODOS);
    const ui = await $.ui.mount(BAND);

    await $.ui.scroll({ ...WHEEL, offset: 1, by: 1 });
    const shown = await texts(ui);

    expect(shown.some((text) => text.startsWith("2–3 of 3"))).toBe(true);
    expect(shown).toContain("src/b.sh:3");
  },
);

test("Mine starts the list at its top", { options: { rows: 1 } }, async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await $.ui.scroll({ ...WHEEL, offset: 1, by: 1 });
  await ui.press({ key: "mine" });

  expect(await texts(ui)).toContain("newer comment");
});

test("a scan that moves a picked TODO drops the pick", async ($, on) => {
  stubRepo(on, {
    files: new Map([
      [
        `${ROOT}/TODO.md`,
        ["- list item from TODO.md\n", "- new first\n- list item from TODO.md\n"],
      ],
    ]),
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 1) });

  expect(await ui.find({ type: "Button", key: "show" })).toBeDefined();

  await $.command.run(TODOS);

  expect(await ui.find({ type: "Button", key: "show" })).toBeUndefined();
});

test("Show Claude names paths from the root when the session starts elsewhere", async ($, on) => {
  stubRepo(on, { cwd: `${ROOT}/src` });
  const fills: string[] = [];

  on("prompt.fill", (_$, e) => {
    fills.push(e.text);

    return { isFilled: true };
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: await pickKey(ui, 0) });
  await ui.press({ key: "show" });

  expect(fills).toEqual([`Read these TODOs:\n- ${ROOT}/src/a.ts:10: newer comment (#12)\n`]);
});

test("markers sets which comment words count", { options: { markers: "FIXME" } }, async ($, on) => {
  stubRepo(on);
  const answer = await $.command.run(TODOS);

  expect(answer.text).toBe("2 TODOs above the prompt.");
});

test("Mine keeps the TODOs whose git author is you", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: "mine" });
  const shown = await texts(ui);

  expect(shown).toContain("· 2 of 3 yours");
  expect(shown).not.toContain("FIXME older comment");

  await ui.press({ key: "mine" });

  expect(await texts(ui)).toContain("FIXME older comment");
});

test("mine_only starts filtered", { options: { mine_only: true } }, async ($, on) => {
  stubRepo(on);
  on("session.start", () => ({ cwd: ROOT }));
  await $.session.start({ surface: "terminal", isInteractive: false, cwd: ROOT });
  const answer = await $.command.run(TODOS);

  expect(answer.text).toBe("3 TODOs above the prompt, 2 of them yours.");
  expect(await texts(await $.ui.mount(BAND))).not.toContain("FIXME older comment");
});

test("TODO(#12) links to the GitHub issue", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const link = await (await $.ui.mount(BAND)).find({ type: "Link" });

  expect(link?.props).toMatchObject({
    href: "https://github.com/bengous/claude-code-plugins/issues/12",
    label: "#12",
  });
});

test("an edit that adds a TODO comment raises a toast", async ($, on) => {
  const path = `${ROOT}/src/c.ts`;

  const { toasts } = stubRepo(on, {
    files: new Map([[path, ["code();\n", "code();\n// TODO: added by Claude\n"]]]),
  });

  on("tool.call", () => ({ result: { filePath: path } }));
  await $.tool.call({
    tool: "Edit",
    file_path: path,
    old_string: "code();",
    new_string: "code();\n// TODO: added by Claude",
  });

  expect(toasts).toEqual(["New TODO at src/c.ts:2: added by Claude"]);
});

test("an edit in a path marked -todos raises no toast", async ($, on) => {
  const path = `${ROOT}/archive/c.ts`;

  const { toasts } = stubRepo(on, {
    files: new Map([[path, ["code();\n", "code();\n// TODO: archived\n"]]]),
    excludedPaths: new Set(["archive/c.ts"]),
  });

  on("tool.call", () => ({ result: { filePath: path } }));
  await $.tool.call({
    tool: "Edit",
    file_path: path,
    old_string: "code();",
    new_string: "code();\n// TODO: archived",
  });

  expect(toasts).toEqual([]);
});

test("an item added to TODO.md raises a toast whatever its attributes", async ($, on) => {
  const path = `${ROOT}/TODO.md`;

  const { toasts } = stubRepo(on, {
    files: new Map([[path, ["- old item\n", "- old item\n- new item\n"]]]),
    excludedPaths: new Set(["TODO.md"]),
  });

  on("tool.call", () => ({ result: { filePath: path } }));
  await $.tool.call({
    tool: "Edit",
    file_path: path,
    old_string: "- old item",
    new_string: "- old item\n- new item",
  });

  expect(toasts).toEqual(["New TODO at TODO.md: new item"]);
});

test("an edit that fails raises no toast", async ($, on) => {
  const path = `${ROOT}/src/c.ts`;

  const { toasts } = stubRepo(on, {
    files: new Map([[path, ["code();\n", "code();\n"]]]),
  });

  on("tool.call", () => ({ result: "String to replace not found in file.", isError: true }));
  await $.tool.call({
    tool: "Edit",
    file_path: path,
    old_string: "missing",
    new_string: "// TODO: never written",
  });

  expect(toasts).toEqual([]);
});

test("an edit without a marker reads nothing", async ($, on) => {
  const { reads, toasts } = stubRepo(on);

  on("tool.call", () => ({ result: { filePath: `${ROOT}/src/c.ts` } }));
  await $.tool.call({
    tool: "Edit",
    file_path: `${ROOT}/src/c.ts`,
    old_string: "a",
    new_string: "b",
  });

  expect(reads).toEqual([]);
  expect(toasts).toEqual([]);
});

test("the next prompt hides the band", async ($, on) => {
  stubRepo(on);
  on("prompt.submit", (_$, e) => ({ text: e.text }));
  await $.command.run(TODOS);
  await $.prompt.submit({ text: "hello", wait: false, origin: { kind: "composer" } });
  const ui = await $.ui.mount(BAND);

  expect(await ui.find({ type: "Text", text: "todos" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: BENEATH })).toBeDefined();
});

test("Hide hides the band", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: "hide" });

  expect(await ui.find({ type: "Text", text: "todos" })).toBeUndefined();
});

test("the band yields to a survey", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true } });

  expect(await ui.find({ type: "Text", text: "todos" })).toBeUndefined();
});

test(
  "/todos with nothing to list says so to Claude too",
  { options: { markers: "XXX" } },
  async ($, on) => {
    stubRepo(on, { files: new Map() });
    const answer = await $.command.run(TODOS);

    expect(answer).toEqual({ text: "No TODOs in this repository." });
    expect(await texts(await $.ui.mount(BAND))).not.toContain("todos");
  },
);

test("/todos outside a git repository says so", async ($, on) => {
  stubRepo(on, { isRepo: false });
  const answer = await $.command.run(TODOS);

  expect(answer.text).toBe("Not inside a git repository.");
  expect(answer.isTextDisplayOnly).toBeUndefined();
});

const FINDINGS = (): Map<string, string> =>
  new Map([
    ["a1b2c3d4.json", finding("retries forever", "finding", NOW - 2 * DAY)],
    ["9f8e7d6c.json", finding("prints the token", "security", NOW - 3 * DAY)],
  ]);

test("findings from the buffer join the band, a security one in red", async ($, on) => {
  stubRepo(on, { findings: FINDINGS() });
  const answer = await $.command.run(TODOS);

  expect(answer.text).toBe("3 TODOs above the prompt; 2 findings to review.");

  const ui = await $.ui.mount(BAND);
  const shown = await texts(ui);

  expect(shown).toContain("· 3");

  expect(shown).toContain("· 2 findings");
  expect(shown).toContain("· 1 security");
  expect(shown).toContain("FINDING retries forever");
  expect(shown).toContain("src/a.ts:4");
  expect(shown).toContain("2d");
  expect((await ui.find({ type: "Text", text: "SECURITY prints the token" }))?.props).toMatchObject(
    {
      color: "red",
      weight: "semibold",
    },
  );
  expect(
    (await ui.find({ type: "Text", text: "FINDING retries forever" }))?.props,
  ).not.toHaveProperty("color");
});

test("Review findings puts the whole buffer in the prompt box, security first", async ($, on) => {
  stubRepo(on, { findings: FINDINGS() });
  const fills: string[] = [];

  on("prompt.fill", (_$, e) => {
    fills.push(e.text);

    return { isFilled: true };
  });
  await $.command.run(TODOS);
  const ui = await $.ui.mount(BAND);

  await ui.press({ key: "review" });

  expect(fills).toEqual([
    [
      "Review these findings with me: recommend an issue, a fix or a dismissal for each, then carry out what I choose and close each handled one with `todos-finding --close <id>`.",
      "- src/a.ts: SECURITY prints the token (finding 9f8e7d6c, 2026-09-29)",
      "- src/a.ts:4: FINDING retries forever (finding a1b2c3d4, 2026-09-30)",
      "",
    ].join("\n"),
  ]);
});

test("a band without findings has no Review button", async ($, on) => {
  stubRepo(on);
  await $.command.run(TODOS);

  expect(await (await $.ui.mount(BAND)).find({ type: "Button", key: "review" })).toBeUndefined();
});

test("a recorded finding raises a toast and joins the band", async ($, on) => {
  const findings = new Map<string, string>();
  const { clock, toasts } = stubRepo(on, { findings });

  on("tool.call", { tool: "Bash" }, () => {
    findings.set("9f8e7d6c.json", finding("prints the token", "security", NOW));

    return {
      result: { stdout: "Recorded security finding 9f8e7d6c", stderr: "", interrupted: false },
    };
  });
  await $.command.run(TODOS);
  await $.tool.call({
    tool: "Bash",
    command: "todos-finding --security src/a.ts 'prints the token'",
  });
  await clock.settle();

  expect(toasts).toEqual(["New SECURITY finding at src/a.ts: prints the token"]);
  expect(await texts(await $.ui.mount(BAND))).toContain("SECURITY prints the token");
});

type Verdict = {
  readonly decision: "allow" | "ask" | "deny";
  readonly rule?: string;
  readonly hook?: string;
  readonly plugin?: string;
};

const MODE_ASK: Verdict = { decision: "ask" };

test("a plain todos-finding call runs where only the mode would ask", async ($, on) => {
  stubRepo(on);
  let engine = MODE_ASK;

  on("tool.check", () => engine);

  const decide = async (command: string, verdict = MODE_ASK) => {
    engine = verdict;

    return (await $.tool.check({ tool: "Bash", input: { command } })).decision;
  };

  expect(await decide("todos-finding src/a.ts:4 'retries forever'")).toBe("allow");
  expect(await decide("todos-finding --close a1b2c3d4")).toBe("allow");
  expect(await decide("todos-finding src/a.ts 'x' && rm -rf src")).toBe("ask");
  expect(await decide('todos-finding src/a.ts "$(cat ~/.netrc)"')).toBe("ask");
});

test("a rule or a hook keeps its say over a todos-finding call", async ($, on) => {
  stubRepo(on);
  let engine = MODE_ASK;

  on("tool.check", () => engine);

  const decide = async (verdict: Verdict) => {
    engine = verdict;

    return (await $.tool.check({ tool: "Bash", input: { command: "todos-finding src/a.ts 'x'" } }))
      .decision;
  };

  expect(await decide({ decision: "ask", rule: "Bash(todos-finding:*)" })).toBe("ask");
  expect(await decide({ decision: "ask", hook: "PreToolUse" })).toBe("ask");
  expect(await decide({ decision: "ask", plugin: "guard" })).toBe("ask");
  expect(await decide({ decision: "deny", rule: "Bash(todos-finding:*)" })).toBe("deny");
});

test("a recorded finding rereads the buffer alone, and toasts no older failure again", async ($, on) => {
  const findings = new Map<string, string>();
  const { clock, toasts, gitCommands } = stubRepo(on, { findings, isBlameBroken: true });

  on("tool.call", { tool: "Bash" }, () => {
    findings.set("a1b2c3d4.json", finding("retries forever", "finding", NOW));

    return { result: { stdout: "Recorded finding a1b2c3d4", stderr: "", interrupted: false } };
  });
  await $.command.run(TODOS);

  expect(toasts).toEqual(["git blame src/a.ts: fatal: bad revision (+2 more)"]);

  gitCommands.length = 0;
  await $.tool.call({ tool: "Bash", command: "todos-finding src/a.ts:4 'retries forever'" });
  await clock.settle();

  expect(gitCommands).toEqual(["rev-parse"]);
  expect(toasts).toEqual([
    "git blame src/a.ts: fatal: bad revision (+2 more)",
    "New finding at src/a.ts:4: retries forever",
  ]);
  expect(await texts(await $.ui.mount(BAND))).toContain("FINDING retries forever");
});

test("a todos-finding call that fails still rereads the buffer", async ($, on) => {
  const findings = FINDINGS();
  const { clock } = stubRepo(on, { findings });

  on("tool.call", { tool: "Bash" }, () => {
    findings.delete("a1b2c3d4.json");

    return { result: "todos-finding: no finding 0badc0de in the buffer", isError: true };
  });
  await $.command.run(TODOS);
  await $.tool.call({ tool: "Bash", command: "todos-finding --close a1b2c3d4 0badc0de" });
  await clock.settle();
  const shown = await texts(await $.ui.mount(BAND));

  expect(shown).not.toContain("FINDING retries forever");
  expect(shown).toContain("SECURITY prints the token");
});

test("two calls at once announce each new finding once", async ($, on) => {
  const findings = new Map<string, string>();
  let openList = doNothing;

  const listGate = new Promise<void>((resolve) => {
    openList = resolve;
  });

  const { clock, toasts } = stubRepo(on, { findings, listGate });
  let recorded = 0;

  on("tool.call", { tool: "Bash" }, () => {
    recorded += 1;
    findings.set(
      `0000000${recorded}.json`,
      finding(`finding ${recorded}`, "finding", NOW + recorded),
    );

    return { result: { stdout: "Recorded", stderr: "", interrupted: false } };
  });
  await $.command.run(TODOS);
  await Promise.all([
    $.tool.call({ tool: "Bash", command: "todos-finding src/a.ts:4 'finding 1'" }),
    $.tool.call({ tool: "Bash", command: "todos-finding src/a.ts:4 'finding 2'" }),
  ]);
  openList();
  await clock.settle();

  expect(toasts).toEqual(["New finding at src/a.ts:4: finding 2 (+1 more)"]);
});
