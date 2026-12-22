/**
 * Before a git or gh command that may commit or publish, the changes it could
 * carry are read for a kept value: the lines the index and the working tree
 * add, and every untracked file not ignored. The values never leave the mod:
 * git prints the changes, and the mod searches them.
 */

import { messageOf } from "../lib/platform/pure.ts";
import { type Invocation, invocations, isLocal, parseInvocation, type Program } from "./shell.ts";

/** The shortest line of a value searched for: shorter lines would match ordinary text. */
const MIN_NEEDLE_LENGTH = 8;

/** More untracked files than this and the scan gives up: reading them all would hold the command too long. */
export const MAX_UNTRACKED = 1000;

/** The global options of git that decide which repository and working tree a command acts on. */
const PLACE_OPTIONS = new Set(["-C", "--git-dir", "--work-tree"]);

/** The variables that set the same, as `GIT_DIR=... git commit` writes them. */
const PLACE_VARIABLES = new Map([
  ["GIT_DIR", "--git-dir"],
  ["GIT_WORK_TREE", "--work-tree"],
]);

const DIFF_FLAGS = [
  "-U0",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

/**
 * Settings every git of the scan runs with, whatever the repository says: no
 * fsmonitor program, file names as they are, a diff of the whole tree from a
 * subdirectory. `-c diff.relative=false` and not `--no-relative`: a git older
 * than the option ignores an unknown setting, where it refuses the flag.
 */
const SETTINGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotePath=false",
  "-c",
  "diff.relative=false",
];

export type RunResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly isStdoutTruncated: boolean;
};

/** What a scan needs from the machine; the hooks module builds it from `$`, which cannot cross an import. */
export type Host = {
  /** Runs a command in `cwd`; absent, in the session's working directory, which follows Claude's `cd`. */
  readonly run: (argv: readonly string[], cwd: string | undefined) => Promise<RunResult>;
  /** A file's text, or null for what a read cannot take whole: no regular file, or one over 4 MiB. */
  readonly read: (path: string) => Promise<string | null>;
  /** Whether a path is there, relative to the session's directory or absolute. */
  readonly exists: (path: string) => Promise<boolean>;
};

export type ScanTarget =
  | {
      readonly kind: "place";
      readonly program: Program;
      /** The command as a person names it, `git commit`, `gh pr`. */
      readonly label: string;
      /** Where the command runs, relative to the session's directory or absolute; none, that directory. */
      readonly dir: string | undefined;
      /** The `-C`, `--git-dir` and `--work-tree` the command gives git, handed to every git the scan runs. */
      readonly options: readonly string[];
      /** The files the command is handed to read and send: gh's arguments, git's message file, a file a substitution prints. */
      readonly files: readonly string[];
    }
  | { readonly kind: "unknown"; readonly label: string; readonly spelling: string };

/** Where a kept value was found: a change git holds, a file git would add, a file the command is handed. */
export type Found = {
  readonly path: string;
  readonly where: "tracked" | "untracked" | "handed";
};

export type Scan =
  | { readonly kind: "clean" }
  | { readonly kind: "found"; readonly files: readonly Found[] }
  | { readonly kind: "failed"; readonly why: string };

/** A path as the shell would expand its leading `~`, or nothing where the mod cannot tell what it names. */
function expanded(path: string, home: string | undefined): string | undefined {
  const prefix = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u.exec(path)?.[0];

  if (prefix !== undefined)
    return home === undefined ? undefined : expanded(home + path.slice(prefix.length), undefined);

  if (path === "-" || /[$`]/u.test(path)) return undefined;

  return path.startsWith("~") ? undefined : path;
}

/** Led by `/`, or by a drive of Windows. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/u;

function joined(dir: string | undefined, path: string): string {
  return dir === undefined || ABSOLUTE.test(path) ? path : `${dir}/${path}`;
}

/** Each argument of a gh command that may name a file it reads: `@file`, `name=@file` and `--option=file` included. */
function ghPaths(args: readonly string[]): readonly string[] {
  return args.flatMap((arg) => {
    const value = arg.startsWith("--") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;

    const path = value.includes("=@")
      ? value.slice(value.indexOf("=@") + 2)
      : value.replace(/^@/u, "");

    return path === "" || path.startsWith("-") || /\$\(|`/u.test(path) ? [] : [path];
  });
}

