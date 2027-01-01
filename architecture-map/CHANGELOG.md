# Changelog

What each version of architecture-map changed for the person using it, newest first.

## 0.1.4 - 2027-01-01

### Changed

- A folder's sheet now has one list per kind of link, each in both directions. The kinds are import, start (`run`), name and wake. The list titles are: "This folder starts", "This folder is started by", "This folder imports", "This folder is imported by", "The end of its workflows starts", "Its workflows start at the end of", "This folder holds paths of" and "Paths of this folder are held by". Before, the sheet put every link, whatever its kind, under "This folder imports" or "This folder is imported by". Each list still groups links by the other folder and sorts by status, then by count.
- When `source` contains `{sha}`, the build report's uncommitted-changes note now only covers files the page cites a line of, through a link or a journey step. Untracked files count too. The note names those files and their count, and it comes after the `built …` line. Before, the note appeared whenever the tree had any uncommitted change, and it named no file. Changes to other files, such as the graph, the config or the built page itself, no longer trigger it.

### Fixed

- The built page now hides the elements it marks hidden, such as an empty journey bar. Before, only the preview page had this rule.
- When git fails while the build reads the tree's status, the build now prints `build: <message>` and exits with code 1, without writing the page. Before, the error was not caught.

## 0.1.3 - 2026-12-27

### Added

- Views in lanes. In a view, `phases` (the columns, in order of time) and `lanes` (one row for each actor, whose `cells` list the globs of each phase) take the place of `bands` and `rules`. When several globs match a file, the one with the longest fixed start places it. `mine` tints the reader's own lane. These cases stop the build: lanes without `phases`, a lane that names an unknown phase, or a lane view that also sets `bands` or `rules`. The build report notes files that fall in no lane and lane globs that place no file.
- `journeys`: questions the page plays one step at a time. Each step has `from`, `to`, `say` and an optional `when`, which draws the step dotted. Each step shows the line of code behind it. That line comes from a measured link, or from `proof: [path, text]`, which is the first line of that file holding the text.
  - These cases stop the build: a step with neither a measured link nor a proof, a proof whose text is no longer in its file, a proof file that cannot be read, a step that names something not on the map, and an invalid or duplicate journey id (lowercase letters and digits, a letter first, not `map`).
  - The build report notes steps that only show an import line. It also prints one line per journey with how many of its steps stand on a measured link and how many on a text of the code.
  - Journeys and steps have page addresses such as `#order-3`.
- `pieces`: things that are not files (a person, a pull request, an outside service). Lanes and journeys name them by a path-like id, and they are drawn rounded and dashed. A piece whose id is the path of a file stops the build.
- `keep`: a list of globs that draws only the files they match. The build report notes a glob that matches no file. A file's sheet still lists the files left off the map that depend on it, directly or not.
- `source`: an address that each cited line opens in. `build.ts --root DIR` puts the measured tree's commit in place of `{sha}` and warns when the tree has uncommitted changes. When `source` contains `{sha}`, the build stops if `--root` is missing or git cannot read a commit there.
- `build.ts --root DIR`: the measured tree, where journeys read their proofs.
- New script `extract-refs.ts ROOT --graph graph.json --out graph.json`. It adds to a graph the links that no import shows:
  - `run`: a file started by a workflow, hook, package script, Makefile, Dockerfile or shell script.
  - `name`: a file that holds another file's path.
  - `wake`: a workflow started when another one ends.
  It also adds workflows, shell scripts and linked config files as nodes.
- `extract-python.ts --path DIR` (repeatable): folders that absolute imports start from, as on PYTHONPATH, for example `src` in a `src/` layout.
- The demo config has a view in lanes and an example journey.

### Changed

- Graph edges can now carry a kind (`import`, `run`, `name`, `wake`) and the `path:line` that shows the link: `[from, to, kind, at]`. A plain pair still reads as an import with no line. `extract-js.ts` and `extract-python.ts` now record the line of each import.
- A view's rules judge only imports. Links of kind `run`, `name` and `wake` are always ok.
- The report's file count leaves out pieces.

### Fixed

- The extractors now skip files that git still tracks but that were deleted from the working tree and not staged.

- `assets/template.html` (the page template) changed too; this changelog does not describe how.

## 0.1.2 - 2026-12-22

Internal changes only: the process helper now handles the nullable exit code type from the updated Bun types.
