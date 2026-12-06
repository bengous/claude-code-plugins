#!/usr/bin/env bash
# The setup script of this repository's cloud environment as claude.ai keeps it: .github/factory/environment.json
# names this file, and the owner loads it once in the environment's settings, under Setup script.
#
# claude.ai clones the repository into the home of the session's user, under /home, before it runs the setup
# script, as root, so this runs the clone's .github/factory/setup.sh: a change to that file reaches the environment
# through the clone, and this file has no reason to change. claude.ai keeps the filesystem a setup leaves and skips the setup while that cache lasts;
# .claude/hooks/cloud-tools.sh runs the clone's setup.sh at the start of a session whose cache ran another one.
#
# A non-zero exit keeps every session of the environment from starting, so a failure is logged and the script
# exits 0.
set -uo pipefail
shopt -s nullglob

# Where claude.ai keeps the home of the session's user, which holds the clone.
readonly HOMES=/home

scripts=("${HOMES}"/*/*/.github/factory/setup.sh)
if ((${#scripts[@]} == 1)); then
  exec bash "${scripts[0]}"
fi

printf '[cloud-setup] FAILED  %s clones hold .github/factory/setup.sh under %s, not one\n' "${#scripts[@]}" "${HOMES}" |
  tee "${HOME}/.cloud-env-setup.log"
exit 0
