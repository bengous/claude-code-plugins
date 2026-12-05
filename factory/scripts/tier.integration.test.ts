import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { floorOf, gitTree, readRules } from "../templates/repo/.github/factory/tier.ts";

const ROOT = join(import.meta.dir, "../..");

describe("this repository's floor, read from its own tree", () => {
  const rules = readRules(join(ROOT, ".github/factory"), gitTree(ROOT));
  const floor = { ...rules, reverted: [] };

  test("holds a file the hook that keeps human-approved the owner's imports", () => {
    expect(rules.imports.kind).toBe("read");
    expect(
      floorOf([{ path: "agent-hooks/core/util/json.ts", previous: null, lines: 2 }], floor)?.reason,
    ).toBe("touches a file a sensitive file imports: agent-hooks/core/util/json.ts");
    expect(
      floorOf([{ path: "tools/platform/pure.ts", previous: null, lines: 2 }], floor),
    ).not.toBeNull();
  });

  test("lets a plugin file no sensitive file imports through", () => {
    expect(floorOf([{ path: "vellum/README.md", previous: null, lines: 2 }], floor)).toBeNull();
  });
});
