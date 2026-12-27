import { expect, test } from "bun:test";

import { eachCommand } from "./shell.ts";

const commands = (source: string): string[] => {
  const found: string[] = [];

  eachCommand(source, (words, folder) => {
    found.push(words.map(({ text }) => text).join("|"));

    return folder;
  });

  return found;
};

test("words lose their quotes, and a separator or a line ends a command", () => {
  expect(commands(`a "b c"'d' && e\\ f | g; h & i\nj \\\n  k 2>&1 l`)).toEqual([
    "a|b cd",
    "e f",
    "g",
    "h",
    "i",
    "j|k|2>&1|l",
  ]);
});

test("a substitution is read before the command that holds it, a group by itself", () => {
  expect(commands('a "x$(b "$(c)" `d`)" e; (f; g) h')).toEqual([
    "c",
    "d",
    "b|$|$",
    "a|x$|e",
    "f",
    "g",
    "h",
  ]);
});

test("comments and what cat prints are left out, a here-document that is run or written is not", () => {
  expect(commands("a # b\n#c\nd#e\ncat >&2 <<-'X'\ng\n\tX\nbash <<Y\nh\nY\n")).toEqual([
    "a",
    "d#e",
    "cat|>&2",
    "bash",
    "h",
  ]);
  expect(commands("cat <<\\X > f\ndon't\nX\na 'b c'")).toEqual(["cat|>|f", "dont", "a|b c"]);
  expect(commands("a << b\nc")).toEqual(["a", "c"]);
});

test("the words of an array and an expression with spaces stay in one command", () => {
  expect(commands("a=(b\nc) d; e ${{ f.g }}/h")).toEqual(["(|b", "c", "a=|d", "e|${{ f.g }}/h"]);
});

test("a quote never closed is a character, an open group ends with the text", () => {
  expect(commands(`don't a`)).toEqual(["dont|a"]);
  expect(commands('a "b')).toEqual(['a|"b']);
  expect(commands("a $(b (c")).toEqual(["b", "c", "a|$"]);
  expect(commands(") a )")).toEqual(["a"]);
});

test("a folder set in a group does not leave it", () => {
  const folders: (string | undefined)[] = [];

  eachCommand("in; (cd x; y); z", (words, folder) => {
    folders.push(folder);

    return words[0]?.text === "cd" ? words[1]?.text : folder;
  });

  expect(folders).toEqual([undefined, undefined, "x", undefined]);
});
