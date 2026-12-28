import type { EngineInterface, Register, ToolCallInput, ToolCallResult } from "claude-code";

import { shellQuote } from "../lib/platform/pure.ts";
import { hideInRequests } from "./request.ts";
import {
  type Found,
  type Host,
  inWindowsSpelling,
  needlesOf,
  scanChanges,
  scanTargets,
  type ScanTarget,
} from "./scan.ts";
import { filled, FIXES, restoreCommand } from "./shell.ts";
import {
  createVault,
  entered,
  isInert,
  mergeTyped,
  PLUGIN,
  VARIABLE_NAME,
  walkStrings,
} from "./vault.ts";

export const TOOL = `mcp__${PLUGIN}__request_secret`;

export const PANE = PLUGIN;

export const FIELD = "secret";

const DOT = "•";

const WAIT_MS = 10 * 60_000;

/** A hook's own time is capped; a wait spent inside a host call is not counted, so the box is waited for in short sleeps. */
const POLL = ["sleep", "0.3"] as const;

/** Native Windows has no `sleep` executable; PowerShell's is the one every install carries. */
const POLL_WINDOWS = [
  "powershell",
  "-NoProfile",
  "-Command",
  "Start-Sleep -Milliseconds 300",
] as const;

const PANE_ROWS = 7;

/** The permission mode of the main conversation, as the engine keeps it. */
const MODE = { plugin: "engine", key: "mode" } as const;

/** What one `$.fs.read` takes: a larger file rejects. */
const READ_LIMIT = 4 * 1024 * 1024;

/** The tools whose stored record can hold a command's output or a file's text. */
type Reader = "Bash" | "Read" | "Write" | "Edit" | "NotebookEdit" | "Monitor" | "GetTask" | "LSP";

/** The tools that write the text the model gave them into a file, a placeholder as text. */
type FileWrite = Extract<ToolCallInput, { tool: "Write" | "Edit" | "NotebookEdit" }>;

const ANYWHERE =
  'Write the placeholder in a Bash command where the value goes, as you would write the value: curl -H "Authorization: Bearer <placeholder>" https://..., API_KEY=<placeholder> npm test.';

const WHOLE_WORD = [
  "Write the placeholder as a whole single-quoted word, '<placeholder>', in one Bash command or a pipe of two:",
  `${FIXES.secret}, ${FIXES.bearer};`,
  `to build a longer text with it, pipe it, as in ${FIXES.header}`,
].join(" ");

const DESCRIPTION = [
  "Asks the user for a secret (an API key, a token, a password) in a masked box beside the transcript, so the value never enters the conversation.",
  "Answers the variable name and a placeholder of the form [secret-pane:NAME:xxxxxxxx], which becomes the real value inside a Bash command; the value is hidden again in everything that comes back.",
  ANYWHERE,
  "A value holding characters the shell reads (a space, a quote, $...) goes in only as a whole single-quoted word, '<placeholder>', and the answer says which applies.",
  "A command is refused, with the reason and the fix, when it would put the value where it cannot be taken back (a git subcommand that writes history or sends it out, a gh command other than gh secret, a commit while a change holds the value) or runs in the background.",
  "No other tool restores a placeholder: Write and Edit refuse one. The value lives in this session's memory only: the mod writes nothing to disk, and a new session or /clear asks the user again.",
  "Use it in place of asking the user to paste a secret into the chat.",
].join(" ");

const WITHHELD = `${PLUGIN}: could not check this result for a kept value, so the result was withheld. Narrow the call (head, grep, offset) and retry.`;

const NOT_RUN = `${PLUGIN}: could not check this command against the kept values, so it was not run.`;

const BLOCK_WITHHELD = `[${PLUGIN} withheld this text: the check for a kept value failed]`;

const WRITE_UNCHECKED = `${PLUGIN}: could not check this text for a placeholder of this session, so the file was not written.`;

const COMMAND_NOT_RUN = `${PLUGIN}: could not check this command's arguments for a kept value, so the command was not run.`;

