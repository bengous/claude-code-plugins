#!/usr/bin/env bash
# Runs a hook of this repository in a cloud session that does not read .claude/settings.json: a thread of a claude.ai
# project, whatever its repositories, and a session with several repositories. .github/factory/setup.sh writes the
# calls below into the user settings, which those sessions do read.
#   thread-hook.sh cloud-tools.sh              SessionStart
#   thread-hook.sh require-verify.sh start     SessionStart, which also gives the clone its git pre-push hook
#   thread-hook.sh require-verify.sh record    PostToolUse on the Skill tool
# The pre-push hook runs `require-verify.sh stop`: git holds the push of what verify has not seen. Not a Stop hook, whose
# block does not make a project's thread go on: its message waits for the thread's next event.
# Any other cloud session runs these hooks from .claude/settings.json, so it leaves that session alone.
set -uo pipefail

[[ ${CLAUDE_CODE_REMOTE:-} == true ]] || exit 0

clone=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd) || exit 0
if [[ ${CLAUDE_PROJECT_DIR:-} == "${clone}" && ${CLAUDE_CODE_PROJECTS_SESSION:-} != 1 ]]; then
  exit 0
fi
cd "${clone}" || exit 0

input=$(cat)

# git runs it at the root of the checkout it pushes, the clone or a worktree of it, whose branch can lack the script.
write_pre_push() {
  local hook
  hook=$(git rev-parse --path-format=absolute --git-path hooks)/pre-push || return
  [[ ! -e ${hook} ]] || return
  mkdir -p "${hook%/*}"
  cat >"${hook}" <<'EOF'
#!/bin/sh
[ ! -f .claude/hooks/require-verify.sh ] || exec bash .claude/hooks/require-verify.sh stop
EOF
  chmod +x "${hook}"
}

case "$*" in
  "require-verify.sh start") write_pre_push ;;
  "require-verify.sh record")
    # verify answers for the checkout it ran in, a worktree or another repository among them. The directory a thread
    # starts in belongs to none, and counts as the clone.
    directory=$(jq -r '.cwd // empty' <<<"${input}" 2>/dev/null)
    ! git -C "${directory}" rev-parse 2>/dev/null || cd "${directory}" || exit 0
    ;;
esac

CLAUDE_PROJECT_DIR=${clone} exec bash "${clone}/.claude/hooks/$1" "${@:2}" <<<"${input}"
