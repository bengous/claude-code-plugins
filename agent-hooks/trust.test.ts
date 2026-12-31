import { expect, test } from "bun:test";

import { trustKey } from "./trust.ts";

test("a Windows path is looked up as Claude Code writes it, with forward slashes", () => {
  expect(trustKey(String.raw`D:\work\repo`, "\\")).toBe("D:/work/repo");
  expect(trustKey(String.raw`/srv/a\b`, "/")).toBe(String.raw`/srv/a\b`);
});
