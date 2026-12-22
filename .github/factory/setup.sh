#!/usr/bin/env bash
# Setup script of this repository's cloud environment, which .github/factory/environment.json declares.
#
# claude.ai runs it from the clone, through bootstrap.sh beside it, as root before Claude Code starts, with the
# environment's variables unset, and caches its filesystem for the sessions that follow; .claude/hooks/cloud-tools.sh
# runs it again at the start of a session whose cache ran another revision of it.
#
# It installs what a session cannot install for itself: the system packages of PACKAGES, mise, and the github-flow
# plugin, which a cloud session does not install from .claude/settings.json as a local one does. The tools of the
# mise.toml beside this file need the clone: .claude/hooks/cloud-tools.sh installs them when a session starts.
#
# It also writes the user settings of the sessions: the hooks a project's thread runs, since it reads none of
# .claude/settings.json, and neither a co-author line on commits nor a "Generated with" on pull requests.
#
# A non-zero exit keeps every session of the environment from starting, so a failure is logged to
# ~/.cloud-env-setup.log and the script exits 0.
set -uo pipefail

# The system packages this repository's sessions need and the image lacks, as apt names them. openssh-client: the
# agent-docs-drift tests sign a commit with ssh-keygen.
readonly PACKAGES=(openssh-client)

readonly MISE_VERSION="2026.11.2"
readonly MISE_SHA256="c914dc3be1ad3588c3a7fa8ddae86c65e77eaf1777aa4a900c215e467f4c94a4"

# The plugin whose skills write the issues and the pull requests, with the checks they run, at its released version.
readonly MARKETPLACE="bengous/claude-code-plugins#main"
readonly PLUGIN="github-flow@bengous-plugins"

readonly BIN_DIR="${HOME}/.local/bin"
readonly MISE_CONFIG="${HOME}/.config/mise"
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

install_plugin() {
  claude plugin marketplace add "${MARKETPLACE}" && claude plugin install "${PLUGIN}"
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

# `attribution` spelled out, not `false`, which would also drop the `Claude-Session` trailer of the commits:
# conflict.yml knows a pull request of the factory by it.
# The environment's cache also starts sessions on other repositories, which hold no thread-hook.sh to run.
write_claude_settings() {
  local hook settings="${HOME}/.claude/settings.json"
  hook="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.claude/hooks" && pwd)/thread-hook.sh" || return 1
  hook="[ ! -f '${hook}' ] || bash '${hook}'"

  cat >"${WORKDIR}/ours.json" <<EOF
{
  "attribution": { "commit": "", "pr": "" },
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "${hook} cloud-tools.sh", "timeout": 240 }] },
      { "hooks": [{ "type": "command", "command": "${hook} require-verify.sh start" }] }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "if": "Bash(git *)", "command": "${hook} require-verify.sh stop" }]
      }
    ],
    "PostToolUse": [
      { "matcher": "Skill", "hooks": [{ "type": "command", "command": "${hook} require-verify.sh record" }] }
    ]
  }
}
EOF

  mkdir -p "${HOME}/.claude"
  [[ -s ${settings} ]] || printf '{}\n' >"${settings}"
  jq --slurp '.[0] * .[1]' "${settings}" "${WORKDIR}/ours.json" >"${WORKDIR}/settings.json" &&
    cp "${WORKDIR}/settings.json" "${settings}"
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

main() {
  mkdir -p "${BIN_DIR}" "${MISE_CONFIG}"
  install_packages || log "FAILED  apt-get install ${PACKAGES[*]}"
  install_mise || log "FAILED  mise ${MISE_VERSION}: download or checksum"
  install_plugin || log "FAILED  plugin ${PLUGIN} from ${MARKETPLACE}"
  write_claude_settings || log "FAILED  writing ${HOME}/.claude/settings.json"
  write_mise_settings || log "FAILED  writing ${MISE_CONFIG}/config.toml"
  write_revision || log "FAILED  recording the script's revision: it does not run from a file"
  log "done"
}

main 2>&1 | tee "${HOME}/.cloud-env-setup.log"
exit 0
