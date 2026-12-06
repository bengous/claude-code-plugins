#!/usr/bin/env bun

/**
 * Refuse a fact frozen the day it was written, a Claude Code version or a
 * GitHub Actions run id, in Markdown and in shell comments. Script comments
 * are the `local/no-frozen-facts` lint rule's, which shares its patterns.
 *
 * With no argument it walks the working tree; with paths it checks only
 * those.
 */

import { $ } from "bun";

import { frozenFactsIn } from "../../tools/oxlint/local/shared/frozen-facts.ts";
import { isShellScript, SHELL_SHEBANG_RE } from "./shell-scripts.ts";
import { workingTreeFiles } from "./working-tree-files.ts";

const EXCLUDED_PREFIXES = [
  "archive/",
  "node_modules/",
  "tools/oxlint/anti-slop/",
  ".claude/worktrees/",
] as const;

const ALLOWLIST = [
  // Release history: each section records its release as it shipped.
  /(?:^|\/)CHANGELOG\.md$/u,
  // Plans and mockups the browser suite renders as its input, one a captured real plan.
  /^vellum\/e2e\/fixtures\//u,
  // Marketplace trees the validator's tests read as their input.
  /^scripts\/gates\/fixtures\//u,
] as const;

// Their comments are the `local/no-frozen-facts` lint rule's.
const SCRIPT_EXTENSION_RE = /\.(?:ts|tsx|js|mjs|cjs)$/u;

export interface Hit {
  path: string;
  line: number;
  text: string;
}

/** A run of text whose first character sits on `line`. */
interface Fragment {
  line: number;
  text: string;
}

/** shfmt's `--to-json` tree, where a comment is the node holding `Hash`, its `#`. */
type ShellJson = string | number | boolean | null | ShellJson[] | ShellNode;

type ShellNode = { [field: string]: ShellJson } & { Hash?: { Line: number }; Text?: string };

export function isCandidate(path: string): boolean {
  if (EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;

  if (ALLOWLIST.some((pattern) => pattern.test(path))) return false;

  return !SCRIPT_EXTENSION_RE.test(path);
}

/** Markdown, or a shell script by lint-shell.ts's own test. */
async function isRead(path: string): Promise<boolean> {
  return isCandidate(path) && (path.endsWith(".md") || (await isShellScript(path)));
}

export async function findFrozenFacts(path: string, contents: string): Promise<Hit[]> {
  const fragments = await fragmentsOf(path, contents);

  return fragments.flatMap(({ line, text }) =>
    frozenFactsIn(text).map((fact) => ({
      path,
      line: line + newlines(text.slice(0, fact.index)),
      text: fact.text,
    })),
  );
}

async function fragmentsOf(path: string, contents: string): Promise<Fragment[]> {
  if (path.endsWith(".md")) return [{ line: 1, text: contents }];

  if (path.endsWith(".sh") || SHELL_SHEBANG_RE.test(contents.split("\n", 1)[0] ?? "")) {
    return await shellComments(path, contents);
  }

  return [];
}

function newlines(text: string): number {
  return text.split("\n").length - 1;
}

async function shellComments(path: string, source: string): Promise<Fragment[]> {
  const parsed = await $`shfmt --to-json --filename ${path} < ${new Response(source)}`
    .nothrow()
    .quiet();

  if (parsed.exitCode !== 0) {
    throw new Error(`shfmt could not parse ${path}: ${parsed.stderr.toString().trim()}`);
  }

  // SAFETY: `shfmt --to-json` prints the syntax tree as JSON nodes, the shape `ShellJson` names.
  const tree = JSON.parse(parsed.stdout.toString()) as ShellJson;
  const fragments: Fragment[] = [];
  collectShellComments(tree, fragments);

  return fragments.toSorted((left, right) => left.line - right.line);
}

function collectShellComments(node: ShellJson, into: Fragment[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectShellComments(child, into);

    return;
  }

  if (!(node instanceof Object)) return;

  if (node.Hash !== undefined && node.Text !== undefined) {
    into.push({ line: node.Hash.Line, text: node.Text });
  }

  for (const child of Object.values(node)) collectShellComments(child, into);
}

if (import.meta.main) {
  const requested = process.argv.slice(2);
  const listed = requested.length > 0 ? requested : await workingTreeFiles();
  const hits: Hit[] = [];

  for (const path of listed) {
    if (!(await isRead(path))) continue;
    hits.push(...(await findFrozenFacts(path, await Bun.file(path).text())));
  }

  if (hits.length > 0) {
    console.error(`${hits.length} frozen fact(s), a Claude Code version or an Actions run id:\n`);

    for (const hit of hits) {
      console.error(`  ${hit.path}:${hit.line}: ${hit.text}`);
    }

    console.error("\nState the behaviour, and the command or test that checks it, instead.");
    process.exit(1);
  }
}
