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
# A `cd` the call starts with, or that follows one: what the shell runs there needs no guess.
readonly LEADING_CD="^([[:space:];]|&&)*cd[[:blank:]]+${DIRECTORY}"
# Any other: a command, or words of a commit message.
readonly ANY_CD='(^|[^[:alnum:]_./-])(cd|pushd|popd)([^[:alnum:]_./-]|$)'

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
# split. `directory` becomes the one the push runs in. This reads no shell grammar: past a second push, or a `cd` in the
# middle of the call, that directory is a guess, and a guess never lets a push through as another repository's.
guessed=false
if [[ "$*" == "require-verify.sh stop" ]]; then
  [[ ${command} =~ ${PUSH} ]] || exit 0
  pushed_from=${BASH_REMATCH[3]}
  before=${command%%"${BASH_REMATCH[0]}"*}
  after=${command#*"${BASH_REMATCH[0]}"}
  while [[ ${before} =~ ${LEADING_CD} ]]; do
    before=${before#"${BASH_REMATCH[0]}"}
    enter "${BASH_REMATCH[2]}"
  done
  enter "${pushed_from}"
  if [[ ${before} =~ ${ANY_CD} || ${after} =~ ${PUSH} ]]; then
    guessed=true
    echo "To push another repository than ${clone}, make the push a call of its own: git -C <directory> push." >&2
  fi
fi

# verify answers for the checkout the call works in, the clone or a worktree of it, and never for another repository. A
# directory that is in none, or that only the shell can name, counts as the clone.
if [[ "$*" == "require-verify.sh stop" || "$*" == "require-verify.sh record" ]]; then
  repository=$(repository_of "${directory}") || directory=${clone}
  if [[ -n ${repository} && ${repository} != "$(repository_of "${clone}")" ]]; then
    [[ ${guessed} == true ]] || exit 0
    directory=${clone}
  fi
  cd "$(git -C "${directory}" rev-parse --show-toplevel)" || exit 0
fi

CLAUDE_PROJECT_DIR=${clone} exec bash "${clone}/.claude/hooks/$1" "${@:2}" <<<"${input}"
