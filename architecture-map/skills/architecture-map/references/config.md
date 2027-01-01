# `map.config.json`

Every key is optional. With no config, `build.ts` draws one view: the tree as measured, one column per top-level
folder, judging nothing. A complete config, with two trees to compare, a view in lanes and a journey, is
[`../examples/demo.config.json`](../examples/demo.config.json).

## The graph

Written by an extractor, read by `build.ts`, never edited by hand:

```json
{"root": "myapp", "unit": "lines",
 "nodes": [{"path": "billing/api.py", "size": 248}],
 "edges": [["billing/api.py", "kernel/db.py", "import", "billing/api.py:3"]]}
```

`path` is relative to the extractor's ROOT. `extract-python.ts` adds `paths`, the folders its `--path` named, where
`extract-refs.ts` then looks for a module that `python -m` starts. An edge reads "the first file depends on the second",
then how it does and the line that shows it. The last two are optional: a pair alone is an import with no line. The
kinds:

| Kind | The first file | Written by |
|---|---|---|
| `import` | imports the second | `extract-js.ts`, `extract-python.ts`, `from-pairs.ts` |
| `run` | starts it: a CI step, a hook, a package script, a recipe | `extract-refs.ts` |
| `name` | holds its path, to read it or hand it on | `extract-refs.ts` |
| `wake` | is a workflow whose end starts the second | `extract-refs.ts` |

Any tool that yields these two lists works; `scripts/from-pairs.ts` converts pair lists and `madge --json`.

## Page

| Key | Meaning |
|---|---|
| `name` | The `<title>`: a short name for the tab and the gallery. |
| `title` | The headline on the page. |
| `root` | Prefix shown before every path. Default: the graph's root plus `/`. |
| `unit` | What `size` counts. Default: the graph's unit. |
| `lang` | Locale for numbers (`fr`, `en`). |
| `start` | Id of the view shown first. Default: the last view. |
| `note` | One sentence under the legend, for example that a proposal is not a decision. |
| `links` | `[{"label", "href"}]`, shown under the legend. |
| `source` | The address a path is appended to, for example `https://github.com/acme/shop/blob/{sha}/`: each line cited on a sheet or a step then opens in the source. `build.ts --root DIR` puts the commit of the measured tree in place of `{sha}`. |
| `strings` | Overrides for any word the page shows. The full list with English defaults is the `T` object at the top of the script in `assets/template.html`. Write them in the reader's language. |
| `fonts` | A Google Fonts stylesheet URL replacing the default one. |
| `css` | CSS appended after the base styles. The tokens to override are the custom properties on `:root`, in three blocks: light, dark by system preference, dark by `data-theme`. |

## Shaping the file set

Applied once, before any view, on the graph's paths.

| Key | Meaning |
|---|---|
| `keep` | `[glob, ...]`: draw only these files. For a map of one subject in a large repository. |
| `drop` | `[{"match": glob, "maxSize": n}]`: leave these files out, with their links. `maxSize` limits it to small files (empty `__init__.py`). |
| `collapse` | `[{"match": glob, "into": path, "label": text}]`: draw many files as one tile at `into` (generated code, migrations). Their sizes add up and their links are kept on the tile. Two rules with one `into` share the tile; an `into` that names a file of the graph stops the build. |
| `splits` | `{path: [text, ...]}`: a file planned to be split, with the pieces. Drawn dashed; the pieces show on its sheet. |
| `pieces` | `{id: {"label", "what"}}`: what is no file but has its place in lanes, such as a person, a pull request, an outside service. The id is written like a path (`"github/pr"`), and lanes and journeys name the piece by it. Drawn rounded and dashed. |

A file left out by `keep` or `drop` still counts: the sheet of a drawn file names the files off the map that depend on
it, so the page never calls a file safe to change when it is not.

## Views

`views` is a list. Each view arranges the same files and judges the same links by its own rules. The first view is
the reference the others are compared to ("what placement alone changes").

| Key | Meaning |
|---|---|
| `id`, `label` | Identifier, and the name on the switch. |
| `moves` | `[[glob, destination], ...]`, first match wins; an unmatched file stays where it is. A destination ending in `/` is a folder: the file keeps whatever follows the pattern's fixed prefix (`["src/core/**", "kernel/"]` keeps sub-folders). `"./"` is the root. Any other destination is the file's full new path. |
| `new` | `[{"path", "why"}]`: files this view would create. Drawn hatched, with no size and no links. |
| `bands` | The horizontal layers, top to bottom. See below. Without it: one band, one column per top-level folder. |
| `phases`, `lanes` | Place the files by who acts and when, in place of `bands` and `rules`. See below. |
| `rules` | How this view judges links. See below. Without it the view judges nothing. |
| `rulesText` | Sentences shown as "the rules of this view". Default: written from `rules`, overrides first. |
| `roles` | `{folder path: sentence}`: what each folder is for, shown on its sheet and as a tooltip in the tree. |
| `note` | A sentence shown under the rules. |
| `feedback` | `true`: readers give an opinion per folder of this view. Needs the page published with the `db` and `user` capabilities; otherwise the block says it is unavailable. |

