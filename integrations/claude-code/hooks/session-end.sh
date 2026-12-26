#!/bin/sh
#
# Claude Code SessionEnd hook: tells Torrelume the session ended (and why), in the
# background, and returns at once (SessionEnd hooks share a 1.5 s budget). Always exits 0.
# Also prunes this machine's week-old Stop markers. See lib.sh.
set +x
_pack=$(CDPATH='' cd -- "$(dirname -- "$0")/.." 2>/dev/null && pwd) || exit 0
. "$_pack/lib.sh" || exit 0
_input=$(cat)
torrelume_scope_from_args "$@" || exit 0
if _d=$(torrelume_state_dir) && [ -d "$_d/stop" ]; then
  find "$_d/stop" -type f -mtime +7 -exec rm -f {} + 2>/dev/null
fi
torrelume_have_key || exit 0
torrelume_need jq curl || exit 0

_body=$(printf '%s' "$_input" | jq -c '
  select((.session_id | type) == "string"
         and (.session_id | test("\\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\\z")))
  | { event: "session_end", session_id,
      data: (if (.reason | type) == "string" and (.reason | test("\\A[a-z][a-z_]{0,39}\\z"))
             then { reason } else {} end) }
' 2>/dev/null) || exit 0
[ -n "$_body" ] && torrelume_send_detached "$_body" session_end
exit 0
