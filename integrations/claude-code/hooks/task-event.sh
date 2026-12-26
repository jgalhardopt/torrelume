#!/bin/sh
#
# Claude Code TaskCreated / TaskCompleted hook: counts the session's own todo items in
# Torrelume (agent_sessions.todos_created / todos_completed), in the background. Sends the kind only,
# never the todo's subject or description: Claude's todos are not Torrelume tasks;
# sessions manage Torrelume tasks through the MCP tools. Never blocks (exit 2 here would refuse the
# todo), always exits 0.  Usage: task-event.sh created|completed --torrelume-pack=<scope>
set +x
_pack=$(CDPATH='' cd -- "$(dirname -- "$0")/.." 2>/dev/null && pwd) || exit 0
. "$_pack/lib.sh" || exit 0
_input=$(cat)
case ${1-} in created | completed) _kind=$1 ;; *) exit 0 ;; esac
torrelume_scope_from_args "$@" || exit 0
torrelume_have_key || exit 0
torrelume_need jq curl || exit 0

_body=$(printf '%s' "$_input" | jq -c --arg kind "$_kind" '
  select((.session_id | type) == "string"
         and (.session_id | test("\\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\\z")))
  | { event: "task_event", session_id, data: { kind: $kind } }
' 2>/dev/null) || exit 0
[ -n "$_body" ] && torrelume_send_detached "$_body" task_event
exit 0
