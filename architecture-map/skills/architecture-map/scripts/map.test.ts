import { describe, expect, test } from "bun:test";

import {
  buildMap,
  type Graph,
  judge,
  LEVEL,
  type LinkKind,
  MapError,
  type MapConfig,
  movedPath,
  previewPage,
  renderPage,
  reportLines,
  resolveBands,
  type StepConfig,
} from "./map.ts";

const GRAPH: Graph = {
  root: "shop",
  unit: "lines",
  nodes: [
    { path: "core/app.py", size: 100 },
    { path: "core/db.py", size: 50 },
    { path: "orders/api.py", size: 10 },
    { path: "orders/store.py", size: 80 },
    { path: "billing/pay.py", size: 40 },
    { path: "migrations/0001.py", size: 30 },
    { path: "migrations/0002.py", size: 20 },
    { path: "pkg/__init__.py", size: 0 },
  ],
  edges: [
    ["core/app.py", "orders/store.py"],
    ["orders/store.py", "core/db.py"],
    ["billing/pay.py", "orders/api.py"],
    ["billing/pay.py", "orders/store.py"],
    ["migrations/0002.py", "migrations/0001.py"],
    ["migrations/0001.py", "core/db.py"],
    ["orders/store.py", "core/db.py"],
  ],
};

const LAYERED: MapConfig = {
  views: [
    {
      id: "today",
      bands: [
        { label: "modules", dirs: ["orders", "billing"], columns: true },
        { label: "core", dirs: ["core"] },
      ],
      rules: { layers: true, contracts: [{ band: "modules", files: ["api.py"] }] },
    },
  ],
};

describe("movedPath", () => {
  test("a folder destination keeps what follows the pattern's fixed prefix", () => {
    const hits = [0, 0];

    expect(movedPath("core/app.py", [["core/{app,admin}.py", "app/"]], hits)).toBe("app/app.py");
    expect(movedPath("src/core/a/b.ts", [["src/core/**", "kernel/"]], hits)).toBe("kernel/a/b.ts");
    expect(movedPath("src/x.ts", [["src/**", "./"]], hits)).toBe("x.ts");
  });

  test("a file destination is the new full path, the first match wins, and hits are counted", () => {
    const hits = [0, 0];

    const moves = [
      ["a/*.py", "b/renamed.py"],
      ["a/**", "c/"],
    ] as const;

    expect(movedPath("a/x.py", moves, hits)).toBe("b/renamed.py");
    expect(movedPath("a/d/y.py", moves, hits)).toBe("c/d/y.py");
    expect(movedPath("z.py", moves, hits)).toBe("z.py");
    expect(hits).toEqual([1, 1]);
  });
});

describe("resolveBands", () => {
  test("the longest folder wins, and files outside every band land in a last band with a note", () => {
    const notes: string[] = [];
    const view = { id: "v", bands: [{ dirs: ["a"] }, { dirs: ["a/b"] }] };
    const { bands, slots } = resolveBands(view, ["a/x.ts", "a/b/y.ts", "c/z.ts", null], notes);

    expect(slots).toEqual([[0, 0], [1, 0], [2, 0], null]);
    expect(bands.at(-1)?.dirs).toEqual(["c"]);
    expect(notes).toHaveLength(1);
  });

  test("without declared bands, one band of columns, one per top folder, and no note", () => {
    const notes: string[] = [];
    const { bands, slots } = resolveBands({ id: "v" }, ["a/x.ts", "b/y.ts", "root.ts"], notes);

    expect(bands).toEqual([{ label: "", dirs: [".", "a", "b"], columns: true }]);
    expect(slots).toEqual([
      [0, 1],
      [0, 2],
      [0, 0],
    ]);
    expect(notes).toEqual([]);
  });
});

