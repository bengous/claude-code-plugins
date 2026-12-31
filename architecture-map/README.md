# architecture-map

Draws a codebase as a site plan: one page where each file is a bar drawn to scale, each folder a frame, and each
dependency a line judged by the rules you state. Switch between the tree as it is and one or more proposed trees, and
watch every file glide to its new place. Or lay the same files out in lanes, who acts against when, and play a journey
through them step by step, each step on the line of code that shows it.

The tool holds no opinion on architecture. Layers, rings, modules with a public contract, ports and adapters, feature
slices: each is a few lines of config. With no config at all, it draws the tree as measured.

## Usage

```
/architecture-map
```

The skill walks through six steps: frame the question, measure the graph, declare the views, build and look,
report the numbers, publish.

## How it works

```
source tree ──extractors──▶ graph.json ─┐
     │                                  ├──build──▶ map.html
     │        map.config.json ──────────┤
     └────────── proofs of the steps ───┘
```

| Piece | Holds |
|---|---|
| `graph.json` | What was measured: files, sizes, file-to-file links, each with its kind and its line. Written by the extractors, never by hand. |
| `map.config.json` | How to read it: views, bands, rules, lanes, journeys, moves, files to create or split, the page's words. |
| `map.html` | One self-contained page. Publishable as a claude.ai artifact, or opened as a file. |

The scripts run on Bun and need no dependency. Each documents its options under `--help`:

| Script | Does | Options |
|---|---|---|
| `extract-python.ts ROOT` | Measures a Python tree. | `--out`, `--package`, `--path`, `--exclude`, `--no-git` |
| `extract-js.ts ROOT` | Measures a JavaScript or TypeScript tree. | `--out`, `--alias`, `--exclude`, `--no-git` |
| `from-pairs.ts PAIRS` | Takes any other language, as `from to` pairs or a `madge --json` output. | `--out`, `--root`, `--unit` |
| `extract-refs.ts ROOT` | Adds to a graph what no import shows: the files that workflows, hooks, package scripts, Makefiles and shell scripts start, and the paths a file holds. | `--graph`, `--out`, `--exclude`, `--no-git` |
| `build.ts` | Draws the page. | `--graph`, `--config`, `--root`, `--out`, `--preview`, `--template` |

## What the page shows

- The file tree and the plan side by side; a sheet for the selected file or folder.
- Per view, how many links are ok, need a contract, or break a layer, and which files carry the most.
- Between the tree as it is and a proposal, how many links placement alone fixes and how many it newly flags.
- For a file, what depends on it, directly or not, the files left off the map included, and the line behind each link.
- For a folder, its links with the others, one list per kind: import, start, name, or wake, a workflow that runs at the
  end of another.
- In lanes, who acts and when; on a journey, one step at a time with its sentence and its line of code. The build stops
  on a step the code no longer backs.
- An address for each file, journey and step.
- Light and dark themes, phone width, reduced motion.
- Optionally, one opinion per folder from each reader (agree, to discuss, disagree, with a remark), when the page is
  published with the `db` and `user` artifact capabilities.

## Files

| Path | Role |
|---|---|
| `skills/architecture-map/SKILL.md` | The procedure. |
| `skills/architecture-map/references/config.md` | Every key of `map.config.json`. |
| `skills/architecture-map/assets/template.html` | The page; restyle it through its CSS tokens. |
| `skills/architecture-map/scripts/` | The extractors and the builder. |
| `skills/architecture-map/examples/` | A made-up shop with two trees, a view in lanes and a journey, to copy from. |

## Try it

```bash
cd skills/architecture-map
bun scripts/build.ts --graph examples/demo.graph.json --config examples/demo.config.json \
  --out /tmp/map-demo/map.html --preview /tmp/map-demo/preview.html
bunx serve /tmp/map-demo -p 8000
```

Then open `http://127.0.0.1:8000/preview.html`.

## License

MIT
