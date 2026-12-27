#!/usr/bin/env bash
# git's pre-push hook in a cloud session, which holds the push of what the verify skill has not recorded where Claude
# Code runs no hook of .claude/settings.json: a thread of a claude.ai project, a session with several repositories.
# .github/factory/setup.sh gives the clones of the cloud environment the hook that runs this file, from the checkout git
# pushes: a branch that lacks it pushes freely.
set -uo pipefail

exec bash "$(dirname -- "${BASH_SOURCE[0]}")/require-verify.sh" push