describe("judge", () => {
  const rules = {
    bands: [{ dirs: ["app"] }, { dirs: ["orders", "billing"] }, { dirs: ["kernel"] }],
    contracts: [{ band: 1, files: ["api.py"], level: LEVEL.warn }],
    overrides: [{ from: "kernel/**", to: "kernel/legacy.py", verdict: "bad" as const }],
    layers: true,
  };

  test("an override wins over every other rule", () => {
    expect(judge(rules, ["kernel/a.py", 2, 0], ["kernel/legacy.py", 2, 0])).toBe(LEVEL.bad);
  });

  test("two files of one folder are ok", () => {
    expect(judge(rules, ["orders/a.py", 1, 0], ["orders/b.py", 1, 0])).toBe(LEVEL.ok);
  });

  test("between two folders of a band with a contract, only the contract file is ok", () => {
    expect(judge(rules, ["billing/pay.py", 1, 1], ["orders/api.py", 1, 0])).toBe(LEVEL.ok);
    expect(judge(rules, ["billing/pay.py", 1, 1], ["orders/store.py", 1, 0])).toBe(LEVEL.warn);
  });

  test("with layers, downward is ok and upward is bad", () => {
    expect(judge(rules, ["app/main.py", 0, 0], ["kernel/db.py", 2, 0])).toBe(LEVEL.ok);
    expect(judge(rules, ["kernel/db.py", 2, 0], ["app/main.py", 0, 0])).toBe(LEVEL.bad);
  });
});

describe("buildMap", () => {
  test("judges every link and reports per view", () => {
    const { data, report } = buildMap(GRAPH, LAYERED);
    const counts = report.views[0]?.counts;

    expect(report.links).toBe(6);
    expect(counts).toEqual([3, 1, 2]);
    expect(data.meta.root).toBe("shop/");
    expect(data.views[0]?.judges).toBe(true);
    expect(report.views[0]?.worst[0]).toEqual(["billing/pay.py", 1]);
  });

  test("a link is kept once, and drop and collapse reshape the files and their links", () => {
    const { data, report } = buildMap(GRAPH, {
      drop: [{ match: "**/__init__.py", maxSize: 1 }],
      collapse: [{ match: "migrations/**", into: "migrations/all", label: "all/" }],
    });

    const group = data.nodes.find((node) => node.g !== undefined);

    expect(report.files).toBe(5);
    expect(group).toEqual({ s: 50, g: 2, gl: "all/" });
    expect(report.links).toBe(5);
    expect(data.views[0]?.judges).toBe(false);
  });

  test("moves, files to create and notes for what the graph does not back", () => {
    const { data, report } = buildMap(GRAPH, {
      splits: { "ghost.py": ["a"] },
      views: [
        {
          id: "proposal",
          moves: [
            ["core/app.py", "app/"],
            ["nothing/*", "x/"],
          ],
          new: [{ path: "billing/api.py", why: "a contract" }],
        },
      ],
    });

    const paths = data.place[0]?.flatMap((slot) => (slot === null ? [] : [slot[0]]));

    expect(paths).toContain("app/app.py");
    expect(paths).toContain("billing/api.py");
    expect(data.nodes.at(-1)).toEqual({ s: 0, new: "a contract" });
    expect(report.views[0]?.moved).toBe(1);
    expect(report.notes).toHaveLength(2);
  });

  test("two files moved onto one path, or an unknown band, is an error", () => {
    expect(() =>
      buildMap(GRAPH, { views: [{ id: "v", moves: [["core/*.py", "core/same.py"]] }] }),
    ).toThrow(MapError);
    expect(() =>
      buildMap(GRAPH, {
        views: [{ id: "v", rules: { contracts: [{ band: "missing", files: ["api.py"] }] } }],
      }),
    ).toThrow(MapError);
  });

  test("starts on the named view, else on the last one", () => {
    const views = [{ id: "a" }, { id: "b" }];

    expect(buildMap(GRAPH, { views }).data.meta.start).toBe(1);
    expect(buildMap(GRAPH, { views, start: "a" }).data.meta.start).toBe(0);
  });
});

