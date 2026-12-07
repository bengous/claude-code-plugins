/** `schema-extract` and `schema-diff`: the `.describe()` strings of Claude Code's npm bundle. */

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";

import { parseOptions } from "./args.ts";
import { toJson, versionOf } from "./json.ts";
import { BLUE, CYAN, Exit, GRAY, GREEN, type Output, paint, RED, SILENT } from "./output.ts";
import { writeAtomicSync } from "./platform/fs.ts";
import { runSync } from "./platform/process.ts";
import { SCHEMA_URL } from "./templates.ts";

const REGISTRY = "https://registry.npmjs.org/@anthropic-ai/claude-code";

const CACHE_TTL_MS = 86_400_000;

function cacheDir(): string {
  return `${process.env["HOME"] ?? homedir()}/.cache/claude-settings-manager`;
}

export const EXTRACT_HELP = `Usage: settings-manager schema-extract [options]

Extract Zod schema definitions from Claude Code npm package.

Options:
  --version VERSION    Version to extract (default: latest)
  --output-dir PATH    Output directory (default: current dir)
  --format FORMAT      Output format: json, md, or both (default: both)

Examples:
  # Extract latest version
  settings-manager schema-extract

  # Extract specific version
  settings-manager schema-extract --version 2.0.62

  # Output only Markdown
  settings-manager schema-extract --format md --output-dir docs/

Output files:
  - claude-code-{VERSION}.schema.json    JSON Schema (partial)
  - claude-code-{VERSION}-reference.md   Markdown documentation
  - describe-strings-{VERSION}.json      Raw extracted data`;

export const DIFF_HELP = `Usage: settings-manager schema-diff [options]

Compare schemas between versions or against schemastore.org.

Options:
  --base VERSION       Base version or "schemastore" (default: schemastore)
  --compare VERSION    Version to compare (default: latest)
  --json               Output as JSON instead of text

Examples:
  # Compare latest against schemastore.org (find undocumented settings)
  settings-manager schema-diff

  # Compare two versions
  settings-manager schema-diff --base 2.0.50 --compare 2.0.62

  # Output as JSON
  settings-manager schema-diff --json`;

/** What `extract` reads off a bundle, as the cache file `describe-strings-<version>.json` holds it. */
type Extraction = {
  readonly version: string;
  readonly extractedAt: string;
  readonly totalDescribeStrings: number;
  readonly propertyMappings: number;
  readonly descriptions: readonly string[];
  readonly properties: Readonly<Record<string, string>>;
};

/** A JSON Schema as `schema-diff` reads it: this tool's own, or schemastore.org's. */
type SchemaFile = {
  readonly properties?: Readonly<Record<string, { readonly description?: string }>>;
  readonly "x-extracted"?: {
    readonly totalDescribeStrings?: number;
    readonly propertyMappings?: number;
    readonly categories?: {
      readonly settings: number;
      readonly tools: number;
      readonly internal: number;
    };
    readonly descriptions?: readonly string[];
  };
};

function readExtraction(file: string): Extraction {
  // SAFETY: this tool wrote the file, from `extract`, the shape it reads back.
  return JSON.parse(readFileSync(file, "utf8")) as Extraction;
}

function readSchema(file: string): SchemaFile {
  // SAFETY: a JSON Schema, this tool's or schemastore.org's; every field it reads is optional.
  return JSON.parse(readFileSync(file, "utf8")) as SchemaFile;
}

/** Every `.describe('…')` string of the bundle, and the property each `'name': X.type().describe('…')` names. */
export function extract(bundle: string, version: string, now: Date): Extraction {
  const descriptions = new Set<string>();

  for (const match of bundle.matchAll(/\.describe\(['"]([^'"]+)['"]\)/gu)) {
    descriptions.add(match[1] ?? "");
  }

  const properties: Record<string, string> = {};

  const property =
    /['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]\s*:\s*[A-Z]\.[a-z]+\([^)]*\)(?:\.[a-z]+\([^)]*\))*\.describe\(['"]([^'"]+)['"]\)/gu;

  for (const match of bundle.matchAll(property)) {
    properties[match[1] ?? ""] = match[2] ?? "";
  }

  return {
    version,
    extractedAt: now.toISOString(),
    totalDescribeStrings: descriptions.size,
    propertyMappings: Object.keys(properties).length,
    descriptions: [...descriptions].toSorted(),
    properties,
  };
}

