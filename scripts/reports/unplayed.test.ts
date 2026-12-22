import { expect, test } from "bun:test";

import type { Gh } from "../ci/owner-mention.ts";
import { render, unplayedSince } from "./unplayed.ts";

const SINCE = new Date("2026-12-08T00:00:00Z");

const pull = (
  number: number,
  merged_at: string | null,
  body: string,
  title = `Pull ${number}`,
) => ({
  number,
  title,
  html_url: `u${number}`,
  updated_at: "2026-12-20T00:00:00Z",
  body,
  merged_at,
  merge_commit_sha: null,
  labels: [],
});

const PULLS = [
  pull(5, "2026-12-12T00:00:00Z", "Not played: the live session"),
  pull(4, "2026-12-11T00:00:00Z", "Not played: the workflow"),
  pull(3, "2026-12-10T00:00:00Z", "Not played: what 4 left", "chore(release): git@1.2.3 (#3)"),
  pull(2, null, "Not played: closed"),
  pull(1, "2026-12-07T00:00:00Z", "Not played: too old"),
  pull(6, "2026-12-10T00:00:00Z", "Not played: Windows"),
  pull(7, "2026-12-10T00:00:00Z", "Every case ran."),
];

const github: Gh = (args) => {
  const path = args.at(-1) ?? "";
  const played = { user: null, author_association: "OWNER", body: "Played: https://run/1" };

  if (path.includes("/pulls?")) return Promise.resolve(JSON.stringify(PULLS));

  return Promise.resolve(JSON.stringify([path.includes("/issues/4/") ? [played] : []]));
};

test("lists what merged since with a part no comment says was played, releases aside", async () => {
  const listed = await unplayedSince(github, SINCE);

  expect(render(listed, 14)).toBe(
    [
      "2 pull request(s) merged in the last 14 days hold a part no one has seen run.",
      "",
      "u6 Pull 6",
      "  - Windows",
      "",
      "u5 Pull 5",
      "  - the live session",
    ].join("\n"),
  );
});