describe("renderPage", () => {
  const template =
    '<title>x</title><link rel="stylesheet" href="old"><style>/*EXTRA-CSS*/</style><script>const D=/*DATA*/null;</script>';

  test("lays in the data, the escaped title, the fonts and the CSS", () => {
    const { data } = buildMap(GRAPH, { title: "A </script> & B" });
    const html = renderPage(template, data, { name: "Shop <map>", fonts: "new", css: "body{}" });

    expect(html).toContain("<title>Shop &lt;map></title>");
    expect(html).toContain('href="new"');
    expect(html).toContain("<style>body{}</style>");
    expect(html).not.toContain("A </script>");
    expect(html).toContain(String.raw`A <\/script>`);
  });

  test("refuses a template without the data placeholder", () => {
    const { data } = buildMap(GRAPH, {});

    expect(() => renderPage("<title>x</title>", data, {})).toThrow(MapError);
  });

  test("the preview wraps the page in its own document", () => {
    expect(previewPage("<p>x</p>")).toStartWith("<!doctype html>");
  });
});

test("reportLines names notes, counts and the worst files", () => {
  const { report } = buildMap(GRAPH, LAYERED);
  const lines = reportLines(report);

  expect(lines[0]).toBe(
    '  note: view "today": 3 file(s) fit no band, shown in "other": migrations, pkg',
  );
  expect(lines[1]).toBe('  view "today": ok 3, warn 1, bad 2');
  expect(lines[2]).toBe(
    "    most links to fix: billing/pay.py (1), core/app.py (1), migrations/0001.py (1)",
  );
});

describe("config errors and merges", () => {
  test("a collapse onto a file of the graph stops the build", () => {
    expect(() =>
      buildMap(GRAPH, { collapse: [{ match: "migrations/**", into: "core/db.py" }] }),
    ).toThrow(MapError);
  });

  test("two collapses onto one path share the tile", () => {
    const { data } = buildMap(GRAPH, {
      collapse: [
        { match: "migrations/0001.py", into: "migrations/all" },
        { match: "migrations/0002.py", into: "migrations/all" },
      ],
    });

    expect(data.nodes.find((node) => node.g !== undefined)).toEqual({ s: 50, g: 2, gl: "all/" });
  });

  test("a contract naming a band past the last one stops the build", () => {
    expect(() =>
      buildMap(GRAPH, {
        views: [
          {
            id: "v",
            bands: [{ dirs: ["core"] }],
            rules: { contracts: [{ band: 3, files: ["api.py"] }] },
          },
        ],
      }),
    ).toThrow(MapError);
  });

  test("a view's overrides reach the page, so its rules can be described", () => {
    const { data } = buildMap(GRAPH, {
      views: [{ id: "v", rules: { overrides: [{ from: "core/**", verdict: "bad" }] } }],
    });

    expect(data.views[0]?.judges).toBe(true);
    expect(data.views[0]?.overrides).toEqual([{ from: "core/**", to: "**", level: 2 }]);
  });
});

const LANES: MapConfig = {
  pieces: { "you/card": { label: "Your card", what: "What you pay with." } },
  views: [
    {
      id: "moments",
      phases: ["Order", "Pay"],
      lanes: [
        { label: "You", mine: true, cells: { Pay: ["you/*"] } },
        { label: "Code", cells: { Order: ["orders/**", "**"], Pay: ["billing/*"] } },
      ],
    },
  ],
};

const placed = (data: ReturnType<typeof buildMap>["data"], path: string) =>
  data.place[0]?.find((place) => place?.[0] === path)?.slice(1);

