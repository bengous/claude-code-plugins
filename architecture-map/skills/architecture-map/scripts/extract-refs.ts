#!/usr/bin/env bun
/**
 * Add to a graph the links no import shows. A workflow, a hook setting, a package script, a Makefile or
 * a shell script starts a file (`run`); GitHub starts a workflow when another ends (`wake`); a file holds the
 * path of another, to read it or hand it on (`name`). Each link carries the line that shows it. A path
 * in a comment or in a message a command prints gives none.
 */

import { readFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { parseArgs } from "node:util";

import { writeAtomic } from "../../../lib/platform/fs.ts";
import { blankComments } from "./extract-js.ts";
import { lineAt, lineCount, listFiles } from "./files.ts";
import type { Graph, Link } from "./map.ts";
import { eachCommand } from "./shell.ts";
import type { Word } from "./shell.ts";

const HELP = `extract-refs.ts ROOT --graph graph.json --out graph.json [--exclude GLOB]... [--no-git]

Reads the workflows, the shell scripts, the YAML, JSON, TOML and INI files, the Makefiles and Dockerfiles
under ROOT, and the strings of the graph's JS and TS files. Adds to the graph every workflow and shell
script, and each other of these files a link reaches or leaves. The module "python -m" starts is looked
for as a path is, from the folder of the file that starts it, then from each folder above, and last in the
folders extract-python.ts was given with --path.

  --graph     the graph extract-js.ts or extract-python.ts wrote for the same ROOT
  --exclude   glob of paths to leave out; repeatable
  --no-git    walk the directory instead of asking git for tracked files`;

type Json = string | number | boolean | null | readonly Json[] | JsonObject;

type JsonObject = { readonly [key: string]: Json };

const SHELL = /\.(?:sh|bash)$/u;

const YAML = /\.ya?ml$/u;

const JSON_FILE = /\.jsonc?$/u;

const TOML = /\.toml$/u;

const SETTINGS = /\.(?:toml|ini|cfg)$/u;

const RECIPES = /\.mk$|(?:^|\/)(?:[Mm]akefile|GNUmakefile|[Jj]ustfile)$/u;

/** Files read line by line: each line holds one command, a key and its value, or nothing to read. */
const LINES = new RegExp(
  `${SETTINGS.source}|${RECIPES.source}|${/(?:^|\/)(?:Dockerfile|Procfile)$/u.source}`,
  "u",
);

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

const PROMPT = /^\.claude\/(?:commands\/[\w-]+|skills\/[\w-]+\/SKILL)\.md$/u;

const SCRIPT = /\.[cm]?[jt]sx?$/u;

/** The keys whose text runs something, in a CI job, a hook setting, an MCP server, a package or a container. */
const RUN_KEYS: ReadonlySet<string> = new Set([
  "run",
  "command",
  "commands",
  "cmd",
  "args",
  "script",
  "scripts",
  "tasks",
  "entry",
  "entrypoint",
  "uses",
  "prompt",
]);

/** The keys whose list is one command, word by word. */
const WORD_KEYS: ReadonlySet<string> = new Set(["command", "cmd", "args", "entry", "entrypoint"]);

const SETTING = /^\s*([\w.-]+)\s*=/u;

/** What starts the file named after it. */
const RUNNER =
  /^(?:.*\/)?(?:bunx?|node|tsx|ts-node|deno|npx|python[\d.]*|uv|bash|sh|zsh|source|\.|exec|env|sudo|time|timeout|nohup|command|xargs|shell)$/u;

/** What may stand between a runner and its file: a subcommand, an assignment, a duration. */
const BETWEEN = /^(?:run|x|exec|test|\w+=.*|\d+\w?)$/u;

/** What may stand before a command: a keyword, a Dockerfile instruction, an assignment, a recipe's prefix. */
const BEFORE =
  /^(?:[!{@+-]|if|then|elif|else|do|while|until|RUN|CMD|ENTRYPOINT|HEALTHCHECK|\w+=(?!$).*)$/u;

const PRINTS = /^(?:echo|printf)$/u;

/** What runs the module named after its `-m`. */
const PYTHON = /^(?:.*\/)?(?:python[\d.]*|uv)$/u;

/** The installed modules that run the one named after a `-m` of their own; that of pytest is a marker. */
const WRAPPERS = /^(?:coverage|cProfile|profile|pdb|debugpy)$/u;

const MODULE_OPTION = /^(?:-\w*m|--module)$/u;

const MODULE = /^\w[\w-]*(?:\.\w[\w-]*)*$/u;

/** Files a runner reads and never starts. */
const DATA = /\.(?:jsonc?|ya?ml|toml|ini|cfg|env|lock|md|txt|css|html)$/u;

const CALLED = /^\.github\/workflows\/[^/]+\.ya?ml$|(?:^|\/)action\.ya?ml$/u;

const PATH = /(?<![\w@.-])\.{0,2}[\w.-]*(?:\/[\w.-]+)+/gu;

const FILE = /^(?:\.{0,2}[\w.-]*(?:\/[\w.-]+)+|[\w-][\w.-]*\.\w+)$/u;

const VARIABLE = /\$(?:\{\{[^}]{0,300}\}\}|\{?\w+\}?)?(?=\/)/gu;

const WHOLE = /["']((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+\.\w+)["']/gu;

const PART = String.raw`(?:import\.meta\.dir(?:name)?|__dirname|["'][\w./-]+["'])`;

const JOINED = new RegExp(String.raw`\bjoin\(\s*(${PART}(?:\s*,\s*${PART})*)[\s,]*\)`, "gu");

/** What stands before a string that is a module's name. */
const IMPORTED = /(?:from|import|require)\s*\(?\s*$/u;

const uncommented = (line: string): string => line.replace(/^\s*#.*$/u, "");

/* oxlint-disable anti-slop/no-runtime-typeof -- a config is an open input, read here and nowhere else: these three functions narrow it. */
const isText = (value: Json | undefined): value is string => typeof value === "string";

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/* oxlint-enable anti-slop/no-runtime-typeof */

const isList = (value: Json | undefined): value is readonly Json[] => Array.isArray(value);

const listed = (value: Json | undefined): readonly Json[] => (isList(value) ? value : []);

/** A text that holds commands. `starts` when a path that opens one starts a file: not so in a prompt. */
type Block = { readonly text: string; readonly starts: boolean };

/** The words of a list as one command line. */
const asLine = (value: Json | undefined): string =>
  isText(value)
    ? value
    : listed(value)
        .flatMap((word) => (isText(word) ? [word] : []))
        .map((word) => (/^[\w./:=@-]+$/u.test(word) ? word : `'${word.replaceAll("'", "")}'`))
        .join(" ");

/** Every text that runs something in a parsed config, at any depth; `key` holds the value, when it runs. */
export function runTexts(value: Json, key?: string): Block[] {
  if (isText(value)) return key === undefined ? [] : [{ text: value, starts: key !== "prompt" }];

  if (isObject(value)) {
    const { command, args, ...rest } = value;
    const split = command !== undefined && args !== undefined;

    const line = split ? [{ text: `${asLine(command)} ${asLine(args)}`, starts: true }] : [];

    return [
      ...line,
      ...Object.entries(split ? rest : value).flatMap(([name, item]) =>
        runTexts(item, RUN_KEYS.has(name) ? name : isText(item) ? key : undefined),
      ),
    ];
  }

  if (key !== undefined && WORD_KEYS.has(key)) return [{ text: asLine(value), starts: true }];

  return listed(value).flatMap((item) => runTexts(item, isText(item) ? key : undefined));
}

/** The file one of some written paths names: from the folder of the file that writes them, then from each folder above. */
function named(
  raws: readonly string[],
  from: string,
  known: ReadonlySet<string>,
): string | undefined {
  const parts = posix.dirname(from).split("/");
  const bases = parts.map((_part, index) => parts.slice(0, parts.length - index).join("/"));

  return [...bases, "."]
    .flatMap((base) => raws.map((raw) => posix.join(base, `./${raw}`)))
    .find((path) => known.has(path));
}

type Reference = {
  readonly target: string;
  readonly kind: "run" | "name";
  /** Where the text writes it. */
  readonly at: number;
  /** The name the text gives it, when that is a module's. */
  readonly module?: string | undefined;
};

/** The file a command starts, and the place among its words of the one that names it. */
function startedFile(
  words: readonly string[],
  starts: boolean,
  target: (raw: string) => string | undefined,
  moduleFile: (name: string) => string | undefined,
): { readonly place: number; readonly file: string; readonly module?: string } | undefined {
  const scriptOf = (word: string): string | undefined => {
    const file = FILE.test(word) ? target(word) : undefined;

    return file !== undefined && (CALLED.test(file) || !DATA.test(file)) ? file : undefined;
  };

  const first = words.findIndex((word) => !BEFORE.test(word));

  const opening =
    starts && words[first]?.includes("/") === true ? scriptOf(words[first]) : undefined;

  if (opening !== undefined) return { place: first, file: opening };

  let runs = false;
  let runsModule = false;

  for (const [place, word] of words.entries()) {
    if (runsModule && MODULE_OPTION.test(words[place - 1] ?? "")) {
      const file = MODULE.test(word) ? moduleFile(word) : undefined;

      if (file !== undefined) return { place, file, module: word };

      runsModule = WRAPPERS.test(word);
    }

    const file = runs ? scriptOf(word) : undefined;

    if (file !== undefined) return { place, file };

    // A word after an option may be its value; any other names a package, or a file that is not there.
    const passes =
      word.startsWith("-") || BETWEEN.test(word) || words[place - 1]?.startsWith("-") === true;

    runs = RUNNER.test(word) || (runs && passes);

    // A recipe writes `$(PYTHON) -m`: a program the text computes may be Python.
    runsModule =
      PYTHON.test(word) || (place === first && word.startsWith("$")) || (runsModule && passes);
  }

  return undefined;
}

const within = (folder: string | undefined, path: string): string =>
  posix.normalize(path.startsWith("/") ? path : posix.join(folder ?? ".", path));

/** The files the commands of a text start or name; `paths` holds the folders Python's imports start from. */
export function commandRefs(
  text: string,
  from: string,
  known: ReadonlySet<string>,
  { starts = true, paths = [] }: { starts?: boolean; paths?: readonly string[] } = {},
): Reference[] {
  const slash = /^\s*\/([\w-]+)(?:\s|$)/u.exec(text)?.[1];

  const prompt = [`.claude/commands/${slash}.md`, `.claude/skills/${slash}/SKILL.md`].find((path) =>
    known.has(path),
  );

  if (prompt !== undefined) return [{ target: prompt, kind: "run", at: 0 }];

  const refs: Reference[] = [];

  const read = (words: readonly Word[], folder: string | undefined): string | undefined => {
    const texts = words.map((word, place) => {
      const bare = word.text.replaceAll(VARIABLE, "").replaceAll(/^\[|[\],]+$/gu, "");

      return place === 0 ? bare.replace(/^[@+-]+(?=[\w./])/u, "") : bare;
    });

    const [program = "", argument = ""] = texts.filter((word) => !BEFORE.test(word));

    if (PRINTS.test(program)) return folder;

    // Past a folder the text computes, a path is read from where it can start.
    if (program === "cd")
      return argument === "" || /^[$~-]/u.test(argument) ? undefined : within(folder, argument);

    const target = (raw: string): string | undefined => {
      const path = within(folder, raw);

      return [path, `${path}/action.yml`, `${path}/action.yaml`]
        .map((each) => named([each], from, known))
        .find((file) => file !== undefined);
    };

    const moduleFile = (name: string): string | undefined => {
      const path = name.replaceAll(".", "/");
      const files = [`${path}/__main__.py`, `${path}.py`];

      return (
        named(
          files.map((file) => within(folder, file)),
          from,
          known,
        ) ??
        paths
          .flatMap((start) => files.map((file) => posix.join(start, file)))
          .find((file) => known.has(file))
      );
    };

    const started = startedFile(texts, starts, target, moduleFile);

    for (const [place, word] of texts.entries()) {
      const at = words[place]?.at ?? 0;

      if (/^-\w*c$/u.test(texts[place - 1] ?? "") && /\s/u.test(word)) {
        refs.push(...commandRefs(word, from, known, { paths }).map((ref) => ({ ...ref, at })));
      } else if (place === started?.place) {
        refs.push({ target: started.file, kind: "run", at, module: started.module });
      } else {
        for (const [path] of word.matchAll(PATH)) {
          const file = target(path);

          if (file !== undefined) refs.push({ target: file, kind: "name", at });
        }
      }
    }

    return folder;
  };

  eachCommand(text, read);

  return refs;
}

/** The paths a script holds as whole strings, or joins from whole strings, with their lines. */
export function namedPaths(source: string): { readonly raw: string; readonly line: number }[] {
  const code = blankComments(source, true);

  const whole = [...code.matchAll(WHOLE)].flatMap((match) =>
    IMPORTED.test(code.slice(Math.max(0, match.index - 40), match.index))
      ? []
      : [{ raw: match[1] ?? "", line: lineAt(code, match.index) }],
  );

  const joined = [...code.matchAll(JOINED)].map((match) => ({
    raw: [...(match[1] ?? "").matchAll(/["']([^"']+)["']/gu)].map((part) => part[1]).join("/"),
    line: lineAt(code, match.index),
  }));

  return [...whole, ...joined];
}

/** The address of a line that was found, or nothing. */
const lineOf = (path: string, line: number): string => (line === 0 ? "" : `${path}:${line}`);

/** The links from one workflow to the ones its end starts. */
function wakeLinks(files: ReadonlyMap<string, string>): Link[] {
  const workflows = [...files].flatMap(([path, source]) => {
    const workflow = WORKFLOW.test(path) ? parseConfig(path, source) : null;
    const on = isObject(workflow) ? workflow["on"] : null;
    const run = isObject(on) ? on["workflow_run"] : null;
    const name = isObject(workflow) ? workflow["name"] : null;

    return [
      { path, source, name: name ?? path, waits: listed(isObject(run) ? run["workflows"] : null) },
    ];
  });

  const byName = new Map<Json, string>(workflows.map(({ path, name }) => [name, path]));

  return workflows.flatMap(({ path, source, waits }) =>
    waits.flatMap((name): Link[] => {
      const from = byName.get(name);
      const line = source.split("\n").findIndex((text) => /\bworkflows["']?:/u.test(text)) + 1;

      return from === undefined ? [] : [[from, path, "wake", lineOf(path, line)]];
    }),
  );
}

/** The value a config file holds, or null when it does not parse: a template, a partial file. */
function parseConfig(path: string, source: string): Json {
  const parse = TOML.test(path)
    ? Bun.TOML.parse
    : YAML.test(path)
      ? Bun.YAML.parse
      : Bun.JSONC.parse;

  try {
    // SAFETY: the three parsers build JSON values alone; every read of them goes through the functions above.
    return parse(source) as Json;
  } catch {
    return null;
  }
}

/** The blocks of a file read line by line, each with the line it begins on. */
function lineBlocks(path: string, source: string): (Block & { readonly line: number })[] {
  let key = "";
  let line = 1;

  // A line that ends on a backslash goes on with the next one.
  return source.split(/(?<!\\\r?)\n/u).map((raw) => {
    const begins = line;

    line += raw.split("\n").length;

    if (SETTINGS.test(path)) {
      key = SETTING.exec(raw)?.[1] ?? key;

      const text = /^\s*;/u.test(raw)
        ? ""
        : raw.replace(SETTING, (each) => " ".repeat(each.length));

      return {
        text,
        line: begins,
        starts: !TOML.test(path) && RUN_KEYS.has(key.split("_")[0] ?? ""),
      };
    }

    if (RECIPES.test(path)) return { text: raw, line: begins, starts: /^\s/u.test(raw) };

    return { text: raw.replace(/^\w+:/u, ""), line: begins, starts: true };
  });
}

type FoundReference = Reference & { readonly line: number };

/** The files the commands of a config or shell file start or name, each with its line (0 when it is not found). */
function configRefs(
  path: string,
  source: string,
  known: ReadonlySet<string>,
  paths: readonly string[],
): FoundReference[] {
  if (SHELL.test(path))
    return commandRefs(source, path, known, { paths }).map((ref) => ({
      ...ref,
      line: lineAt(source, ref.at),
    }));

  const written = LINES.test(path)
    ? lineBlocks(path, source).flatMap(({ text, starts, line }) =>
        commandRefs(text, path, known, { starts, paths }).map((ref) => ({
          ...ref,
          line: line + lineAt(text, ref.at) - 1,
        })),
      )
    : [];

  if (LINES.test(path) && !TOML.test(path)) return written;

  const lines = source.split("\n").map((line) => uncommented(line));
  const holding = (text: string): number => lines.findIndex((line) => line.includes(text)) + 1;

  const holdingName = ({ target, module }: Reference): number => {
    if (module === undefined) return holding(basename(target));

    // A server or a job often has its module's name: the one meant follows the option, here or on the next line.
    const after = String.raw`(?<=(?<![\w-])-(?:\w*m|-module)["',\s-]+)`;
    const name = module.replaceAll(".", String.raw`\.`);
    const text = lines.join("\n");
    const at = text.search(new RegExp(String.raw`${after}${name}(?![\w.-])`, "u"));

    return at === -1 ? 0 : lineAt(text, at);
  };

  const parsed = runTexts(parseConfig(path, source)).flatMap(({ text, starts }) => {
    const parts = text.split("\n").map((part) => part.trim());

    return commandRefs(text, path, known, { starts, paths }).map((ref) => ({
      ...ref,
      // A command an escape or a list changes is not found as written: the line that holds the file's name is.
      line: holding(parts[lineAt(text, ref.at) - 1] ?? "") || holdingName(ref),
    }));
  });

  return [...written, ...parsed];
}

/**
 * The links a set of files shows beside its imports; `known` holds every file a path may name, and
 * `paths` the folders Python's imports start from, beside the root.
 */
export function refLinks(
  files: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
  paths: readonly string[] = [],
): Link[] {
  const links = new Map<string, Link>();

  const add = (link: Link): void => {
    const key = `${link[0]}\n${link[1]}`;

    // A file that names another and starts it has one link, the start.
    if (link[0] !== link[1] && (links.get(key)?.[2] ?? "name") === "name") links.set(key, link);
  };

  for (const [path, source] of files) {
    if (SCRIPT.test(path)) {
      for (const { raw, line } of namedPaths(source)) {
        const target = named([raw], path, known);

        if (target !== undefined) add([path, target, "name", `${path}:${line}`]);
      }
    } else {
      for (const { target, kind, line } of configRefs(path, source, known, paths))
        add([path, target, kind, lineOf(path, line)]);
    }
  }

  return [...links.values(), ...wakeLinks(files)];
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      graph: { type: "string" },
      out: { type: "string" },
      exclude: { type: "string", multiple: true },
      "no-git": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const rootArg = positionals[0];
  const { graph: graphPath, out } = values;

  if (values.help === true || rootArg === undefined || !graphPath || !out) {
    console.log(HELP);
    process.exit(values.help === true ? 0 : 2);
  }

  const root = resolve(rootArg);
  // SAFETY: an extractor wrote this file in the Graph shape.
  const graph = JSON.parse(readFileSync(graphPath, "utf8")) as Graph;
  const drawn = new Set(graph.nodes.map(({ path }) => path));

  const found = await listFiles(
    root,
    values["no-git"] !== true,
    (path) => [SHELL, YAML, JSON_FILE, LINES, PROMPT].some((kind) => kind.test(path)),
    values.exclude ?? [],
  );

  const configs = found.filter((path) => !drawn.has(path));

  const sources = new Map(
    [...configs, ...[...drawn].filter((path) => SCRIPT.test(path))].map((path) => [
      path,
      readFileSync(join(root, path), "utf8"),
    ]),
  );

  const imported = new Set(graph.edges.map(([from, to]) => `${from}\n${to}`));

  const links = refLinks(sources, new Set([...drawn, ...configs]), graph.paths).filter(
    ([from, to]) => !imported.has(`${from}\n${to}`),
  );

  const linked = new Set(links.flatMap(([from, to]) => [from, to]));

  const added = configs.filter(
    (path) => WORKFLOW.test(path) || SHELL.test(path) || linked.has(path),
  );

  const nodes = [
    ...graph.nodes,
    ...added.map((path) => ({ path, size: lineCount(sources.get(path) ?? "") })),
  ];

  await writeAtomic(out, JSON.stringify({ ...graph, nodes, edges: [...graph.edges, ...links] }), {
    mkdir: true,
  });
  console.log(`${added.length} config and shell files, ${links.length} links added -> ${out}`);
}

if (import.meta.main) await main();
