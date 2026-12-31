import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

import { buildMap, type Graph, type MapConfig, previewPage, renderPage } from "./map.ts";

const TEMPLATE = readFileSync(join(import.meta.dir, "..", "assets", "template.html"), "utf8");

const nothing = (): void => {};

const RECT = { left: 0, top: 0, width: 0, height: 0 };

/** The part of an element the page's script touches: what it holds is kept, how it looks is not. */
class FakeElement {
  childNodes: FakeElement[] = [];
  readonly style = { setProperty: nothing };
  readonly dataset = {};
  readonly classList = {
    add: nothing,
    remove: nothing,
    toggle: nothing,
    contains: (): boolean => false,
  };
  readonly parentNode = { getBoundingClientRect: () => RECT };
  readonly isConnected = false;
  readonly clientWidth = 0;
  readonly offsetHeight = 0;

  constructor(private text = "") {}

  get textContent(): string {
    return [this.text, ...this.childNodes.map((child) => child.textContent)]
      .filter((text) => text !== "")
      .join(" ");
  }

  set textContent(text: string) {
    this.text = text;
    this.childNodes = [];
  }

  get firstChild(): FakeElement | undefined {
    return this.childNodes[0];
  }

  get lastChild(): FakeElement | undefined {
    return this.childNodes.at(-1);
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.childNodes.push(
      ...nodes.map((node) => (node instanceof FakeElement ? node : new FakeElement(node))),
    );
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.childNodes = nodes;
  }

  setAttribute(): void {}
  addEventListener(): void {}
  querySelector(): null {
    return null;
  }
  querySelectorAll(): [] {
    return [];
  }
  getBoundingClientRect(): typeof RECT {
    return RECT;
  }
}

/** The sheet the page shows for a folder, one text per section, from the page's own script. */
function folderSheet(graph: Graph, config: MapConfig, folder: string): string[] {
  const html = renderPage(TEMPLATE, buildMap(graph, config).data, config);
  const script = /<script>(?<code>[\s\S]*)<\/script>/u.exec(html)?.groups?.["code"] ?? "";
  const byId = new Map<string, FakeElement>();

  const element = (id: string): FakeElement => {
    const known = byId.get(id) ?? new FakeElement();

    byId.set(id, known);

    return known;
  };

  const page = createContext({
    CSS: { escape: (text: string) => text },
    addEventListener: nothing,
    document: {
      addEventListener: nothing,
      body: new FakeElement(),
      createElement: () => new FakeElement(),
      getElementById: element,
    },
    location: { hash: "" },
    history: { replaceState: nothing },
    matchMedia: () => ({ matches: false }),
    window: {},
  });

  runInContext("class ResizeObserver { observe() {} }", page);
  runInContext(script, page);
  runInContext(`select({ t: "d", p: ${JSON.stringify(folder)} })`, page);

  return element("fiche").childNodes.map((section) => section.textContent);
}

test("the sheet of a folder lists apart what its files import, start, name and wake, and by whom", () => {
  const nodes = ["app/a.ts", "app/b.yml", "lib/c.ts", "ops/d.yml"].map((path) => ({
    path,
    size: 10,
  }));

  const graph: Graph = {
    nodes,
    edges: [
      ["app/a.ts", "lib/c.ts"],
      ["app/b.yml", "lib/c.ts", "run", "app/b.yml:3"],
      ["app/a.ts", "ops/d.yml", "name", "app/a.ts:4"],
      ["app/b.yml", "ops/d.yml", "wake", "app/b.yml:1"],
      ["ops/d.yml", "app/a.ts", "run", "ops/d.yml:2"],
      ["ops/d.yml", "app/b.yml", "run", "ops/d.yml:5"],
    ],
  };

  const layered: MapConfig = {
    views: [
      {
        id: "tree",
        bands: [
          { label: "Lib", dirs: ["lib"] },
          { label: "App", dirs: ["app"] },
          { label: "Ops", dirs: ["ops"] },
        ],
        rules: { layers: true },
      },
    ],
  };

  expect(folderSheet(graph, layered, "app").slice(1)).toEqual([
    "This folder starts lib/ 1",
    "This folder imports lib/ 1 · breaks a layer",
    "The end of its workflows starts ops/ 1",
    "This folder holds paths of ops/ 1",
    "This folder is started by ops/ 2",
  ]);
});

test("the page hides by itself what it marks hidden, with no help from the preview's own document", () => {
  const rule = "[hidden]{display:none!important}";

  expect(TEMPLATE).toContain(rule);
  expect(previewPage("")).not.toContain(rule);
});
