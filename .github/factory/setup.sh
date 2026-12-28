#!/usr/bin/env bash
# Setup script of this repository's cloud environment, which .github/factory/environment.json declares.
#
# claude.ai runs it from the clone, through bootstrap.sh beside it, as root before Claude Code starts, with the
# environment's variables unset, and caches its filesystem for the sessions that follow; .claude/hooks/cloud-tools.sh
# runs it again at the start of a session whose cache ran another revision of it.
#
# It installs what a session starts without: the system packages of PACKAGES, mise, and the packages of the root, of
# atlas and of pinpoint.
#
# It installs no copy of the github-flow plugin: a cloud session gets the owner's, github-flow@synced, from his claude.ai
# account. A copy installed here would take its place, and in a project's thread, which refuses the skills of a plugin
# with hooks installed in its container, `github-flow:pr` and `github-flow:issue` would not launch.
#
# A project's thread runs no Claude Code hook, neither those of .claude/settings.json nor those of its container's user
# settings, so this also does what such a thread needs of them: it installs the tools of the mise.toml beside this
# file, which .claude/hooks/cloud-tools.sh brings up to date when any other session starts, and gives the clones the
# git pre-push hook that holds a thread to the verify skill, and the hooks that install the packages after a pull.
#
# A non-zero exit keeps every session of the environment from starting, so a failure is logged to
# ~/.cloud-env-setup.log and the script exits 0.
set -uo pipefail

# The system packages this repository's sessions need and the image lacks, as apt names them.
readonly PACKAGES=()

readonly MISE_VERSION="2026.11.2"
readonly MISE_SHA256="c914dc3be1ad3588c3a7fa8ddae86c65e77eaf1777aa4a900c215e467f4c94a4"

readonly BIN_DIR="${HOME}/.local/bin"
readonly MISE_CONFIG="${HOME}/.config/mise"
# What git copies into the .git of each repository it creates or clones, where Ubuntu's git keeps it.
readonly GIT_TEMPLATES="${GIT_TEMPLATE_DIR:-/usr/share/git-core/templates}"
CLONE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly CLONE
WORKDIR="$(mktemp -d)"
readonly WORKDIR
trap 'rm -rf -- "${WORKDIR}"' EXIT

log() {
  printf '[cloud-setup] %s\n' "$*"
}

install_packages() {
  ((${#PACKAGES[@]} > 0)) || return 0

  DEBIAN_FRONTEND=noninteractive apt-get update --quiet &&
    DEBIAN_FRONTEND=noninteractive apt-get install --yes --quiet --no-install-recommends "${PACKAGES[@]}"
}

install_mise() {
  curl --fail --silent --show-error --location --retry 3 --max-time 120 \
    --output "${WORKDIR}/mise.tar.gz" \
    "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz" &&
    printf '%s  %s\n' "${MISE_SHA256}" "${WORKDIR}/mise.tar.gz" | sha256sum --check --status &&
    tar -xzf "${WORKDIR}/mise.tar.gz" -C "${WORKDIR}" mise/bin/mise &&
    install -m 0755 "${WORKDIR}/mise/bin/mise" "${BIN_DIR}/mise"
}

# The image ships Claude Code, which the root mise.toml names for the workstation and CI. No `locked` here: the root
# mise.toml has no lockfile, and every tool run from the clone would then warn that its `latest` is not locked.
write_mise_settings() {
  cat >"${MISE_CONFIG}/config.toml" <<'EOF'
[settings]
yes = true
trusted_config_paths = ["/"]
disable_tools = ["claude"]
EOF
}

# The clones claude.ai makes from the environment's cache take these hooks from git's templates; `git init` gives them to
# the clone this runs from, made before it, and replaces no hook that clone has.
# The cache also starts sessions on other repositories, and on branches older than pre-push.sh.
# The three others run what lefthook.yml runs after a pull, a rebase or the end of a conflict. `lefthook install` would
# bring them with a pre-push of its own, and so does `lefthook run` without `--no-auto-install`.
write_git_hooks() {
  local hooks="${GIT_TEMPLATES}/hooks"

  mkdir -p "${hooks}" &&
    cat >"${hooks}/pre-push" <<'EOF' &&
#!/bin/sh
[ ! -f .claude/hooks/pre-push.sh ] || exec bash .claude/hooks/pre-push.sh
EOF
    cat >"${hooks}/post-merge" <<'EOF' &&
#!/bin/sh
[ ! -f lefthook.yml ] || exec lefthook run "${0##*/}" --no-auto-install
EOF
    cp "${hooks}/post-merge" "${hooks}/post-rewrite" &&
    cp "${hooks}/post-merge" "${hooks}/post-commit" &&
    chmod +x "${hooks}"/{pre-push,post-merge,post-rewrite,post-commit} &&
    git init --quiet "${CLONE}"
}

# What .claude/hooks/cloud-tools.sh compares with the file in the clone. Both sides digest the text without its final
# newline, which a copy loaded on claude.ai drops.
write_revision() {
  [[ -f ${BASH_SOURCE[0]} ]] || return 1

  local text sum
  text=$(<"${BASH_SOURCE[0]}") || return 1
  sum=$(printf '%s' "${text}" | sha256sum) || return 1
  printf '%s\n' "${sum%% *}" >"${HOME}/.cloud-env-setup.revision"
}

# Needs the recorded revision: cloud-tools.sh runs this script again when it finds another. It speaks of a failure
# alone.
install_tools() {
  local said
  said=$(PATH="${BIN_DIR}:${PATH}" CLAUDE_CODE_REMOTE=true CLAUDE_PROJECT_DIR="${CLONE}" \
    bash "${CLONE}/.claude/hooks/cloud-tools.sh") || return 1
  [[ -n ${said} ]] || return 0
  log "${said}"
  return 1
}

# What the gates and the suites import: the installs lefthook.yml runs after a pull, the root's, atlas's and pinpoint's.
# Runs after install_tools, which gives it lefthook and bun.
install_dependencies() {
  (cd -- "${CLONE}" && PATH="${BIN_DIR}:${PATH}" lefthook run post-merge --no-auto-install)
}

main() {
  mkdir -p "${BIN_DIR}" "${MISE_CONFIG}"
  install_packages || log "FAILED  apt-get install ${PACKAGES[*]}"
  install_mise || log "FAILED  mise ${MISE_VERSION}: download or checksum"
  write_git_hooks || log "FAILED  the git hooks, in ${GIT_TEMPLATES} or ${CLONE}"
  write_mise_settings || log "FAILED  writing ${MISE_CONFIG}/config.toml"
  if write_revision; then
    install_tools || log "FAILED  the tools of ${CLONE}/.github/factory/mise.toml"
  else
    log "FAILED  recording the script's revision: it does not run from a file"
  fi
  install_dependencies || log "FAILED  the packages of ${CLONE}"
  log "done"
}

main 2>&1 | tee "${HOME}/.cloud-env-setup.log"
exit 0
