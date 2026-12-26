#!/bin/sh
#
# Claude Code Stop hook: when the session is linked to a Torrelume task ($TORRELUME_TASK_ID) and
# that task got no update from this agent during the session, make Claude continue once with a
# short reminder to update it. Otherwise (and whenever anything goes wrong) it does nothing.
#
# Never a loop: no task id → nothing; `stop_hook_active` (Claude is already continuing because of a
# Stop hook) → nothing; a per-session marker on this machine → at most one reminder (or one
# "already updated" answer) per session; Torrelume itself records the reminder and answers it only
# once; Torrelume unreachable, slow (2 s), erroring or refusing → nothing. Claude Code caps Stop-hook
# continuations as well. See lib.sh.
set +x
_pack=$(CDPATH='' cd -- "$(dirname -- "$0")/.." 2>/dev/null && pwd) || exit 0
. "$_pack/lib.sh" || exit 0
_input=$(cat)
_task=${TORRELUME_TASK_ID-}
[ -n "$_task" ] || exit 0
if ! torrelume_is_uuid "$_task"; then
  torrelume_log stop "TORRELUME_TASK_ID is not a uuid; no reminder"
  exit 0
fi
torrelume_scope_from_args "$@" || exit 0
torrelume_have_key || exit 0
torrelume_need jq curl || exit 0

_fields=$(printf '%s' "$_input" | jq -r '
  select((.session_id | type) == "string"
         and (.session_id | test("\\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\\z")))
  | "\(.session_id) \(if .stop_hook_active == true then 1 else 0 end)"
' 2>/dev/null) || exit 0
_sid=${_fields% *}
_active=${_fields##* }
[ -n "$_sid" ] && [ "$_sid" != "$_fields" ] || exit 0
[ "$_active" = 0 ] || exit 0

_d=$(torrelume_state_dir) || exit 0
_mark=$_d/stop/$_sid
[ -e "$_mark" ] && exit 0

_b=$(mktemp "$_d/body.XXXXXX" 2>/dev/null) || exit 0
_r=$_b.resp
trap 'rm -f "$_b" "$_r"' EXIT
jq -nc --arg sid "$_sid" --arg task "$_task" \
  '{ event: "stop", session_id: $sid, data: { task_id: $task } }' >"$_b" 2>/dev/null || exit 0

_code=$(torrelume_post "$_b" "$_r")
_rc=$?
if [ "$_rc" -ne 0 ] || [ "$_code" != 200 ]; then
  torrelume_log_result stop "$_rc" "$_code"
  exit 0
fi

_answer=$(jq -r '
  if .ok == true and .remind == true then "remind"
  elif .ok == true and (.task_updated == true or .reminded_before == true) then "settled"
  else "none" end
' "$_r" 2>/dev/null)

case $_answer in
  remind)
    mkdir -p "$_d/stop" 2>/dev/null && : >"$_mark"
    jq -nc --arg task "$_task" '{
      decision: "block",
      reason: ("Before you stop: update Torrelume task " + $task + " with task_update or task_comment "
               + "(what changed, what is next; long write-ups with report_attach). "
               + "This reminder is shown once per session.")
    }'
    ;;
  settled)
    mkdir -p "$_d/stop" 2>/dev/null && : >"$_mark"
    ;;
esac
exit 0
