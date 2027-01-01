/**
 * The map's logic, pure: a measured graph and a config in, the page's data and a report out.
 * The graph is what was measured (files, sizes, file-to-file links). The config says how to read it:
 * views (arrangements of the same files), bands or lanes, rules, journeys and copy. See references/config.md.
 */

import { globMatch, literalPrefix } from "./glob.ts";

export const LEVEL = { ok: 0, warn: 1, bad: 2 } as const;

export type VerdictName = keyof typeof LEVEL;

export type Level = (typeof LEVEL)[VerdictName];

export type GraphNode = { readonly path: string; readonly size: number };

/**
 * How the first file of a link uses the second: `import` it, `run` it, or `name` its path. A `wake`
 * is no use: the end of one workflow starts the other.
 */
export type LinkKind = "import" | "run" | "wake" | "name";

/** `at` is the `path:line` that shows the link, when the extractor knows it. */
export type Link = readonly [from: string, to: string, kind?: LinkKind, at?: string];

export type Graph = {
  readonly root?: string;
  readonly unit?: string;
  /** The folders Python's imports start from, beside the root. */
  readonly paths?: readonly string[];
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly Link[];
};

export type BandConfig = {
  readonly label?: string;
  readonly role?: string;
  readonly dirs: readonly string[];
  readonly columns?: boolean;
  readonly rootLabel?: string;
};

export type ContractConfig = {
  readonly band: number | string;
  readonly files: readonly string[];
  readonly verdict?: VerdictName;
};

export type OverrideConfig = {
  readonly from?: string;
  readonly to?: string;
  readonly verdict: VerdictName;
};

export type RulesConfig = {
  readonly layers?: boolean;
  readonly contracts?: readonly ContractConfig[];
  readonly overrides?: readonly OverrideConfig[];
};

export type NewFileConfig = { readonly path: string; readonly why?: string };

export type Move = readonly [pattern: string, destination: string];

/** One lane: who acts, and the files it holds in each phase, as globs. */
export type LaneConfig = {
  readonly label: string;
  readonly role?: string;
  /** The reader's own lane, drawn in the accent. */
  readonly mine?: boolean;
  readonly cells: Readonly<Record<string, readonly string[]>>;
};

/** Something on the way that is no file: a gesture, a page of another tool. */
export type PieceConfig = { readonly label: string; readonly what?: string };

export type StepConfig = {
  readonly from: string;
  readonly to: string;
  readonly say: string;
  readonly when?: string;
  /** A file, and the text in it that shows the step: its line stands in place of the measured link's. */
  readonly proof?: readonly [path: string, text: string];
};

export type JourneyConfig = {
  readonly id: string;
  readonly label: string;
  readonly lead?: string;
  readonly steps: readonly StepConfig[];
};

export type ViewConfig = {
  readonly id: string;
  readonly label?: string;
  readonly moves?: readonly Move[];
  readonly new?: readonly NewFileConfig[];
  readonly bands?: readonly BandConfig[];
  /** In place of `bands`: one row per lane, one column per phase. */
  readonly phases?: readonly string[];
  readonly lanes?: readonly LaneConfig[];
  readonly rules?: RulesConfig;
  readonly rulesText?: readonly string[];
  readonly roles?: Readonly<Record<string, string>>;
  readonly feedback?: boolean;
  readonly note?: string;
  readonly strayLabel?: string;
};

export type PageLink = { readonly label: string; readonly href: string };

export type DropRule = { readonly match: string; readonly maxSize?: number };

export type CollapseRule = {
  readonly match: string;
  readonly into: string;
  readonly label?: string;
};