describe("lanes", () => {
  test("each file goes to the cell of its most precise glob, a piece among them", () => {
    const { data, report } = buildMap(GRAPH, LANES);

    expect(placed(data, "orders/api.py")).toEqual([1, 0]);
    expect(placed(data, "billing/pay.py")).toEqual([1, 1]);
    expect(placed(data, "core/db.py")).toEqual([1, 0]);
    expect(placed(data, "you/card")).toEqual([0, 1]);
    expect(data.views[0]?.phases).toEqual(["Order", "Pay"]);
    expect(data.views[0]?.bands.map((band) => band.mine)).toEqual([true, false]);
    expect(data.nodes.at(-1)).toEqual({ s: 0, piece: ["Your card", "What you pay with."] });
    expect(report.files).toBe(8);
    expect(report.notes).toEqual([]);
  });

  test("a file in no lane and a glob that places none are said, and the file keeps its name", () => {
    const { data, report } = buildMap(GRAPH, {
      views: [
        {
          id: "v",
          phases: ["Now"],
          lanes: [{ label: "Code", cells: { Now: ["orders/*", "gone/*"] } }],
        },
      ],
    });

    expect(report.notes).toEqual([
      'view "v": 6 file(s) in no lane, left out: billing/pay.py, core/app.py, core/db.py, migrations/0001.py, migrations/0002.py, pkg/__init__.py',
      'view "v": lane globs that place no file: gone/*',
    ]);
    expect(data.nodes[0]?.p).toBe("billing/pay.py");
    expect(data.nodes.filter((node) => node.p === undefined)).toHaveLength(2);
  });

  test("lanes without phases, an unknown phase, or beside bands or rules, stop the build", () => {
    const lanes = [{ label: "Code", cells: { Now: ["**"] } }];

    expect(() => buildMap(GRAPH, { views: [{ id: "v", lanes }] })).toThrow('need "phases"');
    expect(() => buildMap(GRAPH, { views: [{ id: "v", phases: ["Then"], lanes }] })).toThrow(
      'unknown phase "Now"',
    );
    expect(() =>
      buildMap(GRAPH, { views: [{ id: "v", phases: ["Now"], lanes, bands: [] }] }),
    ).toThrow('no "bands"');
  });

  test("a piece with the path of a file stops the build", () => {
    expect(() => buildMap(GRAPH, { pieces: { "core/db.py": { label: "x" } } })).toThrow(MapError);
  });
});

describe("what a link carries", () => {
  const nodes = ["ci.yml", "a.ts", "b.ts", "c.ts", "c.test.ts"].map((path) => ({ path, size: 1 }));

  const graph: Graph = {
    nodes,
    edges: [
      ["ci.yml", "a.ts", "run", "ci.yml:7"],
      ["a.ts", "b.ts", "import", "a.ts:1"],
      ["b.ts", "c.ts", "import", "b.ts:2"],
      ["c.test.ts", "c.ts", "import", "c.test.ts:1"],
      ["c.ts", "ci.yml", "wake", "c.ts:3"],
    ],
  };

  test("its kind and its line reach the page, an import with no line by default", () => {
    expect(buildMap(graph, {}).data.proofs).toEqual([
      ["import", "a.ts:1"],
      ["import", "b.ts:2"],
      ["import", "c.test.ts:1"],
      ["wake", "c.ts:3"],
      ["run", "ci.yml:7"],
    ]);
    expect(buildMap(GRAPH, {}).data.proofs[0]).toEqual(["import", ""]);
  });

  test("keep narrows the map, and the uses that reach it from outside are kept aside", () => {
    const { data, report } = buildMap(graph, { keep: ["c.ts", "gone.ts"] });

    expect(report.files).toBe(1);
    expect(report.notes).toEqual(['keep "gone.ts" matched no file']);
    expect(data.off.paths.toSorted()).toEqual(["a.ts", "b.ts", "c.test.ts", "ci.yml"]);

    const named = (index: number) => (index === 0 ? "c.ts" : data.off.paths[index - 1]);

    // The wake of ci.yml by c.ts is no use of c.ts, and nothing here uses what c.ts wakes.
    expect(data.off.edges.map(([from, to]) => `${named(from)} > ${named(to)}`).toSorted()).toEqual([
      "a.ts > b.ts",
      "b.ts > c.ts",
      "c.test.ts > c.ts",
      "ci.yml > a.ts",
    ]);
  });

  test("the rules of a view judge imports alone", () => {
    const rules = { overrides: [{ verdict: "bad" }] } as const;
    const { report } = buildMap(graph, { views: [{ id: "v", rules }] });

    expect(report.views[0]?.counts).toEqual([2, 0, 3]);
  });
});

