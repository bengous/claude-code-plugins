#!/usr/bin/env bash
# git's pre-push hook in a thread of a claude.ai project, which runs no hook of .claude/settings.json and none of its
# container's user settings: git holds the push of what the verify skill has not recorded. .github/factory/setup.sh
# gives the clones of the cloud environment the hook that runs this file from the checkout git pushes.
# Any other cloud session leaves it to the hooks of .claude/settings.json.
set -uo pipefail

[[ ${CLAUDE_CODE_PROJECTS_SESSION:-} == 1 ]] || exit 0

exec bash "$(dirname -- "${BASH_SOURCE[0]}")/require-verify.sh" push
