Closes #431.

**Why** A reader of a large move saw every directory of the tree, where only the first two levels say what moved.

**Danger** two-way door · reach: a listing printed without `--depth` must stay byte for byte the same, or every pull request body that holds one changes shape.

**Start at** `list-moves.integration.test.ts`, the cases under `depth`.

```diff
  list-moves.ts <base> [--depth <n>]
  render(node, level)
+   level == depth and node has children → one line: "<dir>/ (<n> files changed)"
    otherwise → the node, then render(child, level + 1) for each child
```

**Proof**

| Situation | Before | After |
|---|---|---|
| `--depth 2` on a move of 120 files | 134 lines | 9 lines, each deeper directory a count |
| no `--depth` | 134 lines | the same 134 lines |
| `--depth 0` | not an option | exits 2: `--depth takes a positive integer` |

```console
$ bun test ./list-moves.integration.test.ts -t 'depth'
base 8c41e07: exit 1, 1 pass, 2 fail
change: exit 0, 3 pass, 0 fail
```

Played: `list-moves.ts origin/dev --depth 2` on this repository's last move: 9 lines, read against `git diff --stat`.

**Decided**

- `--depth` counts from the repository root, not from the deepest common directory: the root is what the reader sees on GitHub.

<sub>Written by Claude</sub>
