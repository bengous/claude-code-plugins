/** The commands of a shell text, near enough to know which file each one starts and which it only names. */

/** One word of a command, its quotes and backslashes removed, and where it begins in the text. A `$` stands for a `$(…)`. */
export type Word = { readonly text: string; readonly at: number };

/** Called at the end of each command with the folder a `cd` before it set; returns the folder after it. */
type OnCommand = (words: readonly Word[], folder: string | undefined) => string | undefined;

type Frame = {
  /** The character that ends it; empty for the text itself. */
  readonly close: string;
  words: Word[];
  word: { text: string; at: number } | undefined;
  quoted: boolean;
  folder: string | undefined;
};

const CONTINUED = /\\[ \t\r]*\n/uy;

/** An expression of a workflow holds spaces, and stays one word. */
const EXPRESSION = /\$\{\{[^}\n]{0,300}\}\}/uy;

const HEREDOC = /<<-?[ \t]*(?:\\|(["']))?([^\s"'\\;&|<>()]+)\1/uy;

const matchAt = (pattern: RegExp, text: string, index: number): RegExpExecArray | null => {
  pattern.lastIndex = index;

  return pattern.exec(text);
};

const open = (close: string, folder: string | undefined): Frame => ({
  close,
  words: [],
  word: undefined,
  quoted: false,
  folder,
});

/** Whether a command shows its here-document, where any other runs it or writes it to a file. */
const isPrinted = (words: readonly Word[]): boolean =>
  words[0]?.text === "cat" && !words.some(({ text }) => /^>(?!&)/u.test(text));

/** Where the line that ends a here-document begins and ends, or undefined without one. */
function heredocEnd(source: string, start: number, mark: string): [number, number] | undefined {
  let begins = start;

  while (begins < source.length) {
    const newline = source.indexOf("\n", begins);
    const ends = newline === -1 ? source.length : newline;

    if (source.slice(begins, ends).trim() === mark) return [begins, ends];

    begins = ends + 1;
  }

  return undefined;
}

/**
 * Reads the commands of `source` in order, those of a `$(…)` before the command that holds it. A
 * comment, and the text `cat` prints from a here-document, give none.
 */
export function eachCommand(source: string, onCommand: OnCommand): void {
  const lastDouble = source.lastIndexOf('"');
  const stack: Frame[] = [];
  let frame = open("", undefined);
  let index = 0;
  let heredoc: { readonly mark: string; readonly words: readonly Word[] } | undefined;

  const append = (text: string, at: number): void => {
    frame.word ??= { text: "", at };
    frame.word.text += text;
  };

  const endWord = (): void => {
    if (frame.word !== undefined) frame.words.push(frame.word);
    frame.word = undefined;
  };

  const endCommand = (): void => {
    endWord();

    if (frame.words.length > 0) frame.folder = onCommand(frame.words, frame.folder);
    frame.words = [];
  };

  const enter = (close: string): void => {
    stack.push(frame);
    frame = open(close, frame.folder);
  };

  const leave = (): void => {
    endCommand();
    frame = stack.pop() ?? frame;
  };

  while (index < source.length) {
    const char = source.charAt(index);
    const at = index;

    const whole = matchAt(CONTINUED, source, index)?.[0] ?? matchAt(EXPRESSION, source, index)?.[0];

    const heredocAt = char === "<" && !frame.quoted ? matchAt(HEREDOC, source, index) : null;

    index += whole?.length ?? 1;

    if (whole !== undefined) {
      if (char === "$") append(whole, at);
      else if (!frame.quoted) endWord();
    } else if (char === "\\") {
      append(source.charAt(index), at);
      index += 1;
    } else if (char === "`" && frame.close === "`" && !frame.quoted) {
      leave();
    } else if (char === "`" || (char === "$" && source.charAt(index) === "(")) {
      append("$", at);
      index += char === "$" ? 1 : 0;
      enter(char === "$" ? ")" : "`");
    } else if (char === '"' && (frame.quoted || at < lastDouble)) {
      append("", at);
      frame.quoted = !frame.quoted;
    } else if (frame.quoted) {
      append(char, at);
    } else if (char === "'") {
      const end = source.indexOf("'", index);

      append(end === -1 ? "" : source.slice(index, end), at);
      index = end === -1 ? index : end + 1;
    } else if (char === "(") {
      // The words of an array, `a=(…)`, are no command: its bracket is the first of them.
      const array = frame.word?.text.endsWith("=") === true;

      if (!array) endCommand();

      enter(")");

      if (array) frame.words.push({ text: "(", at });
    } else if (char === ")") {
      if (frame.close === ")") leave();
      else endCommand();
    } else if (char === "#" && frame.word === undefined) {
      const end = source.indexOf("\n", index);

      index = end === -1 ? source.length : end;
    } else if (heredocAt !== null) {
      endWord();
      heredoc = { mark: heredocAt[2] ?? "", words: frame.words };
      index = at + heredocAt[0].length;
    } else if (char === "\n") {
      endCommand();

      const start = index;
      const end = heredoc === undefined ? undefined : heredocEnd(source, start, heredoc.mark);

      if (heredoc !== undefined && end !== undefined) {
        // Read apart: an apostrophe in it closes no quote after it.
        if (!isPrinted(heredoc.words))
          eachCommand(source.slice(start, end[0]), (words, folder) =>
            onCommand(
              words.map(({ text, at: inBody }) => ({ text, at: inBody + start })),
              folder,
            ),
          );
        index = end[1];
      }

      heredoc = undefined;
    } else if (char === "&" && (source.charAt(index) === ">" || source.charAt(at - 1) === ">")) {
      append(char, at);
    } else if (";|&".includes(char)) {
      endCommand();
    } else if (/\s/u.test(char)) {
      endWord();
    } else {
      append(char, at);
    }
  }

  while (stack.length > 0) leave();
  endCommand();
}
