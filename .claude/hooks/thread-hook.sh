#!/usr/bin/env bash
# Runs a hook of this repository in a cloud session that does not read .claude/settings.json: a thread of a claude.ai
# project, whatever its repositories, and a session with several repositories. .github/factory/setup.sh writes the
# calls below into the user settings, which those sessions do read.
#   thread-hook.sh cloud-tools.sh              SessionStart
#   thread-hook.sh require-verify.sh start     SessionStart
#   thread-hook.sh require-verify.sh record    PostToolUse on the Skill tool
#   thread-hook.sh require-verify.sh stop      PreToolUse on a git command: holds the push of what verify has not seen
# It holds the push and not the end of the turn: a Stop hook's block does not make a project's thread go on, its message
# waits for the thread's next event.
# Any other cloud session runs these hooks from .claude/settings.json, so it leaves that session alone.
set -uo pipefail

[[ ${CLAUDE_CODE_REMOTE:-} == true ]] || exit 0

clone=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd) || exit 0
if [[ ${CLAUDE_PROJECT_DIR:-} == "${clone}" && ${CLAUDE_CODE_PROJECTS_SESSION:-} != 1 ]]; then
  exit 0
fi
cd "${clone}" || exit 0

readonly PUSH='(^|[[:space:];&|(])git[[:space:]]+(-C[[:space:]]+[^[:space:]]+[[:space:]]+)?push([[:space:];&|)]|$)'

# Whether a Bash call pushes this clone. The `if` of the user settings lets through every git command, and any command
# Claude Code cannot split. The clone the command names comes before the directory it starts in; with neither, the push
# counts as this clone's.
pushes_this_clone() {
  local command cwd where other
  command=$(jq -r '.tool_input.command // empty' <<<"$1" 2>/dev/null)
  cwd=$(jq -r '.cwd // empty' <<<"$1" 2>/dev/null)
  [[ ${command} =~ ${PUSH} ]] || return 1
  for where in "${command}" "${cwd}"; do
    [[ ${where} == *"${clone##*/}"* ]] && return 0
    for other in "${clone%/*}"/*/.git; do
      other=${other%/.git}
      [[ ${where} == *"${other##*/}"* ]] && return 1
    done
  done
  return 0
}

if [[ "$*" == "require-verify.sh stop" ]]; then
  pushes_this_clone "$(cat)" || exit 0
fi

CLAUDE_PROJECT_DIR=${clone} exec bash "${clone}/.claude/hooks/$1" "${@:2}"