function mentionsAny(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();

  return words.some((word) => lower.includes(word));
}

export function jsonSchema(data: Extraction): string {
  const categories = { settings: 0, tools: 0, internal: 0 };

  for (const description of data.descriptions) {
    if (mentionsAny(description, ["permission", "hook", "model"])) categories.settings += 1;
    else if (mentionsAny(description, ["tool", "command", "file_path"])) categories.tools += 1;
    else categories.internal += 1;
  }

  return toJson({
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: `claude-code-extracted-${data.version}`,
    title: "Claude Code Extracted Schema",
    description: `Schema extracted from Claude Code v${data.version} bundle. Auto-generated.`,
    type: "object",
    properties: Object.fromEntries(
      Object.entries(data.properties).map(([name, description]) => [name, { description }]),
    ),
    "x-extracted": {
      version: data.version,
      extractedAt: data.extractedAt,
      totalDescribeStrings: data.totalDescribeStrings,
      propertyMappings: data.propertyMappings,
      categories,
      descriptions: data.descriptions,
    },
  });
}

export function markdown(data: Extraction): string {
  const lines = [
    "# Claude Code Schema Reference",
    "",
    `Extracted from Claude Code v${data.version}`,
    `Generated: ${data.extractedAt}`,
    "",
    "## Summary",
    "",
    `- **Total describe strings:** ${data.totalDescribeStrings}`,
    `- **Property mappings found:** ${data.propertyMappings}`,
    "",
    "## Extracted Property Mappings",
    "",
    "| Property | Description |",
    "|----------|-------------|",
  ];

  for (const [name, description] of Object.entries(data.properties).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    lines.push(`| \`${name}\` | ${description.replaceAll("|", String.raw`\|`)} |`);
  }

  const categories: [string, string[]][] = [
    ["Settings", []],
    ["Tool Schemas", []],
    ["Internal", []],
  ];

  for (const description of data.descriptions) {
    const settings = ["permission", "hook", "model", "setting", "api key", "environment"];
    const tools = ["tool", "bash", "edit", "command", "file_path", "pattern"];
    const at = mentionsAny(description, settings) ? 0 : mentionsAny(description, tools) ? 1 : 2;

    categories[at]?.[1].push(description);
  }

  lines.push("", "## All Describe Strings by Category");

  for (const [category, descriptions] of categories) {
    if (descriptions.length === 0) continue;
    lines.push("", `### ${category} (${descriptions.length})`, "");

    for (const description of descriptions.toSorted()) lines.push(`- ${description}`);
  }

  return `${lines.join("\n")}\n\n`;
}

/** The JSON Schema, the Markdown or both from a cached extraction, and the extraction beside them. */
function writeOutputs(
  cacheFile: string,
  version: string,
  outputDir: string,
  format: string,
  io: Output,
): void {
  const data = readExtraction(cacheFile);

  if (format === "json" || format === "both") {
    const file = `${outputDir}/claude-code-${version}.schema.json`;

    io.out(paint(GRAY, "Generating JSON Schema..."));
    writeAtomicSync(file, jsonSchema(data));
    io.out(paint(GREEN, `Created: ${file}`));
  }

  if (format === "md" || format === "both") {
    const file = `${outputDir}/claude-code-${version}-reference.md`;

    io.out(paint(GRAY, "Generating Markdown documentation..."));
    writeAtomicSync(file, markdown(data));
    io.out(paint(GREEN, `Created: ${file}`));
  }

  const raw = `${outputDir}/describe-strings-${version}.json`;

  if (raw !== cacheFile) {
    writeAtomicSync(raw, readFileSync(cacheFile));
    io.out(paint(GREEN, `Created: ${raw}`));
  }
}

/** The body of `url`, or `null` when the request fails. */
async function download(url: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  } catch {
    return null;
  }
}

async function latestVersion(): Promise<string | null> {
  const body = await download(`${REGISTRY}/latest`);

  return body === null ? null : versionOf(new TextDecoder().decode(body));
}