### Bands

```json
{"label": "modules", "dirs": ["billing", "catalog"], "columns": true, "rootLabel": "public contract", "role": "One folder per business module."}
```

- `dirs`: path prefixes in this view. A file belongs to the band holding the longest prefix of its path. `"."` holds
  the files at the root. Files matching no band land in an extra last band, and `build.ts` prints a note.
- `columns`: draw each folder of `dirs` as a framed column. Use it for peers (modules, features, services).
- `rootLabel`: the name of the lot holding the files directly in a `dirs` folder. Default: "at the root".
- Band order is meaning, not decoration: with `"layers": true` it is the direction dependencies may run.

### Rules

```json
"rules": {
  "layers": true,
  "contracts": [{"band": "modules", "files": ["api.py", "index.ts"], "verdict": "warn"}],
  "overrides": [
    {"from": "*/domain/**", "to": "*/infra/**", "verdict": "bad"},
    {"from": "tools/**", "verdict": "ok"}
  ]
}
```

Rules judge imports alone: a file may start or name another across any border. An import gets the first verdict that
applies, in this order:

1. `overrides`, in list order. `from` and `to` are globs on the paths in this view; a missing one matches everything.
   This is the general tool: any rule an architecture states as "A must not depend on B" (ports and adapters, clean
   layers inside a feature, a forbidden shortcut) is one line here.
2. Two files of the same folder: ok.
3. Same band, two different `dirs` folders: with a contract on that band, ok only when the target is one of `files`
   directly in its folder, else the contract's verdict (default `warn`). Without a contract: ok.
4. Different bands, with `layers`: ok toward a band below, `bad` toward a band above.
5. Otherwise ok.

Verdicts are `ok`, `warn` (drawn ochre), `bad` (drawn red). Name them for the project in `strings`: `v1` and `v2` are
the plural phrases in the headline ("need a contract"), `s1` and `s2` the per-link labels ("via a contract").

### Lanes

A view in lanes answers "who acts, and when?", where a tree answers "what depends on what?".

```json
{"id": "moments", "label": "By moment",
 "phases": ["Pull request", "Review", "After"],
 "lanes": [
   {"label": "You", "role": "What you do", "mine": true, "cells": {"Review": ["you/*"]}},
   {"label": "CI", "cells": {"Pull request": [".github/workflows/ci.yml"], "After": [".github/workflows/*"]}}
 ]}
```

- `phases`: the columns, in the order of time. On a phone they stand one under the other.
- `lanes`: the rows, one for each who. `cells` gives, for each phase, the globs of its files and pieces. Of all the
  globs of the view that match a file, the one with the longest fixed start places it, so a wide glob can catch the rest.
- `mine`: the lane of the reader, tinted, and the steps that go through it with it.
- A cell draws as cards the files a journey goes through, and every file when it holds five or fewer; the others are bars.
- A view in lanes judges nothing. Lines show for the journey picked, or for the file under the pointer.

## Journeys

`journeys` is a list of questions the page answers one step at a time, over any view.

```json
{"id": "merge", "label": "How does a change land?", "lead": "Alone, once its checks are green.",
 "steps": [
   {"from": "github/pr", "to": ".github/workflows/ci.yml", "say": "Each push runs the tests.",
    "proof": [".github/workflows/ci.yml", "pull_request:"]},
   {"from": ".github/workflows/ci.yml", "to": "scripts/test.ts", "say": "Only the suites it reaches.", "when": "not on main"}
 ]}
```

| Key | Meaning |
|---|---|
| `id` | Lowercase letters and digits, a letter first; used once, and not `map`. It is the address of the journey, `#merge`, and of its steps, `#merge-2`. |
| `label` | The question, on its button. |
| `lead` | One sentence that answers it before the first step. |
| `from`, `to` | Files of the map, or pieces. |
| `say` | What happens, in one sentence. |
| `when` | The condition, for a step that does not always happen. Drawn dotted. |
| `proof` | `[path, text]`: a file of the measured tree and a text one of its lines holds. The step shows the first line that holds it, in place of the measured link's. Needed where no measured link goes from `from` to `to`, and where that link is an import: its line tells who uses whom, not what happens. |

The page shows the line behind each step. A step with neither a measured link nor a proof stops the build, and so does a
proof whose text is no longer in its file, so a map built again after the code moved says where it lies.

## Globs

`*` stays inside one path segment, `**` crosses segments, `**/` also matches nothing, `?` is one character,
`{a,b}` is either. Globs always match the whole path.

## What `build.ts` prints

One line per view: links ok, warn, bad, files moved, and the files carrying the most links to fix. A line starting
with `note:` names something the config says that the graph does not back: a move or collapse that matched no file,
a split naming an unknown file, files outside every band or lane, a lane glob that places no file, steps that show an
import line. With `{sha}` in `source`, one more names the files the page cites that have uncommitted changes. A line per
journey says how many of its steps stand on a measured link, and how many on a text of the code. A path clash (two
files moved onto one path), a contract naming a band that does not exist, a collapse onto an existing file, lanes naming
an unknown phase, or a step nothing backs stops the build.
