#!/bin/sh
#
# Claude Code SessionStart hook: tells Torrelume a session started (agent_sessions), in the
# background, and returns at once. Prints nothing (SessionStart stdout would become context for
# Claude) and always exits 0. Sends only: session id, start source, model id, the cwd's basename,
# and $TORRELUME_PROJECT_ID / $TORRELUME_TASK_ID when they are uuids. See lib.sh.
set +x
_pack=$(CDPATH='' cd -- "$(dirname -- "$0")/.." 2>/dev/null && pwd) || exit 0
. "$_pack/lib.sh" || exit 0
_input=$(cat)
torrelume_scope_from_args "$@" || exit 0
torrelume_have_key || exit 0
torrelume_need jq curl || exit 0

_body=$(printf '%s' "$_input" | jq -c \
  --arg project "${TORRELUME_PROJECT_ID-}" --arg task "${TORRELUME_TASK_ID-}" '
  def uuid: test("\\A[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\z");
  def basename:
    if type == "string" then
      (split("/") | map(select(length > 0)) | last // "")
      | explode | map(select(. >= 32 and . != 127 and . != 92)) | implode | .[0:100]
    else "" end;
  select((.session_id | type) == "string"
         and (.session_id | test("\\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\\z")))
  | { event: "session_start", session_id, data: ({}
      + (if (.source | type) == "string"
            and (.source | IN("startup", "resume", "clear", "compact", "fork"))
         then { source } else {} end)
      + (if (.model | type) == "string"
            and (.model | test("\\A[A-Za-z0-9][\\[\\]A-Za-z0-9._:/@-]{0,119}\\z"))
         then { model } else {} end)
      + ((.cwd | basename) as $c | if ($c | length) > 0 then { cwd_name: $c } else {} end)
      + (if ($project | uuid) then { project_id: $project } else {} end)
      + (if ($task | uuid) then { task_id: $task } else {} end)) }
' 2>/dev/null) || exit 0
[ -n "$_body" ] && torrelume_send_detached "$_body" session_start
exit 0