export type MapConfig = {
  readonly name?: string;
  readonly title?: string;
  readonly root?: string;
  readonly unit?: string;
  readonly lang?: string;
  readonly start?: string;
  readonly note?: string;
  readonly links?: readonly PageLink[];
  readonly source?: string;
  readonly keep?: readonly string[];
  readonly drop?: readonly DropRule[];
  readonly collapse?: readonly CollapseRule[];
  readonly splits?: Readonly<Record<string, readonly string[]>>;
  readonly pieces?: Readonly<Record<string, PieceConfig>>;
  readonly journeys?: readonly JourneyConfig[];
  readonly views?: readonly ViewConfig[];
  readonly viewLabel?: string;
  readonly strings?: Readonly<Record<string, string>>;
  readonly fonts?: string;
  readonly css?: string;
};

export type PageNode = {
  readonly s: number;
  readonly g?: number;
  readonly gl?: string;
  readonly split?: readonly string[];
  readonly new?: string;
  /** Its path, when no view places it: a use of it is still named. */
  readonly p?: string;
  /** A piece: its label and what it is. */
  readonly piece?: readonly [label: string, what: string];
};

/** One step: node indexes, what happens, and the `path:line` that shows it (empty when unknown). */
export type PageStep = {
  readonly from: number;
  readonly to: number;
  readonly say: string;
  readonly when: string;
  readonly at: string;
};

export type PageJourney = {
  readonly id: string;
  readonly label: string;
  readonly lead: string;
  readonly steps: readonly PageStep[];
};

export type PageBand = {
  readonly label: string;
  readonly role: string;
  readonly columns: boolean;
  readonly dirs: readonly string[];
  readonly rootLabel: string;
  readonly mine: boolean;
};

export type PageView = {
  readonly id: string;
  readonly label: string;
  readonly bands: readonly PageBand[];
  /** The columns of a view in lanes, whose bands are its lanes; null for a view of folders. */
  readonly phases: readonly string[] | null;
  readonly roles: Readonly<Record<string, string>>;
  readonly layers: boolean;
  readonly judges: boolean;
  readonly contracts: readonly { readonly band: number; readonly files: readonly string[] }[];
  readonly overrides: readonly {
    readonly from: string;
    readonly to: string;
    readonly level: Level;
  }[];
  readonly rulesText?: readonly string[];
  readonly feedback: boolean;
  readonly note: string;
};

/** Where a file sits in one view: its path, its band, the column of that band. */
export type Place = readonly [path: string, band: number, column: number];

export type PageData = {
  readonly meta: {
    readonly title: string;
    readonly root: string;
    readonly unit: string;
    readonly lang: string;
    readonly start: number;
    readonly links: readonly PageLink[];
    readonly note: string;
    /** The address a path follows to open its source, or nothing. */
    readonly source: string;
  };
  readonly strings: Readonly<Record<string, string>>;
  readonly views: readonly PageView[];
  readonly nodes: readonly PageNode[];
  readonly place: readonly (readonly (Place | null)[])[];
  /** `[from, to, verdict in view 0, verdict in view 1, ...]`, node indexes and levels. */
  readonly edges: readonly (readonly number[])[];
  /** For each edge, how the first file uses the second and the line that shows it. */
  readonly proofs: readonly (readonly [kind: LinkKind, at: string])[];
  /**
   * The files left off the map that use a drawn one, near or far, so that the page never calls a
   * file safe to change when they do. Their indexes follow the nodes'.
   */
  readonly off: {
    readonly paths: readonly string[];
    readonly edges: readonly (readonly [from: number, to: number])[];
  };
  readonly journeys: readonly PageJourney[];
};

export type ViewReport = {
  readonly id: string;
  readonly counts: readonly [ok: number, warn: number, bad: number];
  readonly moved: number | null;
  readonly stays: number;
  readonly worst: readonly (readonly [path: string, links: number])[];
};

export type JourneyReport = {
  readonly id: string;
  readonly steps: number;
  /** Steps that show the line of a measured link; the others show the text of their proof. */
  readonly measured: number;
};

export type MapReport = {
  readonly files: number;
  readonly links: number;
  readonly journeys: readonly JourneyReport[];
  readonly notes: readonly string[];
  readonly views: readonly ViewReport[];
};

export type BuiltMap = { readonly data: PageData; readonly report: MapReport };

export class MapError extends Error {
  override readonly name = "MapError";
}