/** `package/cli.js` of the package's tarball, or `null` when it holds none. */
async function bundleOf(version: string): Promise<Buffer | null> {
  const tarball = await download(`${REGISTRY}/-/claude-code-${version}.tgz`);

  if (tarball === null) return null;

  const result = runSync(["tar", "-xzf", "-", "-O", "package/cli.js"], {
    stdin: tarball,
    stdout: "buffer",
  });

  return result.kind === "exited" && result.code === 0 ? result.stdout : null;
}

function isFresh(file: string): boolean {
  return existsSync(file) && Date.now() - statSync(file).mtimeMs < CACHE_TTL_MS;
}

export async function schemaExtract(args: readonly string[], io: Output): Promise<void> {
  const options = parseOptions(
    args,
    { values: ["--version", "--output-dir", "--format"], flags: [] },
    true,
  );

  if (options.help) {
    io.out(EXTRACT_HELP);

    return;
  }

  if (options.unknown !== null) {
    io.err(paint(RED, `Unknown option: ${options.unknown}`));
    io.out(EXTRACT_HELP);
    throw new Exit(1);
  }

  const outputDir = options.values.get("--output-dir") ?? ".";
  const format = options.values.get("--format") ?? "both";

  if (!["json", "md", "both"].includes(format)) {
    io.err(paint(RED, `Invalid format: ${format} (use json, md, or both)`));
    throw new Exit(1);
  }

  const cache = cacheDir();

  mkdirSync(outputDir, { recursive: true });
  mkdirSync(cache, { recursive: true });
  io.out(paint(BLUE, "Extracting Claude Code schema..."));
  let version = options.values.get("--version") ?? "latest";

  if (version === "latest") {
    io.out(paint(GRAY, "Fetching latest version..."));
    const latest = await latestVersion();

    if (latest === null) {
      io.err(paint(RED, "Error: Could not fetch latest version"));
      throw new Exit(1);
    }

    version = latest;
  }

  io.out(paint(CYAN, `Version: ${version}`));
  const cacheFile = `${cache}/describe-strings-${version}.json`;

  if (isFresh(cacheFile)) {
    io.out(paint(GRAY, "Using cached extraction..."));
    writeOutputs(cacheFile, version, outputDir, format, io);

    return;
  }

  io.out(paint(GRAY, "Downloading npm package..."));
  const bundle = await bundleOf(version);

  if (bundle === null) {
    io.err(paint(RED, "Error: Failed to download package"));
    throw new Exit(1);
  }

  if (bundle.length === 0) {
    io.err(paint(RED, "Error: cli.js is empty"));
    throw new Exit(1);
  }

  writeAtomicSync(`${cache}/cli-${version}.js`, bundle);
  io.out(paint(GREEN, `Downloaded: ${bundle.length} bytes`));
  io.out(paint(GRAY, "Extracting .describe() strings..."));
  const data = extract(bundle.toString("utf8"), version, new Date());

  writeAtomicSync(cacheFile, toJson(data));
  io.out(paint(GREEN, `Extracted: ${data.totalDescribeStrings} describe strings`));
  writeOutputs(cacheFile, version, outputDir, format, io);
}

/** schemastore.org's properties, each with the start of its description. */
function documentedLines(base: SchemaFile): string[] {
  const properties = base.properties ?? {};
  const names = Object.keys(properties).toSorted();

  return [
    `### Schemastore Properties (${names.length})`,
    "These settings are officially documented:",
    "",
    ...names.map((name) => {
      const description = properties[name]?.description ?? "";
      const shown = description.length > 60 ? `${description.slice(0, 60)}...` : description;

      return `  - ${name}${description === "" ? "" : `: ${shown}`}`;
    }),
    "",
  ];
}

