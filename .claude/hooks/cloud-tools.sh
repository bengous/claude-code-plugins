#!/usr/bin/env bash
# SessionStart, in a cloud session alone: runs .github/factory/setup.sh as the clone holds it when the environment's
# cached setup ran another revision of it, then installs the tools .github/factory/mise.lock records. A repository
# that declares no tools there installs none. What it prints reaches the session as context. Never blocks the
# session.
set -uo pipefail

[[ ${CLAUDE_CODE_REMOTE:-} == true ]] || exit 0

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0

readonly SETUP=.github/factory/setup.sh
# The directory of the cloud's mise.toml and of its lockfile: mise reads the config of the directory it runs in.
readonly TOOLS=.github/factory
readonly BIN_DIR="${HOME}/.local/bin"

# The setup script records the digest of its text without the final newline, which a copy on claude.ai drops.
revision() {
  local text
  text=$(<"${SETUP}")
  printf '%s' "${text}" | sha256sum | cut -d ' ' -f 1
}

# claude.ai skips the setup while the environment's cache lasts, so a change to the script reaches the cache only
# when it is rebuilt: until then each session runs the clone's script itself.
expected=$(revision)
ran=$(cat "${HOME}/.cloud-env-setup.revision" 2>/dev/null)
# The setup gets SETUP_SECONDS of the hook's timeout in .claude/settings.json, so the mise install below keeps the rest.
readonly SETUP_SECONDS=120
if [[ ${ran} != "${expected}" ]]; then
  timeout "${SETUP_SECONDS}" bash "${SETUP}" >/dev/null 2>&1
  status=$?
  now=$(cat "${HOME}/.cloud-env-setup.revision" 2>/dev/null)
  # setup.sh records its revision whatever its steps gave, and logs each step that failed.
  failed=$(grep -F '[cloud-setup] FAILED' "${HOME}/.cloud-env-setup.log" 2>/dev/null)
  if [[ ${status} -eq 124 ]]; then
    echo "This cloud environment's cache ran another ${SETUP} than this clone's (ran: ${ran:-none}), and running the clone's was stopped after ${SETUP_SECONDS} s: a tool or a package it installs may be missing. Its log:"
    tail -n 20 "${HOME}/.cloud-env-setup.log" 2>/dev/null
  elif [[ ${now} != "${expected}" ]]; then
    echo "This cloud environment's cache ran another ${SETUP} than this clone's (ran: ${ran:-none}), and running the clone's did not finish: a tool or a package it installs may be missing. Its log:"
    tail -n 20 "${HOME}/.cloud-env-setup.log" 2>/dev/null
  elif [[ -n ${failed} ]]; then
    echo "This cloud environment's cache ran another ${SETUP} than this clone's (ran: ${ran:-none}), so this session ran the clone's, and a step of it failed: a tool or a package it installs may be missing. From ~/.cloud-env-setup.log:"
    echo "${failed}"
  else
    echo "This cloud environment's cache ran another ${SETUP} than this clone's (ran: ${ran:-none}), so this session ran the clone's; its log is ~/.cloud-env-setup.log."
  fi
fi

[[ -f ${TOOLS}/mise.toml ]] || exit 0

if ! command -v mise >/dev/null 2>&1; then
  echo "mise is not installed in this cloud environment, so the tools of ${TOOLS}/mise.toml were not installed."
  exit 0
fi

# A locked install takes each download from the lockfile: the session's GitHub proxy refuses the API calls that would
# resolve a version.
if ! output=$(cd "${TOOLS}" && mise install --locked 2>&1); then
  echo "mise install failed in ${TOOLS}, so a tool may be missing or at the image's version:"
  tail -n 20 <<<"${output}"
  exit 0
fi

# The executables themselves, not mise's shims: a shim takes its version from the mise config of the directory a
# command runs in, and the repository's root may hold none.
directories=$(cd "${TOOLS}" && mise bin-paths) || exit 0
mkdir -p "${BIN_DIR}"
while IFS= read -r directory; do
  for tool in "${directory}"/*; do
    [[ -f ${tool} && -x ${tool} ]] && ln -sf "${tool}" "${BIN_DIR}/"
  done
done <<<"${directories}"
exit 0
