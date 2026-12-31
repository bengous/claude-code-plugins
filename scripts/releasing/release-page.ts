/**
 * The page a release gets under the repository's *Releases* on GitHub. A release is one move of `main`, whatever the
 * number of plugins it updates: one page, titled by its day, on a tag of its own, that says which plugins changed, which
 * joined the marketplace and which left it. What each version changed in full stays in the plugin's `CHANGELOG.md`,
 * which the page links to at the version's own tag.
 */

import { gitReadSync } from "../../tools/platform/git.ts";
import { quote } from "../ci/owner-brief.ts";
import type { PluginDir } from "../lib/plugin-sources.ts";
import { CHANGELOG, type IsoDate, type Semver, semverOf } from "./changelog.ts";
import {
  type CatalogEntry,
  catalogAt,
  type CommitId,
  descriptionAt,
  marketplaceAt,
  type MarketplaceName,
  type SourceDir,
  type Version,
} from "./check-plugin-bumps.ts";

/** An annotated tag's name: `<marketplace name>-v<x.y.z>` for a plugin's version, `release-<date>` for a release's page. */
export type TagName = string & { readonly __brand: "TagName" };

/** A version a release brings to a plugin's users. */
export interface PluginUpdate {
  readonly name: MarketplaceName;
  readonly source: SourceDir;
  readonly tag: TagName;
  /** The version `main` held, null for a plugin new since. */
  readonly from: Version | null;
  readonly version: Semver;
  /** The changelog's sections newer than `from`. */
  readonly notes: string;
  /** Claude's line on the bump, null for a version no plan judged. */
  readonly summary: string | null;
}

/** Where `main` moves from and to, on which day, and the address of the repository on GitHub. */
export interface Publication {
  readonly shipped: CommitId;
  readonly head: CommitId;
  readonly date: IsoDate;
  readonly url: string;
}

export interface Page {
  readonly tag: TagName;
  readonly title: string;
  readonly notes: string;
}

type Kind = "breaking" | "feature" | "fix" | "internal";

const HEADINGS: Readonly<Record<Kind, string>> = {
  breaking: "Breaking changes",
  feature: "New features",
  fix: "Improvements and fixes",
  internal: "Internal changes only",
};

const ADDED = /^### Added$/mu;

/** What the changelog section of a version that changes nothing for a user starts with (`release-plan.ts`). */
const INTERNAL = "Internal changes only:";

function gitOf(repo: PluginDir, args: readonly string[]): string {
  return gitReadSync(["-C", repo, ...args], { raw: true });
}

/**
 * What a version means to who uses the plugin, read as `release-plan.ts` has the level judged: under 0.x a breaking
 * change raises the minor number, and a new feature the patch one, which the changelog's *Added* then tells.
 */