/** The file a git command reads its message from: `-F file`, `-Ffile`, `--file file`, `--file=file`; `-` is its standard input. */
function gitPaths(rest: readonly string[]): readonly string[] {
  return rest.flatMap((word, at) => {
    const next = rest[at + 1];

    if ((word === "-F" || word === "--file") && next !== undefined)
      return next === "-" ? [] : [next];

    if (word.startsWith("--file="))
      return word === "--file=-" ? [] : [word.slice("--file=".length)];

    return /^-F[^-]/u.test(word) ? [word.slice(2)] : [];
  });
}

/** The file a command substitution in an argument prints: `"$(cat body.md)"`, `"$(< body.md)"`. */
const SUBSTITUTED_FILE = /\$\(\s*(?:cat\s+|<\s*)((?:'[^']*'|"[^"]*"|[^\s)'"<])+)\s*\)/gu;

function substitutedPaths(args: readonly string[]): readonly string[] {
  return args.flatMap((arg) =>
    [...arg.matchAll(SUBSTITUTED_FILE)].map((match) => (match[1] ?? "").replaceAll(/['"]/gu, "")),
  );
}

function targetOf(
  program: Program,
  { before, args, inputs, cds }: Invocation,
  home: string | undefined,
): ScanTarget {
  const { options, subcommand, rest } = parseInvocation(program, args);
  const label = subcommand === undefined ? program : `${program} ${subcommand}`;
  let dir: string | undefined;

  for (const cd of cds) {
    const path = expanded(cd, home);

    if (path === undefined) return { kind: "unknown", label, spelling: `cd ${cd}` };
    dir = joined(dir, path);
  }

  // The variables git reads for its place, in front of the command, come before the options that override them.
  const assigned = before.flatMap((word) => {
    const [name = "", ...value] = word.split("=");
    const option = PLACE_VARIABLES.get(name);

    return option === undefined || value.length === 0
      ? []
      : [{ name: option, value: value.join("=") }];
  });

  const place: string[] = [];

  for (const { name, value } of program === "git" ? [...assigned, ...options] : []) {
    if (!PLACE_OPTIONS.has(name)) continue;
    const path = value === undefined ? undefined : expanded(value, home);

    if (path === undefined) return { kind: "unknown", label, spelling: `${name} ${value ?? ""}` };
    place.push(name, path);
  }

  const files: string[] = [];
  // git reads a relative file from where its `-C` puts it.
  let base = dir;

  for (let at = 0; at + 1 < place.length; at += 2)
    if (place[at] === "-C") base = joined(base, place[at + 1] ?? "");

  // `gh gist create .env`: the word after gh's subcommand names its action, its words may name files.
  for (const path of program === "gh" ? ghPaths(rest.slice(1)) : []) {
    const resolved = expanded(path, home);

    if (resolved !== undefined) files.push(joined(dir, resolved));
  }

  // These name a file for certain: one the mod cannot tell is a place it cannot check.
  const named = [
    ...(program === "git" ? gitPaths(rest) : []).map((path) => ({ path, from: base })),
    ...substitutedPaths(rest).map((path) => ({ path, from: program === "git" ? base : dir })),
    ...inputs.map((path) => ({ path, from: dir })),
  ];

  for (const { path, from } of named) {
    const resolved = expanded(path, home);

    if (resolved === undefined) return { kind: "unknown", label, spelling: path };

    if (!resolved.startsWith("/dev/")) files.push(joined(from, resolved));
  }

  return { kind: "place", program, label, dir, options: place, files };
}

/**
 * Each place a git or gh command of the command may commit or publish from:
 * a git subcommand outside the local ones, any gh subcommand but gh secret,
 * the first one named for a place. A git or gh with no subcommand prints its
 * help, and one run over ssh runs on another machine: neither gives one.
 */
export function scanTargets(command: string, home: string | undefined): readonly ScanTarget[] {
  const targets = new Map<string, ScanTarget>();

  for (const program of ["git", "gh"] as const) {
    for (const call of invocations(command, program)) {
      if (call.isRemote || isLocal(program, call.args)) continue;
      const target = targetOf(program, call, home);

      const key = JSON.stringify(
        target.kind === "place"
          ? [target.program, target.dir, target.options, target.files]
          : target,
      );

      if (!targets.has(key)) targets.set(key, target);
    }
  }

  return [...targets.values()];
}

/**
 * The targets with each path from `/` in the spelling git and the file system of Windows read: `C:/x`
 * for the `/c/x` of Git Bash. Git for Windows ships the tool that translates, `cygpath`, and its own
 * shell, the one an alias runs in, finds it. A path it gives no answer for leaves the target unknown.
 */
export async function inWindowsSpelling(
  host: Host,
  targets: readonly ScanTarget[],
): Promise<readonly ScanTarget[]> {
  const pathsOf = (target: ScanTarget): readonly string[] =>
    target.kind === "unknown"
      ? []
      : // A gh argument may be a text of several lines, which names no file.
        [target.dir ?? "", ...target.options, ...target.files].filter((path) =>
          /^\/[^\r\n]*$/u.test(path),
        );

  const paths = [...new Set(targets.flatMap((target) => pathsOf(target)))];

  if (paths.length === 0) return targets;

  const answer = await host
    .run(["git", "-c", "alias.spelled=!cygpath", "spelled", "-m", ...paths], undefined)
    .catch(() => null);

  const lines = answer?.exitCode === 0 ? answer.stdout.trimEnd().split(/\r?\n/u) : [];

  const spelled = new Map(
    lines.length === paths.length ? paths.map((path, at) => [path, lines[at]]) : [],
  );

  const to = (path: string): string => spelled.get(path) ?? path;

  return targets.map((target) => {
    const lost = pathsOf(target).find((path) => !spelled.get(path));

    if (lost !== undefined) return { kind: "unknown", label: target.label, spelling: lost };

    if (target.kind === "unknown") return target;

    return {
      ...target,
      dir: target.dir === undefined ? undefined : to(target.dir),
      options: target.options.map(to),
      files: target.files.map(to),
    };
  });
}

/** What the scan looks for: each value's longest line, so a value spread over lines is found in a diff that splits it. */
export function needlesOf(values: readonly string[]): readonly string[] {
  return values.flatMap((value) => {
    const longest = value
      .split(/\r?\n/u)
      .reduce((best, line) => (line.length > best.length ? line : best), "");

    return longest.length >= MIN_NEEDLE_LENGTH ? [longest] : [];
  });
}

/** The path of a `+++` header line, quotes git puts around an unusual name kept off. */
/** The bytes git writes as a letter after a backslash in a quoted file name. */
const NAMED_ESCAPES = new Map([
  ["t", 9],
  ["n", 10],
  ['"', 34],
  ["\\", 92],
]);

/** git's C quoting of an unusual file name undone: `\"`, `\\`, `\t`, `\n` and octal bytes. */
function unquoted(quoted: string): string {
  const bytes: number[] = [];

  for (let at = 0; at < quoted.length; at += 1) {
    const char = quoted[at] ?? "";
    const octal = /^[0-7]{3}/u.exec(quoted.slice(at + 1))?.[0];

    if (char === "\\" && octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      at += octal.length;
    } else if (char === "\\" && NAMED_ESCAPES.has(quoted[at + 1] ?? "")) {
      bytes.push(NAMED_ESCAPES.get(quoted[at + 1] ?? "") ?? 0);
      at += 1;
    } else {
      bytes.push(...new TextEncoder().encode(char));
    }
  }

  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The path of a `+++` header line: git's quotes undone, and the tab it puts after a name holding a space dropped. */
function headerPath(line: string): string {
  const path = line.slice("+++ ".length).replace(/\t$/u, "");
  const bare = path.startsWith('"') && path.endsWith('"') ? unquoted(path.slice(1, -1)) : path;

  return bare.startsWith("b/") ? bare.slice("b/".length) : bare;
}

/** The files whose added lines hold a needle, read off a `-U0` diff. */
export function addedHits(diff: string, needles: readonly string[]): readonly string[] {
  const hits = new Set<string>();
  let path: string | undefined;
  let isInHunk = false;

  for (const line of diff.split("\n")) {
    if (line.startsWith("diff ")) {
      path = undefined;
      isInHunk = false;
    } else if (!isInHunk && line.startsWith("+++ ")) {
      path = headerPath(line);
    } else if (line.startsWith("@@")) {
      isInHunk = true;
    } else if (
      isInHunk &&
      path !== undefined &&
      line.startsWith("+") &&
      needles.some((needle) => line.includes(needle))
    ) {
      hits.add(path);
    }
  }

  return [...hits];
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** git's word for a place that is no repository at all. */
const OUTSIDE = /not a git repository/u;

type Ran =
  | { readonly kind: "ran"; readonly stdout: string }
  | { readonly kind: "failed"; readonly why: string; readonly isOutside: boolean };

type Hits =
  | { readonly kind: "read"; readonly files: readonly Found[] }
  | { readonly kind: "failed"; readonly why: string; readonly isOutside: boolean };

/** The changes of the repository at `target`, read for a needle: the lines the index and the working tree add, the untracked files. */
async function repositoryHits(
  host: Host,
  target: Extract<ScanTarget, { kind: "place" }>,
  needles: readonly string[],
): Promise<Hits> {
  const where = target.dir ?? "the working directory";

  if (target.dir !== undefined) {
    let isThere: boolean;

    try {
      isThere = await host.exists(target.dir);
    } catch (error) {
      const message = messageOf(error);

      return {
        kind: "failed",
        why: `${target.dir} could not be looked up: ${message}`,
        isOutside: false,
      };
    }

    if (!isThere) {
      return {
        kind: "failed",
        why: `${target.dir} does not exist yet: run the command that makes it in a Bash call of its own first`,
        isOutside: false,
      };
    }
  }

  const git = async (args: readonly string[]): Promise<Ran> => {
    const shown = `git ${args.join(" ")}`;
    let ran: RunResult;

    // FIXME: a repository's own clean filter (`filter.<driver>.clean` in its .git/config) runs on `git diff`,
    // before the person is asked about the command; git has no setting that turns every filter off.
    try {
      ran = await host.run(["git", ...SETTINGS, ...target.options, ...args], target.dir);
    } catch (error) {
      const message = messageOf(error);

      return {
        kind: "failed",
        why: `${shown} did not run in ${where}: ${message}`,
        isOutside: false,
      };
    }

    if (ran.exitCode !== 0) {
      return {
        kind: "failed",
        why: `${shown} exited ${ran.exitCode} in ${where}: ${firstLine(ran.stderr)}`,
        isOutside: OUTSIDE.test(ran.stderr),
      };
    }

    return ran.isStdoutTruncated
      ? {
          kind: "failed",
          why: `${shown} printed more than the 4 MiB the check reads`,
          isOutside: false,
        }
      : { kind: "ran", stdout: ran.stdout };
  };

  const root = await git(["rev-parse", "--show-toplevel"]);

  if (root.kind === "failed") return root;
  const staged = await git(["diff", "--cached", ...DIFF_FLAGS]);

  if (staged.kind === "failed") return staged;
  const unstaged = await git(["diff", ...DIFF_FLAGS]);

  if (unstaged.kind === "failed") return unstaged;

  const listed = await git([
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--full-name",
    ":/",
  ]);

  if (listed.kind === "failed") return listed;
  const untracked = listed.stdout.split("\0").filter((path) => path !== "");

  if (untracked.length > MAX_UNTRACKED) {
    return {
      kind: "failed",
      why: `${untracked.length} untracked files, more than the ${MAX_UNTRACKED} the check reads: add what is never committed to .gitignore`,
      isOutside: false,
    };
  }

  const files: Found[] = [
    ...addedHits(staged.stdout, needles),
    ...addedHits(unstaged.stdout, needles),
  ].map((path) => ({ path, where: "tracked" }));

  const top = root.stdout.trim();

  for (const path of untracked) {
    let text: string | null;

    try {
      text = await host.read(`${top}/${path}`);
    } catch (error) {
      const message = messageOf(error);

      return { kind: "failed", why: `${path} could not be read: ${message}`, isOutside: false };
    }

    if (text !== null && needles.some((needle) => text.includes(needle)))
      files.push({ path, where: "untracked" });
  }

  return { kind: "read", files };
}

/**
 * What a command at `target` could carry, read for a needle: the files a gh
 * command is handed, and the changes of the repository. Failed whenever the
 * changes could not all be read, but for gh outside any repository, which
 * carries none.
 */
export async function scanChanges(
  host: Host,
  target: Extract<ScanTarget, { kind: "place" }>,
  needles: readonly string[],
): Promise<Scan> {
  if (needles.length === 0) return { kind: "clean" };
  const files = new Map<string, Found>();

  for (const path of target.files) {
    let text: string | null;

    // Most of a gh command's words are no path: one that names nothing is no file gh sends.
    try {
      text = (await host.exists(path)) ? await host.read(path) : null;
    } catch (error) {
      const message = messageOf(error);

      return { kind: "failed", why: `${path} could not be read: ${message}` };
    }

    if (text !== null && needles.some((needle) => text.includes(needle)))
      files.set(path, { path, where: "handed" });
  }

  const hits = await repositoryHits(host, target, needles);

  if (hits.kind === "failed" && !(target.program === "gh" && hits.isOutside))
    return { kind: "failed", why: hits.why };

  for (const found of hits.kind === "read" ? hits.files : []) files.set(found.path, found);

  return files.size === 0 ? { kind: "clean" } : { kind: "found", files: [...files.values()] };
}
