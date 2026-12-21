import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import type { DirtyTree } from "./checkout.ts";
import { parseRecordLine, stringField } from "./core/util/json.ts";
import { isErrno, messageOf } from "./lib/platform/pure.ts";
import { stateDir, writesPath, writesSuffix } from "./state.ts";

/**
 * How well a session is known to have written a file. Edit and Write name theirs; the list Claude Code gives for a
 * Bash command can hold a file another process changed meanwhile.
 */
const EVIDENCE = { bash: 1, tool: 2 } as const;

export type Source = keyof typeof EVIDENCE;

export type Write = {
  /** Relative to the checkout, as `node:path` spells it. */
  readonly file: string;
  /** Of the content the write leaves, or null when it is not known: it then matches nothing on disk. */
  readonly hash: string | null;
};

type Written = { readonly hash: string | null; readonly evidence: number };

/** Adds the writes to the session's log of this checkout, its subagents' included; one append, so none is lost. */
export function recordWrites(
  session: string,
  checkout: string,
  source: Source,
  writes: readonly Write[],
): void {
  if (writes.length === 0) {
    return;
  }

  // Named as git names it, with `/` on every system: the dirty tree they are matched to is git's.
  const lines = writes.map(
    ({ file, hash }) =>
      `${JSON.stringify({ file: file.replaceAll(path.sep, "/"), hash, source })}\n`,
  );

  try {
    mkdirSync(stateDir(), { recursive: true });
    appendFileSync(writesPath(session, checkout), lines.join(""));
  } catch (error) {
    console.error(`agent-hooks: writes not recorded: ${messageOf(error)}`);
  }
}

/** The last write of each file in a log, with the best evidence of any; null for a log that does not read whole. */
function readLog(file: string): ReadonlyMap<string, Written> | null {
  const writes = new Map<string, Written>();
  let text: string;

  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return isErrno(error, "ENOENT") ? writes : null;
  }

  for (const line of text.split("\n").filter((entry) => entry !== "")) {
    const record = parseRecordLine(line);
    const name = record === null ? undefined : stringField(record, "file");
    const source = record === null ? undefined : stringField(record, "source");

    if (record === null || name === undefined || (source !== "bash" && source !== "tool")) {
      return null;
    }

    writes.set(name, {
      hash: stringField(record, "hash") ?? null,
      evidence: Math.max(EVIDENCE[source], writes.get(name)?.evidence ?? 0),
    });
  }

  return writes;
}

/**
 * `files` without those another session answers for: it left the very content on disk, on better evidence than this
 * session has of ever writing the file. Anything less keeps the file: no log, one that does not read, a content
 * changed since, or equal evidence.
 */
export function withoutOthersFiles(
  files: readonly string[],
  tree: DirtyTree,
  session: string,
  checkout: string,
): string[] {
  const ownPath = writesPath(session, checkout);
  const own = readLog(ownPath);

  if (own === null) {
    return [...files];
  }

  const others = logsOf(checkout)
    .filter((file) => file !== ownPath)
    .flatMap((file) => readLog(file) ?? []);

  return files.filter(
    (file) =>
      !others.some((log) => {
        const written = log.get(file);

        return (
          written !== undefined &&
          written.hash === tree.get(file) &&
          written.evidence > (own.get(file)?.evidence ?? 0)
        );
      }),
  );
}

/** Keeps the session's word on the files its Stop fixers rewrote, those that still held what it had left. */
export function recordFixed(
  session: string,
  checkout: string,
  fixed: readonly string[],
  before: DirtyTree,
  after: DirtyTree,
): void {
  const own = readLog(writesPath(session, checkout));

  recordWrites(
    session,
    checkout,
    "bash",
    fixed.flatMap((file) =>
      own?.get(file)?.hash === before.get(file) ? [{ file, hash: after.get(file) ?? null }] : [],
    ),
  );
}

function logsOf(checkout: string): string[] {
  try {
    return readdirSync(stateDir())
      .filter((name) => name.endsWith(writesSuffix(checkout)))
      .map((name) => path.join(stateDir(), name));
  } catch {
    return [];
  }
}
