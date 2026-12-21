import { expect, test } from "bun:test";

import { absoluteOf, isWithin } from "./paths.ts";

test.each([
  ["/work/repo", "docs/map", "/work/repo/docs/map"],
  ["/work/repo", "/elsewhere/map", "/elsewhere/map"],
  [String.raw`C:\work\repo`, "docs/map", String.raw`C:\work\repo` + "/docs/map"],
  [String.raw`C:\work\repo`, String.raw`C:\work\repo\docs\map`, String.raw`C:\work\repo\docs\map`],
  [String.raw`C:\work\repo`, "D:/maps/a", "D:/maps/a"],
  [String.raw`C:\work\repo`, String.raw`\\host\share\map`, String.raw`\\host\share\map`],
])("from %s, %s is %s", (cwd, path, absolute) => {
  expect(absoluteOf(cwd, path)).toBe(absolute);
});

test.each([
  ["/work/repo", "/work/repo", true],
  ["/work/repo", "/work/repo/docs/map", true],
  ["/work/repo", "/work/repository", false],
  [String.raw`C:\work\repo`, String.raw`C:\work\repo`, true],
  [String.raw`C:\work\repo`, String.raw`C:\work\repo\docs\map`, true],
  [String.raw`C:\work\repo`, String.raw`C:\work\repository`, false],
  [String.raw`C:\work\repo`, String.raw`D:\work\repo\docs\map`, false],
])("a session in %s holds %s: %p", (cwd, folder, isHeld) => {
  expect(isWithin(cwd, folder)).toBe(isHeld);
});