function kindOf({ from, version, notes }: PluginUpdate): Kind {
  const held = from === null ? null : semverOf(from);
  const [major, minor] = version.split(".");
  const [heldMajor, heldMinor] = held?.split(".") ?? [major, minor];

  if (major !== heldMajor || (major === "0" && minor !== heldMinor)) return "breaking";

  if (minor !== heldMinor || ADDED.test(notes)) return "feature";

  const [, ...bodies] = notes.split(/^## .*$/mu);

  return bodies.every((body) => body.trimStart().startsWith(INTERNAL)) ? "internal" : "fix";
}

const bullets = (lines: readonly string[]): readonly string[] => lines.map((line) => `- ${line}`);

/** The first free tag of the day: a second release can follow by hand, a revert shipped at once. */
function tagOf(repo: PluginDir, date: IsoDate): TagName {
  const first = `release-${date}`;
  const taken = new Set(gitOf(repo, ["tag", "--list", `${first}*`]).split("\n"));
  let name = first;

  for (let nth = 2; taken.has(name); nth += 1) name = `${first}.${nth}`;

  // SAFETY: the brand states a release's tag, `release-` and a checked date, its number after it from the second on.
  return name as TagName;
}

/** The page's part on the plugins of one kind, `lines` empty when it has none. */
interface Section {
  readonly heading: string;
  readonly lines: readonly string[];
}

function namesIn(entries: readonly CatalogEntry[]): ReadonlySet<MarketplaceName> {
  return new Set(entries.map(({ name }) => name));
}

function updatesSection(url: string, updated: readonly PluginUpdate[], kind: Kind): Section {
  const lines = updated.flatMap((update) => {
    if (kindOf(update) !== kind) return [];

    const { name, version, tag, source, summary } = update;
    const linked = `**${name}** [${version}](${url}/blob/${tag}/${source}/${CHANGELOG})`;

    return [kind === "internal" || summary === null ? linked : `${linked}: ${quote(summary)}`];
  });

  // Nothing to read in the internal ones: a single line names them all.
  return {
    heading: HEADINGS[kind],
    lines: kind === "internal" && lines.length > 0 ? [lines.join(", ")] : bullets(lines),
  };
}

function addedSection(
  repo: PluginDir,
  head: CommitId,
  address: string,
  added: readonly CatalogEntry[],
): Section {
  return {
    heading: "New plugins",
    lines: bullets(
      added.map(({ name, source }) => {
        const linked = `**[${name}](${address}/${source})**`;
        const description = quote(descriptionAt(repo, head, source), Infinity);

        return description === "" ? linked : `${linked}: ${description}`;
      }),
    ),
  };
}

function removedSection(
  repo: PluginDir,
  head: CommitId,
  address: string,
  removed: readonly CatalogEntry[],
): Section {
  const lines = removed.map(({ name }) => {
    const archive = `archive/${name}`;
    const kept = gitOf(repo, ["ls-tree", "--name-only", head, "--", `${archive}/README.md`]);

    return kept === ""
      ? `**${name}**`
      : `**${name}**: [why, and what replaces it](${address}/${archive})`;
  });

  const uninstall = `An installed copy no longer loads. To delete its files: \`claude plugin uninstall <plugin>@${marketplaceAt(repo, head)}\`.`;

  return {
    heading: "Removed plugins",
    lines: lines.length === 0 ? [] : [...bullets(lines), "", uninstall],
  };
}

/** The release's page; null when `main` moves with no plugin updated, added or removed, which no user sees. */
export function pageOf(
  repo: PluginDir,
  { shipped, head, date, url }: Publication,
  updates: readonly PluginUpdate[],
): Page | null {
  const [before, after] = [catalogAt(repo, shipped), catalogAt(repo, head)];
  const [held, listed] = [namesIn(before), namesIn(after)];
  const moved = new Map(updates.map((update) => [update.name, update]));

  // In the marketplace's order: the dry run and the release list a plan's bumps in two different ones.
  const updated = after.flatMap(({ name }) => {
    const update = moved.get(name);

    return update === undefined || !held.has(name) ? [] : [update];
  });

  const added = after.filter(({ name }) => !held.has(name));
  const removed = before.filter(({ name }) => !listed.has(name));

  const counts = [
    { count: updated.length, what: "updated" },
    { count: added.length, what: "added" },
    { count: removed.length, what: "removed" },
  ].flatMap(({ count, what }) => (count === 0 ? [] : [`${count} ${what}`]));

  if (counts.length === 0) return null;

  const tag = tagOf(repo, date);
  const address = `${url}/tree/${tag}`;

  const sections = [
    updatesSection(url, updated, "breaking"),
    removedSection(repo, head, address, removed),
    addedSection(repo, head, address, added),
    updatesSection(url, updated, "feature"),
    updatesSection(url, updated, "fix"),
    updatesSection(url, updated, "internal"),
  ].flatMap(({ heading, lines }) =>
    lines.length === 0 ? [] : [`## ${heading}\n\n${lines.join("\n")}`],
  );

  return {
    tag,
    title: tag.replace("release-", "Release "),
    notes: [
      `Plugins: ${counts.join(", ")}. A version links to its changelog.`,
      ...sections,
      `To update: in Claude Code, open \`/plugin\`, tab *Marketplaces*, select \`${marketplaceAt(repo, head)}\`, then *Update marketplace*.`,
    ].join("\n\n"),
  };
}