/** The text report of `schema-diff`. */
function comparisonText(
  base: SchemaFile,
  compare: SchemaFile,
  baseName: string,
  compareName: string,
): string[] {
  const meta = compare["x-extracted"];
  const categories = meta?.categories;
  const descriptions = new Set(meta?.descriptions ?? []);
  const words = ["permission", "hook", "model", "setting", "enable", "disable", "default", "api"];

  const sample = [...descriptions]
    .filter((description) => mentionsAny(description, words))
    .toSorted()
    .slice(0, 25);

  return [
    `## Schema Comparison: ${baseName} vs ${compareName}`,
    "",
    ...(baseName === "schemastore" ? documentedLines(base) : []),
    ...(meta === undefined
      ? []
      : [
          `### Extracted from ${compareName} Bundle`,
          `  Total describe strings: ${meta.totalDescribeStrings}`,
          `  Property mappings: ${meta.propertyMappings}`,
          ...(categories === undefined
            ? []
            : [
                `  Categories: settings=${categories.settings}, tools=${categories.tools}, internal=${categories.internal}`,
              ]),
          "",
        ]),
    "### Sample Extracted Descriptions",
    "Settings-related strings found in bundle (may include undocumented options):",
    "",
    ...sample.map((description) => `  - ${description}`),
    ...(descriptions.size > 25
      ? [`  ... and ${descriptions.size - 25} more (see full extraction)`]
      : []),
  ];
}

/** The descriptions a schema holds: its extraction's, or, for schemastore.org's, its properties'. */
function descriptionsOf(schema: SchemaFile, fromProperties: boolean): Set<string> {
  const extracted = schema["x-extracted"]?.descriptions;

  if (extracted !== undefined) return new Set(extracted);

  if (!fromProperties) return new Set();

  return new Set(
    Object.values(schema.properties ?? {}).flatMap((value) =>
      value.description === undefined || value.description === "" ? [] : [value.description],
    ),
  );
}

export async function schemaDiff(args: readonly string[], io: Output): Promise<void> {
  const options = parseOptions(args, { values: ["--base", "--compare"], flags: ["--json"] }, true);

  if (options.help) {
    io.out(DIFF_HELP);

    return;
  }

  if (options.unknown !== null) {
    io.err(paint(RED, `Unknown option: ${options.unknown}`));
    io.out(DIFF_HELP);
    throw new Exit(1);
  }

  const baseName = options.values.get("--base") ?? "schemastore";
  const compareName = options.values.get("--compare") ?? "latest";
  const cache = cacheDir();

  io.out(paint(BLUE, "Comparing schemas..."));
  io.out(`  Base:    ${baseName}`);
  io.out(`  Compare: ${compareName}`);
  io.out("");
  mkdirSync(cache, { recursive: true });
  let baseFile = `${cache}/claude-code-${baseName}.schema.json`;

  if (baseName === "schemastore") {
    baseFile = `${cache}/schemastore-settings.json`;
    io.out(paint(GRAY, "Fetching schemastore.org schema..."));
    const body = await download(SCHEMA_URL);

    if (body === null) {
      io.err(paint(RED, "Error: Could not fetch schemastore schema"));
      throw new Exit(1);
    }

    writeAtomicSync(baseFile, body);
  } else {
    // A failed extraction ends the comparison, silently, as its output is not shown.
    await schemaExtract(["--version", baseName, "--output-dir", cache, "--format", "json"], SILENT);
  }

  let resolved = compareName;

  if (compareName === "latest") {
    const latest = await latestVersion();

    if (latest === null) throw new Exit(1);
    resolved = latest;
  }

  await schemaExtract(["--version", resolved, "--output-dir", cache, "--format", "json"], SILENT);
  const base = readSchema(baseFile);
  const compare = readSchema(`${cache}/claude-code-${resolved}.schema.json`);

  if (options.flags.has("--json")) {
    const baseProperties = Object.keys(base.properties ?? {});
    const compareProperties = Object.keys(compare.properties ?? {});
    const baseDescriptions = descriptionsOf(base, true);
    const compareDescriptions = descriptionsOf(compare, false);

    const added = [...compareDescriptions].filter(
      (description) => !baseDescriptions.has(description),
    );

    io.raw(
      toJson({
        base: baseName,
        compare: resolved,
        properties: {
          onlyInBase: baseProperties.filter((name) => !compareProperties.includes(name)),
          onlyInCompare: compareProperties.filter((name) => !baseProperties.includes(name)),
          inBoth: baseProperties.filter((name) => compareProperties.includes(name)),
        },
        descriptions: {
          baseCount: baseDescriptions.size,
          compareCount: compareDescriptions.size,
          newCount: added.length,
          newDescriptions: added,
        },
      }),
    );

    return;
  }

  for (const line of comparisonText(base, compare, baseName, resolved)) io.out(line);
}