const PLAN_REFUSED = [
  `${PLUGIN}: not run in plan mode. Approve the plan or press shift+tab to leave plan mode, then run it again.`,
  "The command holds a kept value, and in plan mode Claude Code decides on the command itself, value included.",
  "From a subagent, hand the command back to the main conversation.",
].join(" ");

const RUN = "Run it";

const SKIP = "Don't run it";

type Pending = {
  readonly name: string;
  readonly reason: string;
  value: string;
  error: string | null;
  answer: string | undefined;
  isInBand: boolean;
};

let pending: Pending | null = null;

const vault = createVault();

/** Each command restored for a call in flight, mapped to the command as Claude wrote it. */
const asWritten = new Map<string, string>();

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- a tool argument is the model's own, `unknown` as the engine hands it; these reads ARE the boundary. */
function argument(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The command a permission check reads for Bash, or nothing where the input is no Bash input. */
function shellCommand(input: unknown): string | null {
  if (typeof input !== "object" || input === null || !("command" in input)) return null;

  return typeof input.command === "string" ? input.command : null;
}

/** Whether a permission decision is about a command the mod restored, for a call in flight. */
function isRestored(input: unknown): boolean {
  const command = shellCommand(input);

  return command !== null && asWritten.has(command);
}
/* oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof */

type ReadResult = ToolCallResult<Reader>;

type Answer = Exclude<ReadResult, { deny: string }>;

type Errored = Extract<ReadResult, { isError: true }>;

type Answered = Exclude<Answer, Errored>;

/** The tool's answer with every kept value hidden, and without `ref`: core would read its own messages verbatim with it. */
function hidden(ran: Answer, hide: (text: string) => string): ReadResult {
  if (ran.isError === true) {
    const errored: Errored = { isError: true, result: walkStrings(ran.result, hide) };

    if (ran.text !== undefined) errored.text = hide(ran.text);

    if (ran.context !== undefined) errored.context = ran.context.map(hide);

    return errored;
  }

  // SAFETY: `walkStrings` keeps a plain value's shape and rewrites its strings alone, and a tool's record is plain data.
  const result = walkStrings(ran.result, hide) as Answered["result"];
  const answered: Answered = { result };

  if (ran.context !== undefined) answered.context = ran.context.map(hide);

  return answered;
}

function fileText(e: FileWrite): string {
  if (e.tool === "Write") return e.content;

  return e.tool === "Edit" ? e.new_string : e.new_source;
}

function writeRefused(tag: string): string {
  return filled(
    [
      `${PLUGIN}: the file was not written: <placeholder> stands for a kept value, and this tool would write the placeholder as text.`,
      `To put the value in a file, write it from Bash: ${FIXES.file}.`,
      "To mention the secret without its value, write <NAME>.",
    ].join(" "),
    tag,
  );
}

function hostOf($: EngineInterface): Host {
  return {
    run: (argv, cwd) => $.process.run(argv, cwd === undefined ? {} : { cwd }),
    read: async (path) => {
      const stat = await $.fs.stat(path);

      return stat.kind === "file" && stat.size <= READ_LIMIT ? await $.fs.read(path) : null;
    },
    exists: (path) => $.fs.exists(path),
  };
}

async function isWindows($: EngineInterface): Promise<boolean> {
  return (await $.env.get("OS")) === "Windows_NT";
}

/** scanTargets, its paths as this machine's git and file system read them. */
async function targetsOf($: EngineInterface, command: string): Promise<readonly ScanTarget[]> {
  const home = await $.env.get("HOME");

  return (await isWindows($))
    ? await inWindowsSpelling(
        hostOf($),
        scanTargets(command, home ?? (await $.env.get("USERPROFILE"))),
      )
    : scanTargets(command, home);
}

function fixOf({ path, where }: Found): string {
  if (where === "handed")
    return `${path} (read by the command: leave it out, or take the value out of it)`;

  return where === "tracked"
    ? `${path} (tracked: take the value out, or stop tracking it with git rm --cached ${shellQuote(path)} and add it to .gitignore)`
    : `${path} (untracked: add it to .gitignore)`;
}

/** Why a command that may commit or publish may not run while a change it could carry holds a kept value, or nothing. */
async function changesRefusal($: EngineInterface, command: string): Promise<string | undefined> {
  const targets = await targetsOf($, command);

  if (targets.length === 0) return undefined;
  const needles = needlesOf(vault.values());
  const host = hostOf($);

  for (const target of targets) {
    const checked = `\`${target.label}\` may commit or publish, so the changes it could carry are read for a kept value first`;

    if (target.kind === "unknown") {
      return `${PLUGIN}: the command was not run: ${checked}, and the mod cannot tell where \`${target.spelling}\` leads: write that directory or file as a path.`;
    }

    const scan = await scanChanges(host, target, needles);

    if (scan.kind === "found") {
      return `${PLUGIN}: the command was not run: \`${target.label}\` may commit or publish, and a kept value stands in ${scan.files.map(fixOf).join(", ")}. Then run it again.`;
    }

    if (scan.kind === "failed") {
      return `${PLUGIN}: the command was not run: ${checked}, and that check failed: ${scan.why}. Fix what it names and run it again; a /clear forgets the kept values, and the check with them.`;
    }
  }

  return undefined;
}

function answerText(name: string, tag: string, value: string): string {
  const kept = `The user entered ${name} (${value.length} characters). The value is kept in this session's memory; you can't see it. Its placeholder: ${tag}.`;

  if (isInert(value)) return `${kept} ${filled(ANYWHERE, tag)}`;

  return `${kept} The value holds characters the shell reads. ${filled(WHOLE_WORD, tag)}`;
}

type Drawn = Parameters<EngineInterface["ui"]["resolve"]>[0];

/**
 * A surface the box draws on: every one but mobile, whose app gets an `Input` only if it named it
 * in `draws` on its `ui_attach`, an empty Box otherwise, and no hook can tell which it got.
 */
type Typed = Drawn & { readonly surface: "terminal" | "desktop" | "vscode" };

function drawBox($: EngineInterface, e: Typed, p: Pending) {
  const { Box, Text, Input } = $.ui.resolve(e);
  const focusHint = p.isInBand ? "ctrl+x then tab to focus, Enter on empty cancels" : "Esc cancels";
  const count = p.value.length === 0 ? "" : `${p.value.length} characters · `;

  return Box({
    flexDirection: "column",
    paddingX: 1,
    children: [
      Text({ weight: "semibold", children: `Claude is asking for ${p.name}` }),
      ...(p.reason === "" ? [] : [Text({ dimColor: true, children: p.reason })]),
      Input({
        key: FIELD,
        label: "value ",
        placeholder: "paste it here, it stays masked",
        value: DOT.repeat(p.value.length),
        submitLabel: "save",
        autoFocus: true,
        onInput: (drawn) => {
          const merged = mergeTyped(p.value, drawn, DOT);

          p.value = merged ?? "";
          p.error =
            merged === null
              ? "an edit in the middle of the field cannot be read: the field was emptied, paste the value again"
              : null;
          $.ui.invalidate("ui.render");
        },
        onSubmit: () => {
          if (p.isInBand && p.value.trim() === "") {
            p.answer = "";

            return;
          }

          const kept = entered(p.value);

          if (kept.kind === "kept") p.answer = kept.value;
          else p.error = kept.why;
          $.ui.invalidate("ui.render");
        },
      }),
      ...(p.error === null ? [] : [Text({ color: "yellow", children: p.error })]),
      Text({
        dimColor: true,
        children: `${count}Enter saves · ${focusHint} · Claude never sees the value`,
      }),
    ],
  });
}

/** Every text a row carries the model reads, with each kept value hidden; the row itself when none was. */
function hiddenContent<B extends { readonly type: string }>(
  content: readonly B[],
  hide: (text: string) => string,
): B[] {
  return content.map((block) => {
    if (block.type !== "text" && block.type !== "tool_result") return block;

    // SAFETY: a text block's and a tool_result's content are plain data, and walkStrings keeps their shape.
    return walkStrings(block, hide) as B;
  });
}

/** Whether an environment variable turns something on, read as Claude Code reads its own. */
function isOn(value = ""): boolean {
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function forget(): void {
  vault.clear();
  asWritten.clear();
  pending = null;
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    forget();
    await $.tool.register({
      name: "request_secret",
      description: DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "The variable name the secret is known by, such as PARENT_REPO_PAT",
          },
          reason: {
            type: "string",
            description: "One short line telling the user why it is needed",
          },
        },
        required: ["name", "reason"],
      },
      isDeferred: false,
    });

    // A request signed for AWS cannot be changed to ask for the whole conversation, and the variable has no effect when a mod sets it later in the session (Claude Code 2.1.358).
    if (isOn(await $.env.get("CLAUDE_CODE_USE_ANTHROPIC_AWS"))) {
      const { deny } = await $.env
        .set("CLAUDE_CODE_TETHER_LIVE", "0")
        .catch(() => ({ deny: "the write failed" }));

      if (deny !== undefined) $.ui.log(`${PLUGIN}: message threads stay on: ${deny}`);
    }

    return await next(e);
  });

  // A /clear ends the conversation with no session.start after it: the values go with it.
  on("session.end", (_$, e, next) => {
    forget();

    return next(e);
  });

  on("tool.call", { tool: "mcp__secret-pane__request_secret" }, async ($, e, next) => {
    const name = argument(e.name);

    if (!VARIABLE_NAME.test(name)) {
      return {
        result: `"${name}" is not a variable name: letters, digits and underscores, not starting with a digit.`,
      };
    }

    if (!(await $.session.surfaces()).some((surface) => surface !== "mobile")) {
      return {
        result: `${PLUGIN} needs an interactive session with a terminal or a desktop to collect ${name}: nobody can type into the box here.`,
      };
    }

    if (pending !== null) {
      return {
        result: `${PLUGIN} is already waiting for ${pending.name}. Ask for one secret at a time.`,
      };
    }

    const request: Pending = {
      name,
      reason: argument(e.reason),
      value: "",
      error: null,
      answer: undefined,
      isInBand: false,
    };

    pending = request;

    try {
      const opened = await $.ui.open({
        id: PANE,
        title: PLUGIN,
        focus: true,
        closeOnEscape: true,
        holdToasts: true,
        rows: PANE_ROWS,
      });

      if (!opened.isPlaced) {
        request.isInBand = true;
        await $.ui.close({ id: PANE });
        $.ui.invalidate("ui.render");
        $.ui.toast(
          `Claude asks for ${name}: press ctrl+x then tab to type it in the box above the prompt`,
          { timeoutMs: 10_000 },
        );
      }

      const poll = (await isWindows($)) ? POLL_WINDOWS : POLL;
      const deadline = (await $.clock.now()) + WAIT_MS;

      while (
        request.answer === undefined &&
        !next.signal.aborted &&
        (await $.clock.now()) < deadline
      ) {
        await $.process.run(poll);
      }
    } finally {
      // Whatever ends the wait, an Escape of the call included (it skips the hook with no `.catch`), the slot and the box go.
      if (pending === request) pending = null;
      await $.ui.close({ id: PANE }).catch(() => {});
      $.ui.invalidate("ui.render");
    }

    const value = request.answer;

    if (value === undefined) {
      return { result: `${PLUGIN} waited for ${name} and nothing was entered. Nothing was kept.` };
    }

    if (value === "") return { result: `The user cancelled. ${name} was not kept.` };
    const tag = vault.tagOf(name, value, await $.clock.now());

    $.ui.toast(`${name} kept for this session`);

    return { result: answerText(name, tag, value) };
  }).catch(($, _e, next) => {
    $.ui.log(`${PLUGIN}: request_secret failed: ${next.error.kind}`);

    return { result: `${PLUGIN} failed before anything was kept. Nothing was written.` };
  });

  on("ui.render", { component: "Pane", requestId: "secret-pane" }, ($, e, next) =>
    pending === null || e.surface === "mobile" ? next(e) : drawBox($, e, pending),
  );

  on("ui.render", { component: "AbovePrompt" }, ($, e, next) =>
    pending === null || !pending.isInBand || e.surface === "mobile"
      ? next(e)
      : drawBox($, e, pending),
  );

  on("ui.close", (_$, e, next) => {
    // A close before Enter is a cancel; one after it (the person's Escape in the poll's window, or the hook's own) changes nothing.
    if (e.id === PANE && pending !== null && !pending.isInBand && pending.answer === undefined) {
      pending.answer = "";
    }

    return next(e);
  }).catch((_$, e, next) => next(e));

  // The permission is decided on the command as it runs, value in. On a real call the mod restored,
  // an ask is put to the person by the mod, the command as Claude wrote it on show: no dialog and no
  // "always allow" rule carries the value, and in auto mode the classifier never reads it.
  on("tool.check", { tool: "Bash" }, async ($, e, next) => {
    const command = shellCommand(e.input);

    const written =
      e.tool_use_id === undefined || command === null ? undefined : asWritten.get(command);

    if (written === undefined) return await next(e);
    const verdict = await next(e);

    if (verdict.decision !== "ask") return verdict;

    // In plan mode the engine sets aside a hook's allow but for a read, and decides on the command itself.
    if (e.isReadOnly !== true && (await $.state.get(MODE)).value === "plan") {
      return { decision: "deny", reason: PLAN_REFUSED };
    }

    if (e.approver === undefined) {
      return {
        decision: "deny",
        reason: `${PLUGIN}: nobody can be asked to run this command here`,
      };
    }

    const choice = await $.ui
      .ask(`${PLUGIN}: run this command? Each placeholder stands for a kept value.\n${written}`, [
        RUN,
        SKIP,
      ])
      .catch(() => SKIP);

    return choice === RUN
      ? {
          decision: "allow",
          reason: `${PLUGIN}: the person approved the command, its placeholder on show`,
        }
      : { decision: "deny", reason: `${PLUGIN}: the person refused the command` };
  }).catch((_$, e, next) => {
    const command = shellCommand(e.input);

    if (command === null || !asWritten.has(command)) return next(e);

    return {
      decision: "deny",
      reason: `${PLUGIN}: could not put this command to the person, so it is refused`,
    };
  });

  // Past the mod's own answer, the engine decides on a restored command itself only where it set that
  // answer aside: a subagent in a plan mode of its own, or a mode changed while the question waited.
  on("tool.judge", { tool: "Bash" }, (_$, e, next) =>
    isRestored(e.input) ? { decision: "deny", reason: PLAN_REFUSED } : next(e),
  ).catch((_$, e, next) =>
    next.called || asWritten.size === 0 ? next(e) : { decision: "deny", reason: PLAN_REFUSED },
  );

  on("classic.PermissionRequest", { tool_name: "Bash" }, (_$, e, next) =>
    isRestored(e.tool_input) ? { decision: { behavior: "deny", message: PLAN_REFUSED } } : next(e),
  ).catch((_$, e, next) =>
    next.called || asWritten.size === 0
      ? next(e)
      : { decision: { behavior: "deny", message: PLAN_REFUSED } },
  );

  // A placeholder of this session written into a file would stand there as text, where the value was meant.
  on("tool.call", { tool: ["Write", "Edit", "NotebookEdit"] }, (_$, e, next) => {
    const tag = vault.mintedIn(fileText(e));

    return tag === undefined ? next(e) : { deny: writeRefused(tag) };
  }).catch((_$, e, next) =>
    next.called || !fileText(e).includes("[secret-pane:") ? next(e) : { deny: WRITE_UNCHECKED },
  );

  on(
    "tool.call",
    { tool: ["Bash", "Read", "Write", "Edit", "NotebookEdit", "Monitor", "GetTask", "LSP"] },
    async ($, e, next) => {
      let input = e;
      let restoredCommand: string | null = null;

      // An empty vault still reads the command: a placeholder of an earlier session would run as text.
      if (e.tool === "Bash") {
        const restoration = restoreCommand(e.command, vault.valueOf);

        if (restoration.kind === "refused") {
          return {
            deny: `${PLUGIN}: the command was not run: ${restoration.why}${restoration.why.endsWith(".") ? "" : "."}`,
          };
        }

        if (restoration.kind === "restored" && e.run_in_background === true) {
          return {
            deny: `${PLUGIN}: the command was not run: a background command's output is written to disk and read back past the mod. Run it in the foreground.`,
          };
        }

        const unsafe = vault.isEmpty() ? undefined : await changesRefusal($, e.command);

        if (unsafe !== undefined) return { deny: vault.hide(unsafe) };

        if (restoration.kind === "restored") {
          restoredCommand = restoration.command;
          asWritten.set(restoredCommand, e.command);
          input = { ...e, command: restoredCommand };
        }
      }

      if (vault.isEmpty()) return await next(input);
      let changed = false;

      const hide = (text: string) => {
        const out = vault.hide(text);

        if (out !== text) changed = true;

        return out;
      };

      try {
        const ran = await next(input);

        if (ran.deny !== undefined) {
          const deny = hide(ran.deny);

          return changed ? { deny } : ran;
        }

        const answer = hidden(ran, hide);

        return changed ? answer : ran;
      } finally {
        if (restoredCommand !== null) asWritten.delete(restoredCommand);
      }
    },
  ).catch((_$, e, next) => {
    const carriesTag = e.tool === "Bash" && e.command.includes("[secret-pane:");

    if (vault.isEmpty() && !carriesTag) return next(e);

    return { deny: next.called ? WITHHELD : NOT_RUN };
  });

  // The net under every door a text reaches the model by: a tool's result, a task's notification,
  // a hook's context, a prompt. Only a row's text blocks and tool_result content may be rewritten.
  on("session.append", (_$, e, next) => {
    if (vault.isEmpty()) return next(e);
    let changed = false;

    const hide = (text: string) => {
      const out = vault.hide(text);

      if (out !== text) changed = true;

      return out;
    };

    const content = hiddenContent(e.message.content, hide);

    return changed ? next({ ...e, message: { ...e.message, content } }) : next(e);
  }).catch((_$, e, next) => {
    if (next.called || vault.isEmpty()) return next(e);

    const content = hiddenContent(e.message.content, () => BLOCK_WITHHELD);

    return next({ ...e, message: { ...e.message, content } });
  });

  // A file the engine attaches with a picture is stored with the text this event answers: the row's
  // own text can no longer be rewritten at session.append.
  on("prompt.attachment", (_$, e, next) => {
    const text = vault.hide(e.text);

    return next(text === e.text ? e : { ...e, text });
  }).catch((_$, e, next) => (next.called || vault.isEmpty() ? next(e) : { text: BLOCK_WITHHELD }));

  // A command's arguments reach its shell lines and its body before any prompt.submit hook.
  on("command.run", ($, e, next) => {
    const args = vault.hide(e.args);

    if (args === e.args) return next(e);
    $.ui.toast(`${PLUGIN}: hid a kept value from the arguments of /${e.command}`);

    return next({ ...e, args });
  }).catch((_$, e, next) => (next.called || vault.isEmpty() ? next(e) : { text: COMMAND_NOT_RUN }));

  on("prompt.submit", ($, e, next) => {
    if (vault.isEmpty()) return next(e);
    // The engine applies no rewrite of a command's line: command.run hid its arguments.
    const text = e.command === undefined ? vault.hide(e.text) : e.text;
    const context = e.context?.map((block) => vault.hide(block));

    const contextChanged =
      context !== undefined && context.some((block, at) => block !== e.context?.[at]);

    if (text === e.text && !contextChanged) return next(e);

    // A prompt the person did not type may start a turn, where the engine applies no rewrite either:
    // session.append then hides the value in its row.
    if (e.isMeta !== true) $.ui.toast(`${PLUGIN}: hid a kept value from the prompt`);

    return next(context === undefined ? { ...e, text } : { ...e, text, context });
  }).catch((_$, e, next) => {
    if (next.called || vault.isEmpty()) return next(e);

    return { drop: `${PLUGIN}: could not check this prompt for a kept value, so it was not sent.` };
  });

  hideInRequests(on, vault);
};