const quoted = (text: string): string => JSON.stringify(text);

const dirname = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const topOf = (path: string): string =>
  path.includes("/") ? path.slice(0, path.indexOf("/")) : ".";

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Group = { readonly count: number; readonly label: string };

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

type DrawnFiles = {
  readonly sizes: Map<string, number>;
  readonly edges: readonly Link[];
  /** The uses that lead to a drawn file from one that is not. */
  readonly off: readonly Link[];
  readonly groups: Map<string, Group>;
};

/** The uses to follow back from the drawn files, those between two drawn files left out. */
function offMapUses(uses: readonly Link[], drawn: ReadonlySet<string>): Link[] {
  const byTarget = Map.groupBy(uses, ([, to]) => to);
  const reached = new Set(drawn);
  const off: Link[] = [];

  // A Set grows while it is read, so this walks to the last user.
  for (const file of reached) {
    for (const use of byTarget.get(file) ?? []) {
      reached.add(use[0]);

      if (!drawn.has(use[0]) || !drawn.has(use[1])) off.push(use);
    }
  }

  return off;
}

/** Keep, drop and collapse files, then keep each link once, between two files still drawn. */
export function drawnFiles(graph: Graph, config: MapConfig, notes: string[]): DrawnFiles {
  const { keep } = config;

  const sizes = new Map(
    graph.nodes
      .filter(({ path }) => keep === undefined || keep.some((glob) => globMatch(glob, path)))
      .map((node) => [node.path, node.size] as const),
  );

  for (const glob of keep ?? [])
    if (!graph.nodes.some(({ path }) => globMatch(glob, path)))
      notes.push(`keep ${quoted(glob)} matched no file`);

  for (const rule of config.drop ?? []) {
    const limit = rule.maxSize ?? Number.POSITIVE_INFINITY;

    for (const [path, size] of sizes)
      if (globMatch(rule.match, path) && size <= limit) sizes.delete(path);
  }

  const alias = new Map<string, string>();
  const groups = new Map<string, Group>();

  for (const rule of config.collapse ?? []) {
    const members = [...sizes.keys()].filter((path) => globMatch(rule.match, path));

    if (members.length === 0) {
      notes.push(`collapse ${quoted(rule.match)} matched no file`);
      continue;
    }

    let total = 0;

    for (const member of members) {
      total += sizes.get(member) ?? 0;
      sizes.delete(member);
      alias.set(member, rule.into);
    }

    const earlier = groups.get(rule.into);

    if (earlier === undefined && sizes.has(rule.into)) {
      throw new MapError(
        `collapse ${quoted(rule.match)}: "into" names a file of the graph, ${quoted(rule.into)}; pick a free path`,
      );
    }

    sizes.set(rule.into, total + (earlier === undefined ? 0 : (sizes.get(rule.into) ?? 0)));
    groups.set(rule.into, {
      count: members.length + (earlier?.count ?? 0),
      label: rule.label ?? earlier?.label ?? `${basename(rule.into)}/`,
    });
  }

  const links = new Map<string, Link>();

  for (const [rawFrom, rawTo, kind = "import", at = ""] of graph.edges) {
    const from = alias.get(rawFrom) ?? rawFrom;
    const to = alias.get(rawTo) ?? rawTo;
    const key = `${from}\n${to}`;

    if (from !== to && !links.has(key)) links.set(key, [from, to, kind, at]);
  }

  const all = [...links.values()];
  const drawn = new Set(sizes.keys());

  return {
    sizes,
    groups,
    off: offMapUses(
      all.filter(([, , kind]) => kind !== "wake"),
      drawn,
    ),
    edges: all
      .filter(([from, to]) => drawn.has(from) && drawn.has(to))
      .toSorted((a, b) => byCodePoint(a[0], b[0]) || byCodePoint(a[1], b[1])),
  };
}

