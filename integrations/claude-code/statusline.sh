#!/bin/sh
#
# Status line wrapper: runs the status line you already had, unchanged, and forwards the
# Claude subscription windows (rate_limits.five_hour / seven_day: used_percentage, resets_at) to
# Torrelume at most once a minute per machine (the subscription meter).
#
#   - The inner status line is $TORRELUME_STATUSLINE_INNER (set by install.sh in the statusLine command
#     itself, from the command you had). In a repo install with none set, it is your user-level
#     statusLine from ~/.claude/settings.json (Claude Code shows a project's status line instead of
#     yours, so the wrapper puts yours back).
#   - It gets exactly the bytes Claude Code sent on stdin; its stdout and stderr go straight
#     through (never captured, so never altered), and its exit status is ours.
#   - The forward runs only after it, only when 60 s have passed since this machine's last one
#     (timestamp file + lock), extracts the two windows with jq, and sends them from a detached
#     background process with a 2 s cap: the status line never waits for Torrelume, and nothing
#     happens when Torrelume is unreachable.
#   - Nested wrappers (a repo wrapper running your user-level wrapper) forward once:
#     TORRELUME_STATUSLINE_ACTIVE marks the inner run.
#
# The inner command is run with `sh -c`, as Claude Code itself runs a statusLine command: it is your
# own configured command, never anything from the session's input.
set +x
_scope=user
for _a in "$@"; do
  case $_a in --torrelume-pack=repo) _scope=repo ;; esac
done
_here=$(CDPATH='' cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)
_inner=${TORRELUME_STATUSLINE_INNER-}
_nested=${TORRELUME_STATUSLINE_ACTIVE-}

# A private copy of stdin (mktemp files are 0600), so the inner status line and the forward both
# read the exact bytes. Without one, the inner one still gets the live stdin.
_in=$(mktemp "${TMPDIR:-/tmp}/torrelume-statusline.XXXXXX" 2>/dev/null) || _in=
if [ -n "$_in" ]; then
  trap 'rm -f "$_in"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  cat >"$_in"
fi

if [ -z "$_inner" ] && [ "$_scope" = repo ] && [ -z "$_nested" ] && command -v jq >/dev/null 2>&1; then
  _inner=$(jq -r '.statusLine.command // empty | strings' \
    "${CLAUDE_CONFIG_DIR:-${HOME-}/.claude}/settings.json" 2>/dev/null) || _inner=
fi

_rc=0
if [ -n "$_inner" ]; then
  if [ -n "$_in" ]; then
    TORRELUME_STATUSLINE_ACTIVE=1 sh -c "$_inner" <"$_in"
  else
    TORRELUME_STATUSLINE_ACTIVE=1 sh -c "$_inner"
  fi
  _rc=$?
fi

if [ -z "$_nested" ] && [ -n "$_in" ] && [ -n "$_here" ] && [ -f "$_here/lib.sh" ]; then
  # In a subshell: lib.sh sets umask and LC_ALL, which must not leak into anything else.
  ( . "$_here/lib.sh" && torrelume_statusline_forward "$_in" ) </dev/null >/dev/null 2>&1
fi
exit "$_rc"
