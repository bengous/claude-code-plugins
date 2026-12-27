#!/usr/bin/env bash
# Holds a cloud session to the verify skill. Three hooks of .claude/settings.json run it:
#   require-verify.sh start    SessionStart: records the working tree the session starts from
#   require-verify.sh record   PostToolUse on the Skill tool: when the verify skill ran, records the working tree
#   require-verify.sh stop     Stop, run by stop-publish.ts: sends the session back to verify while the tree differs
#                              from both records, twice in a row at most
# A project's thread runs none of them, nor does a session with several repositories. Two commands do the work there:
#   require-verify.sh verified the verify skill's last step: records the working tree
#   require-verify.sh push     git's pre-push hook, through pre-push.sh: holds the push of a commit whose tree was never
#                              recorded and is that of no branch the remote is known to have
set -uo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = true ] || exit 0

root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
cd "$root" || exit 0
state=$(git rev-parse --absolute-git-dir 2>/dev/null)/factory-verify || exit 0
mkdir -p "$state" || exit 0
# Every tree recorded in the clone or in a worktree of it, one per line: git can push a branch none of them has out.
trees=$(git rev-parse --path-format=absolute --git-common-dir)/factory-verify/trees
mkdir -p "${trees%/*}" || exit 0

# The tree object of everything in the working tree that git does not ignore. A commit leaves it as it was, so a
# session that verified, then committed and pushed, is not sent back.
tree_now() {
  local scratch tree
  scratch=$(mktemp -d) || return 1
  # -p: git compares the contents of a file as recent as the index, which a copy dated now would hide.
  cp -p "$(git rev-parse --git-path index)" "$scratch/index" 2>/dev/null
  tree=$(GIT_INDEX_FILE=$scratch/index git add -A . >/dev/null 2>&1 && GIT_INDEX_FILE=$scratch/index git write-tree 2>/dev/null)
  rm -rf "$scratch"
  [ -n "$tree" ] && printf '%s\n' "$tree"
}

case "${1:-}" in
  start)
    # The clone's first start alone: a resume or a compaction starts the session again after its edits.
    [ -e "$state/start" ] && exit 0
    tree=$(tree_now) || exit 0
    printf '%s\n' "$tree" >"$state/start"
    ;;
  record | verified)
    if [ "$1" = record ]; then
      skill=$(jq -r '.tool_input.skill // empty' 2>/dev/null)
      [ "$skill" = verify ] || exit 0
    fi
    tree=$(tree_now) || exit 0
    printf '%s\n' "$tree" >"$state/tree"
    printf '%s\n' "$tree" >>"$trees"
    rm -f "$state/sent"
    ;;
  stop)
    tree=$(tree_now) || exit 0
    # A session that changed nothing since it started has nothing to verify: one that stops as blocked, one that
    # only reads, one that wakes on a branch whose commits another session made. Where no start was recorded, the
    # tree counts as changed.
    [ "$tree" = "$(cat "$state/start" 2>/dev/null)" ] && exit 0
    if [ "$tree" = "$(cat "$state/tree" 2>/dev/null)" ]; then
      rm -f "$state/sent"
      exit 0
    fi
    sent=$(cat "$state/sent" 2>/dev/null)
    if [ "${sent:-0}" -ge 2 ]; then
      rm -f "$state/sent"
      exit 0
    fi
    echo $((${sent:-0} + 1)) >"$state/sent"
    echo "The working tree changed since the verify skill last ran. Run the verify skill again, then report in the session the command it ran and its result, and show its proof in the pull request." >&2
    exit 2
    ;;
  push)
    # A recorded start tells a session that runs the hooks above: they send it back at the end of its turn.
    [ -e "${trees%/*}/start" ] && exit 0
    # What the remote holds has nothing left to verify: a branch that starts where another ends.
    known=$(
      cat "$trees" 2>/dev/null
      git for-each-ref --format='%(tree)' refs/remotes
    )
    # One line per ref pushed: its name, its commit, the remote's name, the remote's commit. A deletion has no commit.
    while read -r ref commit _; do
      tree=$(git rev-parse --quiet --verify "$commit^{tree}") || continue
      grep -qxF "$tree" <<<"$known" && continue
      # No count of refusals, unlike `stop`: a push let through on the third try teaches to push three times.
      echo "Push held: the verify skill has not recorded the tree of $ref, ${commit:0:8}. Run it on the change, down to its last step, which records the working tree; commit that tree whole, then push. Until then every push of it is held." >&2
      exit 1
    done
    ;;
  *)
    echo "usage: require-verify.sh start|record|stop|verified|push" >&2
    exit 1
    ;;
esac