/** First matching move wins. A destination ending in `/` keeps what follows the pattern's fixed prefix. */
export function movedPath(path: string, moves: readonly Move[], hits: number[]): string {
  for (const [index, [pattern, destination]] of moves.entries()) {
    if (!globMatch(pattern, path)) continue;
    hits[index] = (hits[index] ?? 0) + 1;

    if (!destination.endsWith("/")) return destination;

    const prefix = literalPrefix(pattern);
    const rest = path.startsWith(prefix) ? path.slice(prefix.length) : basename(path);

    return (destination === "./" ? "" : destination) + rest;
  }

  return path;
}

type Slot = readonly [band: number, column: number];

type Resolved = { readonly bands: readonly BandConfig[]; readonly slots: readonly (Slot | null)[] };

function holds(dir: string, path: string): boolean {
  return dir === "." ? !path.includes("/") : path === dir || path.startsWith(`${dir}/`);
}

/** Each file goes to the band whose folder is the longest prefix of its path. `.` holds root-level files. */
export function resolveBands(
  view: ViewConfig,
  paths: readonly (string | null)[],
  notes: string[],
): Resolved {
  const declared = view.bands ?? [];
  const slots: (Slot | null)[] = [];
  const stray: string[] = [];

  for (const path of paths) {
    let best: Slot | null = null;
    let bestLength = -1;

    if (path !== null) {
      for (const [bandIndex, band] of declared.entries()) {
        for (const [columnIndex, dir] of band.dirs.entries()) {
          if (holds(dir, path) && dir.length > bestLength) {
            best = [bandIndex, columnIndex];
            bestLength = dir.length;
          }
        }
      }

      if (best === null) stray.push(path);
    }

    slots.push(best);
  }

  if (stray.length === 0) return { bands: declared, slots };

  const tops = [...new Set(stray.map((path) => topOf(path)))].toSorted((a, b) => byCodePoint(a, b));
  const label = declared.length === 0 ? "" : (view.strayLabel ?? "other");
  const bands = [...declared, { label, dirs: tops, columns: declared.length === 0 }];
  const last = bands.length - 1;

  if (declared.length > 0) {
    notes.push(
      `view ${quoted(view.id)}: ${stray.length} file(s) fit no band, shown in ${quoted(label)}: ${tops.join(", ")}`,
    );
  }

  return {
    bands,
    slots: slots.map((slot, index) => {
      const path = paths[index];

      return slot !== null || path === null || path === undefined
        ? slot
        : [last, tops.indexOf(topOf(path))];
    }),
  };
}

