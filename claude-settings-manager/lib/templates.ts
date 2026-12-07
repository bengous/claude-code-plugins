/** The files `setup` writes into the user's repository or dotfiles. */

export const SCHEMA_URL = "https://json.schemastore.org/claude-code-settings.json";

/** The comment block at the top of a new `__settings.jsonc`, a blank line after it. */
export function sourceHeader(chezmoi: boolean): string {
  const how = chezmoi
    ? `// This file is managed by chezmoi. Edit this file, not the target.
// Run 'chezmoi apply' to sync changes.`
    : `// This file is the source of truth. Edit this file, not settings.json.
// Changes sync automatically on commit.`;

  return `// Claude Code Settings (JSONC - comments allowed)
//
${how}
//
// Schema: ${SCHEMA_URL}

`;
}

/**
 * The validation every generated script runs before it syncs: through a `settings-manager` on the
 * PATH, when there is one, with headless Claude explaining an error.
 */
function validateStep(retry: string): string {
  return `# Validate before sync (with AI explanation on error)
export SETTINGS_AI_EXPLAIN=1
if command -v settings-manager &>/dev/null; then
  if ! settings-manager validate --source "$SOURCE"; then
    echo "Fix the validation errors above, then ${retry}"
    exit 1
  fi
fi`;
}

/** `settings-sync.sh`: syncs through the copy of settings-manager that `setup` wrote at `manager`. */
export function syncScript(source: string, target: string, manager: string): string {
  return `#!/usr/bin/env bash
# Sync ${source} to ${target}
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

SOURCE="${source}"
TARGET="${target}"

if [[ ! -f "$SOURCE" ]]; then
  echo "Error: $SOURCE not found" >&2
  exit 1
fi

${validateStep("commit again.")}

bun "${manager}" sync --source "$SOURCE" --target "$TARGET"
`;
}

/** A path as a basic regular expression for `grep`, its dots and slashes escaped. */
function grepPattern(path: string): string {
  return path.replaceAll(".", String.raw`\.`).replaceAll("/", String.raw`\/`);
}

/** `block-settings-json.sh`: refuses a commit that stages the target without its source. */
export function blockScript(source: string, target: string): string {
  return `#!/usr/bin/env bash
set -euo pipefail

if [[ "\${SETTINGS_BYPASS:-}" == "1" ]]; then
  exit 0
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

if git diff --cached --name-only | grep -q "^${grepPattern(target)}$"; then
  if git diff --cached --name-only | grep -q "^${grepPattern(source)}$"; then
    exit 0
  fi

  echo ""
  echo "ERROR: Direct edits to ${target} are blocked."
  echo ""
  echo "Edit ${source} instead (supports comments)."
  echo ""
  echo "Bypass (emergency only):"
  echo "  SETTINGS_BYPASS=1 git commit -m \\"...\\""
  echo ""
  exit 1
fi
`;
}

/** The two pre-commit jobs of lefthook: block the target, then sync and stage it. */
export function lefthookConfig(
  source: string,
  target: string,
  sync: string,
  block: string,
): string {
  return `pre-commit:
  jobs:
    - name: block-settings-json
      priority: 0
      glob: "${target}"
      run: ./${block}
    - name: sync-settings
      priority: 1
      glob: "${source}"
      run: |
        ./${sync}
        git add ${target}
`;
}

/** A path for `grep` inside the double quotes of husky's script, each dot written `\\.`. */
function huskyPattern(path: string): string {
  return path.replaceAll(".", String.raw`\\.`);
}

/** husky's `.husky/pre-commit`: the same two steps, each when its file is staged. */
export function huskyPreCommit(
  source: string,
  target: string,
  sync: string,
  block: string,
): string {
  return `#!/usr/bin/env sh
. "$(dirname -- "$0")/_/husky.sh"

# Only run if settings files are staged
SETTINGS_JSON_STAGED=$(git diff --cached --name-only | grep -q "^${huskyPattern(target)}$" && echo "1" || echo "0")
SETTINGS_JSONC_STAGED=$(git diff --cached --name-only | grep -q "^${huskyPattern(source)}$" && echo "1" || echo "0")

# Exit silently if no settings files staged
if [ "$SETTINGS_JSON_STAGED" = "0" ] && [ "$SETTINGS_JSONC_STAGED" = "0" ]; then
  exit 0
fi

# Block direct settings.json edits
if [ "$SETTINGS_JSON_STAGED" = "1" ]; then
  ./${block} || exit 1
fi

# Sync if jsonc is staged
if [ "$SETTINGS_JSONC_STAGED" = "1" ]; then
  ./${sync}
  git add ${target}
fi
`;
}

/**
 * chezmoi's `run_onchange_` script: its hash line reruns it when the source changes, and it syncs
 * the applied `~/.claude/__settings.jsonc` through the copy of settings-manager at `manager`, a
 * path in the chezmoi source directory.
 */
export function chezmoiScript(include: string, manager: string): string {
  return `#!/bin/bash
# Sync Claude Code JSONC settings to JSON
# Triggered when content changes
# hash: {{ include "${include}" | sha256sum }}

set -euo pipefail

# Resolve target path (chezmoi transforms dot_ to .)
TARGET_DIR="$HOME/.claude"
SOURCE="$TARGET_DIR/__settings.jsonc"
TARGET="$TARGET_DIR/settings.json"

if [[ ! -f "$SOURCE" ]]; then
  echo "Claude settings source not found: $SOURCE"
  exit 0
fi

${validateStep("run: chezmoi apply")}

bun "{{ .chezmoi.sourceDir }}/${manager}" sync --source "$SOURCE" --target "$TARGET"
`;
}