const journey = (steps: readonly StepConfig[], id = "pay"): MapConfig => ({
  ...LANES,
  journeys: [{ id, label: "How do I pay?", steps }],
});

const buildWith = (config: MapConfig, source: string | null) => () =>
  buildMap(GRAPH, config, () => source);

describe("journeys", () => {
  const step = { from: "billing/pay.py", to: "you/card", say: "It charges." };
  const proof = ["billing/pay.py", "charge("] as const;

  test("a step stands on a measured link, or on a text of the code, and shows its line", () => {
    const { data, report } = buildMap(
      GRAPH,
      journey([
        { from: "billing/pay.py", to: "orders/api.py", say: "It asks.", when: "signed in" },
        { ...step, proof },
      ]),
      (path) => (path === "billing/pay.py" ? "import x\n\nx.charge(1)\n" : null),
    );

    expect(data.journeys[0]?.steps.map(({ say, when, at }) => [say, when, at])).toEqual([
      ["It asks.", "signed in", ""],
      ["It charges.", "", "billing/pay.py:3"],
    ]);
    expect(reportLines(report).at(-1)).toBe(
      '  journey "pay": 2 step(s), 1 on a measured link, 1 on a text of the code',
    );
  });

  const linked: Graph = {
    nodes: GRAPH.nodes,
    edges: [["billing/pay.py", "orders/api.py", "import", "billing/pay.py:1"]],
  };

  const asks = { from: "billing/pay.py", to: "orders/api.py", say: "It asks." };
  const calls = { ...asks, proof: ["billing/pay.py", "api.ask("] as const };

  test("a proof shows its own line on a step a link backs, and stops the build when it is gone", () => {
    const { data, report } = buildMap(linked, journey([calls]), () => "import api\n\napi.ask(1)\n");

    expect(data.journeys[0]?.steps[0]?.at).toBe("billing/pay.py:3");
    expect(report.journeys).toEqual([{ id: "pay", steps: 1, measured: 0 }]);
    expect(report.notes.join()).not.toContain("import line");
    expect(() => buildMap(linked, journey([calls]), () => "import api\n")).toThrow(
      'step 1 (billing/pay.py -> orders/api.py): billing/pay.py no longer says "api.ask("',
    );
  });

  const noted = (kind: LinkKind) =>
    buildMap(
      { ...linked, edges: [["billing/pay.py", "orders/api.py", kind, "billing/pay.py:1"]] },
      journey([calls, asks]),
      () => "api.ask(1)",
    ).report.notes.filter((note) => note.includes("import line"));

  test("a step that shows an import line is named, one a start backs is not", () => {
    expect(noted("import")).toEqual([
      'journey "pay": step(s) 2 show an import line, which tells who uses whom, not what happens: give each a proof',
    ]);
    expect(noted("run")).toEqual([]);
  });

  test("a step nothing backs stops the build, and the message says which", () => {
    expect(buildWith(journey([step]), "")).toThrow(
      'journey "pay", step 1 (billing/pay.py -> you/card): no measured link backs it, and it states no proof',
    );
    expect(buildWith(journey([{ ...step, proof }]), "x.pay(1)")).toThrow(
      'no longer says "charge("',
    );
    expect(buildWith(journey([{ ...step, proof }]), null)).toThrow("--root");
    expect(buildWith(journey([{ ...step, to: "you/cash", proof }]), "charge(")).toThrow(
      '"you/cash" is not on the map',
    );
  });

  test("an id that would not make an address, or is taken, stops the build", () => {
    expect(() => buildMap(GRAPH, journey([], "How-to"))).toThrow(MapError);
    expect(() => buildMap(GRAPH, journey([], "map"))).toThrow(MapError);
    expect(() => buildMap(GRAPH, journey([], "2fa"))).toThrow("a letter first");
    expect(() =>
      buildMap(GRAPH, {
        journeys: [
          { id: "a", label: "", steps: [] },
          { id: "a", label: "", steps: [] },
        ],
      }),
    ).toThrow("used once");
  });
});
