/** Where a command prints, and the colours of its lines: the same escape codes on a terminal or not. */

export const RED = "\u001B[0;31m";

export const GREEN = "\u001B[0;32m";

export const YELLOW = "\u001B[1;33m";

export const BLUE = "\u001B[0;34m";

export const CYAN = "\u001B[0;36m";

export const GRAY = "\u001B[0;90m";

const NC = "\u001B[0m";

export function paint(color: string, text: string): string {
  return `${color}${text}${NC}`;
}

/** A command's two streams: each call prints one line; `raw` prints text as it is. */
export type Output = {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly raw: (text: string) => void;
};

export const CONSOLE: Output = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
  raw: (text) => {
    process.stdout.write(text);
  },
};

/** For a command run inside another whose output it must not show. */
export const SILENT: Output = {
  out: () => {},
  err: () => {},
  raw: () => {},
};

/** Ends the command with `code`, its message already printed. */
export class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}
