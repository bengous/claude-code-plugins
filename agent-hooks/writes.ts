import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import type { DirtyTree } from "./checkout.ts";
import { parseRecordLine, stringField } from "./core/util/json.ts";
import { isErrno, messageOf } from "./lib/platform/pure.ts";
import { stateDir, writesPath, writesSuffix } from "./state.ts";

/** What says a session wrote a file: an Edit or a Write names it, or Claude Code lists it for a Bash command. */
export type Source = "bash" | "tool";

export type Write = {
  /** Relative to the checkout, as `node:path` spells it. */
  readonly file: string;
  /** Of the content the write leaves, or null when it is not known: it then matches nothing on disk. */
  readonly hash: string | null;
};

type Written = {
  readonly hash: string | null;
  /** An Edit or a Write of the session had named the file by then. */
  readonly named: boolean;
};

/** Each file a session wrote to its writes there, the first one first. */
type Log = ReadonlyMap<string, readonly Written[]>;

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

/** Null for a log that does not read whole. */
function readLog(file: string): Log | null {
  const writes = new Map<string, Written[]>();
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

    const inFile = writes.get(name) ?? [];
    const named = source === "tool" || inFile.at(-1)?.named === true;
    inFile.push({ hash: stringField(record, "hash") ?? null, named });
    writes.set(name, inFile);
  }

  return writes;
}

/**
 * How well a session is known to have written a file: 0 not at all, 1 perhaps, 2 surely. The list Claude Code gives
 * for a Bash command can hold a file another process changed meanwhile: it proves a write, unless a session that had
 * named the file is recorded leaving that content too (`byNamed`).
 */
function evidenceOf(writes: readonly Written[], byNamed: ReadonlySet<string | null>): number {
  if (writes.length === 0) {
    return 0;
  }

  return writes.some(({ hash, named }) => named || !byNamed.has(hash)) ? 2 : 1;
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

  const logs = logsOf(checkout)
    .filter((file) => file !== ownPath)
    .flatMap((file) => readLog(file) ?? []);

  return files.filter((file) => {
    const writes = own.get(file) ?? [];
    const others = logs.map((log) => log.get(file) ?? []);

    const byNamed = new Set(
      [writes, ...others].flat().flatMap(({ hash, named }) => (named ? [hash] : [])),
    );

    return !others.some(
      (theirs) =>
        theirs.at(-1)?.hash === tree.get(file) &&
        evidenceOf(theirs, byNamed) > evidenceOf(writes, byNamed),
    );
  });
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
      own?.get(file)?.at(-1)?.hash === before.get(file)
        ? [{ file, hash: after.get(file) ?? null }]
        : [],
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