/** What a glob holds before its first wildcard: the longer, the more precise. */
const fixedLength = (glob: string): number => glob.replace(/[*?{].*$/u, "").length;

/** The lanes of a view as bands, their columns its phases. Of the globs that match a file, the most precise places it. */
export function resolveLanes(
  view: ViewConfig,
  lanes: readonly LaneConfig[],
  paths: readonly (string | null)[],
  notes: string[],
): Resolved {
  const phases = view.phases ?? [];
  const where = `view ${quoted(view.id)}`;

  if (phases.length === 0) throw new MapError(`${where}: lanes need "phases", the columns`);

  if (view.bands !== undefined || view.rules !== undefined)
    throw new MapError(`${where}: a view in lanes takes no "bands" and no "rules"`);

  const cells = lanes.flatMap((lane, row) =>
    Object.entries(lane.cells).flatMap(([phase, globs]) => {
      const column = phases.indexOf(phase);

      if (column === -1)
        throw new MapError(
          `${where}: lane ${quoted(lane.label)} names an unknown phase ${quoted(phase)}`,
        );

      return globs.map((glob) => ({ glob, slot: [row, column] as const }));
    }),
  );

  const precise = cells.toSorted((a, b) => fixedLength(b.glob) - fixedLength(a.glob));
  const hits = new Set<string>();

  const slots = paths.map((path): Slot | null => {
    const cell = path === null ? undefined : precise.find(({ glob }) => globMatch(glob, path));

    if (cell !== undefined) hits.add(cell.glob);

    return cell?.slot ?? null;
  });

  const stray = paths.filter((path, position) => path !== null && slots[position] === null);
  const idle = cells.flatMap(({ glob }) => (hits.has(glob) ? [] : [glob]));

  if (stray.length > 0) {
    const more = stray.length > 8 ? ` and ${stray.length - 8} more` : "";

    notes.push(
      `${where}: ${stray.length} file(s) in no lane, left out: ${stray.slice(0, 8).join(", ")}${more}`,
    );
  }

  if (idle.length > 0) notes.push(`${where}: lane globs that place no file: ${idle.join(", ")}`);

  return {
    slots,
    bands: lanes.map(({ label, role = "" }) => ({ label, role, dirs: phases, columns: true })),
  };
}

/** The text of a file of the measured tree, or null when it cannot be read. */
export type ReadSource = (path: string) => string | null;

type BackedJourneys = {
  readonly pages: readonly PageJourney[];
  readonly reports: readonly JourneyReport[];
};

/**
 * The journeys as the page plays them. Each step stands on the text its proof still finds in the code, or,
 * without a proof, on a measured link: with neither, the build stops, so a map never tells what the code no longer does.
 */
export function backedJourneys(
  journeys: readonly JourneyConfig[],
  edges: readonly Link[],
  index: ReadonlyMap<string, number>,
  read: ReadSource,
  notes: string[],
): BackedJourneys {
  const links = new Map(edges.map((link) => [`${link[0]}\n${link[1]}`, link] as const));
  const pages: PageJourney[] = [];
  const reports: JourneyReport[] = [];

  for (const { id, label, lead = "", steps } of journeys) {
    // The id is the step's address in the page's URL: `#<id>-<step>`, beside `#map` and `#f-<file>`.
    if (!/^[a-z][a-z0-9]*$/u.test(id) || id === "map" || pages.some((page) => page.id === id))
      throw new MapError(
        `journey ${quoted(id)}: an id is lowercase letters and digits, a letter first, used once, and not "map"`,
      );

    const imports: number[] = [];
    let measured = 0;

    const backed = steps.map((step, position): PageStep => {
      const where = `journey ${quoted(id)}, step ${position + 1} (${step.from} -> ${step.to})`;
      const from = index.get(step.from);
      const to = index.get(step.to);

      if (from === undefined || to === undefined)
        throw new MapError(
          `${where}: ${quoted(from === undefined ? step.from : step.to)} is not on the map`,
        );

      const base = { from, to, say: step.say, when: step.when ?? "" };

      if (step.proof === undefined) {
        const link = links.get(`${step.from}\n${step.to}`);

        if (link === undefined)
          throw new MapError(`${where}: no measured link backs it, and it states no proof`);

        const [, , kind = "import", at = ""] = link;

        measured += 1;

        if (kind === "import" && at !== "") imports.push(position + 1);

        return { ...base, at };
      }

      const [path, text] = step.proof;
      const source = read(path);

      if (source === null)
        throw new MapError(
          `${where}: cannot read ${quoted(path)}; pass the measured tree as --root`,
        );

      const line = source.split("\n").findIndex((each) => each.includes(text));

      if (line === -1) throw new MapError(`${where}: ${path} no longer says ${quoted(text)}`);

      return { ...base, at: `${path}:${line + 1}` };
    });

    if (imports.length > 0)
      notes.push(
        `journey ${quoted(id)}: step(s) ${imports.join(", ")} show an import line, which tells who uses whom, not what happens: give each a proof`,
      );

    pages.push({ id, label, lead, steps: backed });
    reports.push({ id, steps: steps.length, measured });
  }

  return { pages, reports };
}

function contractBand(bands: readonly BandConfig[], ref: number | string): number {
  if (Number.isInteger(ref)) {
    const at = Number(ref);

    if (at < 0 || at >= bands.length) {
      throw new MapError(`a contract names band ${at}, and this view has ${bands.length} band(s)`);
    }

    return at;
  }

  const found = bands.findIndex((band) => band.label === ref);

  if (found === -1) throw new MapError(`a contract names an unknown band ${quoted(String(ref))}`);

  return found;
}

type Judge = {
  readonly bands: readonly BandConfig[];
  readonly contracts: readonly {
    readonly band: number;
    readonly files: readonly string[];
    readonly level: Level;
  }[];
  readonly overrides: readonly OverrideConfig[];
  readonly layers: boolean;
};

/** The verdict of one link in one view, in the order references/config.md states. */
export function judge(rules: Judge, from: Place, to: Place): Level {
  const [fromPath, fromBand, fromColumn] = from;
  const [toPath, toBand, toColumn] = to;

  for (const override of rules.overrides) {
    if (globMatch(override.from ?? "**", fromPath) && globMatch(override.to ?? "**", toPath)) {
      return LEVEL[override.verdict];
    }
  }

  if (dirname(fromPath) === dirname(toPath)) return LEVEL.ok;

  if (fromBand === toBand) {
    if (fromColumn === toColumn) return LEVEL.ok;

    const contract = rules.contracts.find((candidate) => candidate.band === fromBand);

    if (contract === undefined) return LEVEL.ok;

    const column = rules.bands[toBand]?.dirs[toColumn] ?? ".";
    const doors = contract.files.map((file) => (column === "." ? file : `${column}/${file}`));

    return doors.includes(toPath) ? LEVEL.ok : contract.level;
  }

  if (rules.layers) return toBand > fromBand ? LEVEL.ok : LEVEL.bad;

  return LEVEL.ok;
}

/** The page's data and the build report. Throws a MapError when the config contradicts itself or the code. */
export function buildMap(graph: Graph, config: MapConfig, read: ReadSource = () => null): BuiltMap {
  const notes: string[] = [];
  const { sizes, edges, off, groups } = drawnFiles(graph, config, notes);
  const order = [...sizes.keys()].toSorted((a, b) => byCodePoint(a, b));
  const index = new Map(order.map((path, position) => [path, position] as const));
  const splits = config.splits ?? {};

  for (const path of Object.keys(splits))
    if (!index.has(path)) notes.push(`split names an unknown file ${quoted(path)}`);

  const nodes: PageNode[] = order.map((path) => {
    const group = groups.get(path);
    const split = splits[path];

    const node: Mutable<PageNode> = { s: sizes.get(path) ?? 0 };

    if (group !== undefined) {
      node.g = group.count;
      node.gl = group.label;
    }

    if (split !== undefined) node.split = split;

    return node;
  });

  const viewConfigs: readonly ViewConfig[] = config.views ?? [
    { id: "tree", label: config.viewLabel ?? "Tree" },
  ];

  const newIndex = new Map<string, number>();

  for (const view of viewConfigs) {
    for (const item of view.new ?? []) {
      if (newIndex.has(item.path)) continue;
      newIndex.set(item.path, nodes.length);
      nodes.push({ s: 0, new: item.why ?? "" });
    }
  }

  const pieces = Object.entries(config.pieces ?? {});

  for (const [id, piece] of pieces) {
    if (index.has(id)) throw new MapError(`the piece ${quoted(id)} has the path of a file`);
    index.set(id, nodes.length);
    nodes.push({ s: 0, piece: [piece.label, piece.what ?? ""] });
  }

  const views: PageView[] = [];
  const judges: Judge[] = [];
  const place: (Place | null)[][] = [];
  const reportViews: ViewReport[] = [];

  for (const view of viewConfigs) {
    const moves = view.moves ?? [];
    const hits = moves.map(() => 0);

    const paths: (string | null)[] = [
      ...order.map((path) => movedPath(path, moves, hits)),
      ...Array.from(newIndex, () => null),
      ...pieces.map(([id]) => (view.lanes === undefined ? null : id)),
    ];

    for (const item of view.new ?? []) {
      const at = newIndex.get(item.path);

      if (at !== undefined) paths[at] = item.path;
    }

    const counted = new Map<string, number>();

    for (const path of paths) if (path !== null) counted.set(path, (counted.get(path) ?? 0) + 1);

    const clash = [...counted]
      .flatMap(([path, count]) => (count > 1 ? [path] : []))
      .toSorted((a, b) => byCodePoint(a, b));

    if (clash.length > 0) {
      throw new MapError(
        `view ${quoted(view.id)}: several files land on the same path: ${clash.slice(0, 5).join(", ")}`,
      );
    }

    for (const [position, count] of hits.entries()) {
      if (count === 0)
        notes.push(
          `view ${quoted(view.id)}: move ${quoted(moves[position]?.[0] ?? "")} matched no file`,
        );
    }

    const { bands, slots } =
      view.lanes === undefined
        ? resolveBands(view, paths, notes)
        : resolveLanes(view, view.lanes, paths, notes);

    const rules = view.rules ?? {};

    judges.push({
      bands,
      layers: rules.layers === true,
      overrides: rules.overrides ?? [],
      contracts: (rules.contracts ?? []).map((contract) => ({
        band: contractBand(bands, contract.band),
        files: contract.files,
        level: LEVEL[contract.verdict ?? "warn"],
      })),
    });

    const pageView: Mutable<PageView> = {
      id: view.id,
      label: view.label ?? view.id,
      bands: bands.map((band, position) => ({
        label: band.label ?? "",
        role: band.role ?? "",
        columns: band.columns === true,
        dirs: band.dirs,
        rootLabel: band.rootLabel ?? "",
        mine: view.lanes?.[position]?.mine === true,
      })),
      phases: view.lanes === undefined ? null : (view.phases ?? []),
      roles: view.roles ?? {},
      layers: rules.layers === true,
      judges:
        rules.layers === true ||
        (rules.contracts ?? []).length > 0 ||
        (rules.overrides ?? []).length > 0,
      contracts: (judges.at(-1)?.contracts ?? []).map(({ band, files }) => ({ band, files })),
      overrides: (rules.overrides ?? []).map((override) => ({
        from: override.from ?? "**",
        to: override.to ?? "**",
        level: LEVEL[override.verdict],
      })),
      feedback: view.feedback === true,
      note: view.note ?? "",
    };

    if (view.rulesText !== undefined) pageView.rulesText = view.rulesText;

    views.push(pageView);

    place.push(
      paths.map((path, position) => {
        const slot = slots[position];

        return path === null || slot === null || slot === undefined
          ? null
          : [path, slot[0], slot[1]];
      }),
    );

    const stays = order.filter((path, position) => paths[position] === path).length;

    reportViews.push({
      id: view.id,
      counts: [0, 0, 0],
      moved: moves.length > 0 ? order.length - stays : null,
      stays,
      worst: [],
    });
  }

  for (const [position, path] of order.entries()) {
    const node: Mutable<PageNode> | undefined = nodes[position];

    if (node !== undefined && place.every((view) => view[position] === null)) node.p = path;
  }

  const pageEdges: number[][] = [];
  const proofs: (readonly [LinkKind, string])[] = [];

  for (const [from, to, kind = "import", at = ""] of edges) {
    const source = index.get(from);
    const target = index.get(to);

    if (source === undefined || target === undefined) continue;

    const levels = judges.map((rules, view) => {
      const a = place[view]?.[source];
      const b = place[view]?.[target];

      // The rules speak of imports: a file may start or name another across any border.
      return kind !== "import" || a === null || a === undefined || b === null || b === undefined
        ? LEVEL.ok
        : judge(rules, a, b);
    });

    pageEdges.push([source, target, ...levels]);
    proofs.push([kind, at]);
  }

  const offPaths = [...new Set(off.flatMap(([from, to]) => [from, to]))].filter(
    (path) => !index.has(path),
  );

  const anyIndex = new Map([
    ...index,
    ...offPaths.map((path, position) => [path, nodes.length + position] as const),
  ]);

  const journeys = backedJourneys(config.journeys ?? [], edges, index, read, notes);

  const startId = config.start ?? views.at(-1)?.id;
  const found = views.findIndex((view) => view.id === startId);
  const startIndex = found === -1 ? views.length - 1 : found;

  const data: PageData = {
    meta: {
      title: config.title ?? "Architecture map",
      root: config.root ?? (graph.root === undefined || graph.root === "" ? "" : `${graph.root}/`),
      unit: config.unit ?? graph.unit ?? "lines",
      lang: config.lang ?? "en",
      start: startIndex,
      links: config.links ?? [],
      note: config.note ?? "",
      source: config.source ?? "",
    },
    strings: config.strings ?? {},
    views,
    nodes,
    place,
    edges: pageEdges,
    proofs,
    off: {
      paths: offPaths,
      edges: off.map(([from, to]) => [anyIndex.get(from) ?? -1, anyIndex.get(to) ?? -1]),
    },
    journeys: journeys.pages,
  };

  const report: MapReport = {
    files: nodes.filter(
      (node) => node.new === undefined && node.g === undefined && node.piece === undefined,
    ).length,
    links: pageEdges.length,
    journeys: journeys.reports,
    notes,
    views: reportViews.map((view, position) => {
      const counts: [number, number, number] = [0, 0, 0];
      const worst = new Map<string, number>();

      for (const edge of pageEdges) {
        const level = edge[2 + position] ?? 0;
        const sourcePlace = place[position]?.[edge[0] ?? -1];

        counts[level === 2 ? 2 : level === 1 ? 1 : 0] += 1;

        if (level > 0 && sourcePlace)
          worst.set(sourcePlace[0], (worst.get(sourcePlace[0]) ?? 0) + 1);
      }

      return {
        ...view,
        counts,
        worst: [...worst].toSorted((a, b) => b[1] - a[1] || byCodePoint(a[0], b[0])).slice(0, 5),
      };
    }),
  };

  return { data, report };
}

const PREVIEW_HEAD =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<style>body{margin:0}img{max-width:100%}</style></head><body>";

const escapeTitle = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** The page: the template with the data, the title, and the config's fonts and CSS laid in. */
export function renderPage(template: string, data: PageData, config: MapConfig): string {
  if (!template.includes("/*DATA*/null"))
    throw new MapError("the template has no /*DATA*/null placeholder");

  const payload = JSON.stringify(data).replaceAll("</", String.raw`<\/`);
  const name = config.name ?? config.title ?? "Architecture map";
  let html = template.replace("/*DATA*/null", () => payload);

  html = html.replace(/<title>[\s\S]*?<\/title>/u, () => `<title>${escapeTitle(name)}</title>`);

  if (config.fonts !== undefined) {
    const fonts = config.fonts;

    html = html.replace(
      /(<link rel="stylesheet" href=")[^"]*(")/u,
      (_match, open: string, close: string) => open + fonts + close,
    );
  }

  if (config.css !== undefined) html = html.replace("/*EXTRA-CSS*/", () => config.css ?? "");

  return html;
}

/** A standalone copy with its own document shell, to open over a local HTTP server. */
export function previewPage(html: string): string {
  return `${PREVIEW_HEAD}${html}</body></html>`;
}

/** The report as the build prints it. */
export function reportLines(report: MapReport): string[] {
  const lines = report.notes.map((note) => `  note: ${note}`);

  for (const view of report.views) {
    const [ok, warn, bad] = view.counts;
    let line = `  view ${quoted(view.id)}: ok ${ok}, warn ${warn}, bad ${bad}`;

    if (view.moved !== null) line += `; ${view.moved} file(s) moved, ${view.stays} stay`;
    lines.push(line);

    if (view.worst.length > 0) {
      lines.push(
        `    most links to fix: ${view.worst.map(([path, count]) => `${path} (${count})`).join(", ")}`,
      );
    }
  }

  for (const { id, steps, measured } of report.journeys)
    lines.push(
      `  journey ${quoted(id)}: ${steps} step(s), ${measured} on a measured link, ${steps - measured} on a text of the code`,
    );

  return lines;
}
