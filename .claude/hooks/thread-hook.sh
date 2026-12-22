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

readonly DIRECTORY='["'\'']?([^[:space:];&|()"'\'']+)["'\'']?'
readonly PUSH="(^|[[:space:];&|(])git[[:blank:]]+(-C[[:blank:]]+${DIRECTORY}[[:blank:]]+)?push([[:space:];&|)]|$)"
# A `cd` that starts a command: one inside a commit message moves nothing.
readonly CD=$'(^|[;&|(\n])[[:blank:]]*cd[[:blank:]]+'"${DIRECTORY}"

input=$(cat)
command=$(jq -r '.tool_input.command // empty' <<<"${input}" 2>/dev/null)
directory=$(jq -r '.cwd // empty' <<<"${input}" 2>/dev/null)

enter() {
  case $1 in
    "") ;;
    /*) directory=$1 ;;
    *) directory+=/$1 ;;
  esac
}

repository_of() {
  git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null
}

# Holds a push alone: the `if` of the user settings lets through every git command, and any command Claude Code cannot
# split. `directory` becomes the one the command's first push runs in.
if [[ "$*" == "require-verify.sh stop" ]]; then
  [[ ${command} =~ ${PUSH} ]] || exit 0
  pushed_from=${BASH_REMATCH[3]}
  before=${command%%"${BASH_REMATCH[0]}"*}
  while [[ ${before} =~ ${CD} ]]; do
    before=${before#*"${BASH_REMATCH[0]}"}
    enter "${BASH_REMATCH[2]}"
  done
  enter "${pushed_from}"
fi

# verify answers for the checkout the call works in, the clone or a worktree of it, and never for another repository. A
# directory that is in none, or that only the shell can name, counts as the clone.
if [[ "$*" == "require-verify.sh stop" || "$*" == "require-verify.sh record" ]]; then
  repository=$(repository_of "${directory}") || directory=${clone}
  [[ -z ${repository} || ${repository} == "$(repository_of "${clone}")" ]] || exit 0
  cd "$(git -C "${directory}" rev-parse --show-toplevel)" || exit 0
fi

CLAUDE_PROJECT_DIR=${clone} exec bash "${clone}/.claude/hooks/$1" "${@:2}" <<<"${input}"
