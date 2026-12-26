#!/usr/bin/env bash
#
# torrelume-kanban-sync.sh — the back-stop that keeps task status honest: Hermes Kanban → Torrelume.
#
# Workers report through the CLI, but a worker can be killed or forget. Run this every five minutes:
#   1. `hermes kanban --board <board> list --json`, in the Hermes container or on this host.
#   2. Map each Kanban status to a task status. A card that is `running` but has had no activity
#      for $TORRELUME_STALE_MINUTES (default 20) counts as `blocked`: its worker is probably dead.
#   3. Compare with the state file and POST only the changes to /api/webhooks/ingest, as
#      `task.update` keyed on `external_ref` (the Kanban id).
#   4. A card with no task in Torrelume answers `404 not_found` and is skipped until its status
#      changes. Any other failure is rolled back in the state file and retried on the next run.
#
# Install (Linux; needs bash, curl, python3, flock, and docker when Hermes runs in a container):
#   install -m 0750 torrelume-kanban-sync.sh /usr/local/bin/torrelume-kanban-sync.sh
#   install -d -m 0700 /etc/torrelume /var/lib/torrelume
#   # /etc/torrelume/kanban-sync.env, mode 0600:
#   #   TORRELUME_BASE_URL=https://torrelume.example.com
#   #   TORRELUME_INGEST_KEY=gsk_…            a key with the scopes `ingest` and `tasks:any`
#   #   HERMES_CONTAINER=hermes-agent        leave it out when `hermes` runs on this host
#   # crontab:
#   */5 * * * * /usr/local/bin/torrelume-kanban-sync.sh >> /var/log/torrelume-kanban-sync.log 2>&1
#
# --dry-run prints what would be sent; it sends nothing and leaves the state file alone.
# Exit codes: 0 ok (skipped cards included) · 1 configuration or CLI failure · 2 a POST failed.

set -Eeuo pipefail

ENV_FILE="${TORRELUME_SYNC_ENV:-/etc/torrelume/kanban-sync.env}"
# shellcheck disable=SC1090
[ -r "$ENV_FILE" ] && . "$ENV_FILE"

HERMES_CONTAINER="${HERMES_CONTAINER:-}"
HERMES_UID="${HERMES_UID:-10000}"
HERMES_BIN="${HERMES_BIN:-hermes}"
KANBAN_BOARD="${TORRELUME_KANBAN_BOARD:-torrelume}"
STATE_FILE="${TORRELUME_SYNC_STATE:-/var/lib/torrelume/kanban-sync.json}"
STALE_MINUTES="${TORRELUME_STALE_MINUTES:-20}"
TORRELUME_BASE_URL="${TORRELUME_BASE_URL:-}"
TORRELUME_INGEST_KEY="${TORRELUME_INGEST_KEY:-}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

log() { printf '%s torrelume-kanban-sync %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR $*"; exit "${2:-1}"; }

[ -n "$TORRELUME_BASE_URL" ] || die "TORRELUME_BASE_URL not set (see $ENV_FILE)"
[ -n "$TORRELUME_INGEST_KEY" ] || [ "$DRY_RUN" = 1 ] || die "TORRELUME_INGEST_KEY not set (see $ENV_FILE)"

# One instance at a time: a slow host must not stack runs.
LOCK_FILE="${TORRELUME_SYNC_LOCK:-/run/lock/torrelume-kanban-sync.lock}"
exec 9>"$LOCK_FILE" || die "cannot open lock $LOCK_FILE"
flock -n 9 || { log "another run is in progress, skipping"; exit 0; }

# How to reach the Hermes CLI: in its container, or on this host.
HERMES=("$HERMES_BIN")
[ -z "$HERMES_CONTAINER" ] || HERMES=(docker exec -u "$HERMES_UID" "$HERMES_CONTAINER" "$HERMES_BIN")

# ----------------------------------------------------------------- 1. list tasks
BOARD_JSON="$("${HERMES[@]}" kanban --board "$KANBAN_BOARD" list --json 2>/dev/null)" \
  || die "hermes kanban list failed"
[ -n "$BOARD_JSON" ] || die "hermes kanban list returned nothing"

# --------------------------------------------- 2+3. map, diff, emit only changes
# stdout of this block: one "<external_ref>\t<status>" line per CHANGED card. It also rewrites
# $STATE_FILE atomically with the full current mapping (not in a dry run).
CHANGES="$(
  STATE_FILE="$STATE_FILE" STALE_MINUTES="$STALE_MINUTES" KANBAN_BOARD="$KANBAN_BOARD" \
  DRY_RUN="$DRY_RUN" \
  python3 - "$BOARD_JSON" "${HERMES[@]}" <<'PY'
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile

# Hermes Kanban status -> the task status that ingest accepts.
STATUS_MAP = {
    "triage": "todo",
    "todo": "todo",
    "scheduled": "todo",
    "ready": "todo",
    "running": "in_progress",
    "blocked": "blocked",
    "review": "review",
    "done": "done",
    "archived": "cancelled",
    "cancelled": "cancelled",
    # A worker that ended badly
    "gave_up": "blocked",
    "crashed": "blocked",
    "timed_out": "blocked",
    "failed": "blocked",
}

state_path = os.environ["STATE_FILE"]
stale_minutes = int(os.environ.get("STALE_MINUTES") or 20)

raw = sys.argv[1]
hermes = sys.argv[2:]
try:
    data = json.loads(raw)
except json.JSONDecodeError as exc:
    print(f"kanban list is not JSON: {exc}", file=sys.stderr)
    sys.exit(1)

tasks = data.get("tasks", data) if isinstance(data, dict) else data
if not isinstance(tasks, list):
    print("kanban list JSON has no task array", file=sys.stderr)
    sys.exit(1)


def task_id(task):
    for key in ("id", "task_id", "key", "slug"):
        value = task.get(key)
        if isinstance(value, (str, int)) and str(value):
            return str(value)
    return None


def parse_ts(value):
    """Kanban timestamps are epoch seconds; ISO strings are accepted too."""
    if isinstance(value, bool) or value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        try:
            return dt.datetime.fromtimestamp(float(value), tz=dt.timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        try:
            return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            try:
                return dt.datetime.fromtimestamp(float(value), tz=dt.timezone.utc)
            except ValueError:
                return None
    return None


def last_activity(ref):
    """Newest event or comment from `kanban show --json`. The list only carries `started_at`, so
    a long healthy run would look dead; `show` has the heartbeats too. None when unavailable."""
    cmd = [*hermes, "kanban", "--board", os.environ["KANBAN_BOARD"], "show", "--json", ref]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
        data = json.loads(proc.stdout or "{}")
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        return None
    newest = None
    for key in ("events", "comments"):
        for item in data.get(key) or []:
            if isinstance(item, dict):
                ts = parse_ts(item.get("created_at") or item.get("ts"))
                if ts and (newest is None or ts > newest):
                    newest = ts
    return newest


def is_stale(task, ref):
    ts = last_activity(ref)
    if ts is None:
        for key in ("heartbeat_at", "updated_at", "last_activity_at", "started_at"):
            ts = parse_ts(task.get(key))
            if ts:
                break
    if ts is None:
        return False
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    age = dt.datetime.now(dt.timezone.utc) - ts
    return age > dt.timedelta(minutes=stale_minutes)


try:
    with open(state_path, encoding="utf-8") as fh:
        previous = json.load(fh)
    if not isinstance(previous, dict):
        previous = {}
except (OSError, json.JSONDecodeError):
    previous = {}

current = {}
for task in tasks:
    if not isinstance(task, dict):
        continue
    ref = task_id(task)
    if not ref:
        continue
    kanban_status = str(task.get("status") or "").lower()
    mapped = STATUS_MAP.get(kanban_status)
    if mapped is None:
        continue
    # A killed worker: still "running" on the board but nothing has touched it.
    if mapped == "in_progress" and is_stale(task, ref):
        mapped = "blocked"
    current[ref] = mapped
    if previous.get(ref) != mapped:
        print(f"{ref}\t{mapped}")

if os.environ["DRY_RUN"] == "1":
    sys.exit(0)
tmp_fd, tmp_path = tempfile.mkstemp(dir=os.path.dirname(state_path) or ".",
                                    prefix=".torrelume-sync-state.")
with os.fdopen(tmp_fd, "w", encoding="utf-8") as fh:
    json.dump(current, fh, sort_keys=True)
os.replace(tmp_path, state_path)
os.chmod(state_path, 0o600)
PY
)" || die "status diff failed"

if [ -z "$CHANGES" ]; then
  log "no status changes"
  exit 0
fi

# ------------------------------------------------------------------- 4. ingest
INGEST_URL="${TORRELUME_BASE_URL%/}/api/webhooks/ingest"
RESPONSE="$(mktemp)"
trap 'rm -f "$RESPONSE"' EXIT
failures=0
sent=0
skipped=0

while IFS=$'\t' read -r ref status; do
  [ -n "$ref" ] || continue
  body="$(python3 -c 'import json,sys; print(json.dumps({"type":"task.update","external_ref":sys.argv[1],"patch":{"status":sys.argv[2]}}))' "$ref" "$status")"

  if [ "$DRY_RUN" = 1 ]; then
    log "DRY-RUN POST $INGEST_URL $body"
    sent=$((sent + 1))
    continue
  fi

  # The key goes to curl on stdin, so it never shows in the process list.
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$TORRELUME_INGEST_KEY" | curl -sS --config - \
    -o "$RESPONSE" -w '%{http_code}' \
    --max-time 20 --retry 2 --retry-delay 2 \
    -X POST "$INGEST_URL" \
    -H 'Content-Type: application/json' \
    -H 'Accept: application/json' \
    --data-binary "$body" || echo 000)"

  if [ "$code" = "200" ] || [ "$code" = "201" ]; then
    sent=$((sent + 1))
    log "ok ref=$ref status=$status http=$code"
  elif [ "$code" = "404" ] && grep -Eq '"code"[[:space:]]*:[[:space:]]*"not_found"' "$RESPONSE" 2>/dev/null; then
    # No task carries this external_ref: a card made on the board by hand or by another agent.
    # It stays in the state file, so it is not tried again until its status changes. A 404 from a
    # wrong address (HTML, no JSON code) still falls through to FAIL below.
    skipped=$((skipped + 1))
    log "skip ref=$ref status=$status (no such task: a Kanban-only card)"
  else
    failures=$((failures + 1))
    log "FAIL ref=$ref status=$status http=$code body=$(head -c 300 "$RESPONSE" 2>/dev/null)"
    # Roll this ref back out of the state file so the next run retries it.
    python3 - "$STATE_FILE" "$ref" <<'PY' || true
import json, sys
path, ref = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as fh:
        state = json.load(fh)
except Exception:
    sys.exit(0)
state.pop(ref, None)
with open(path, "w", encoding="utf-8") as fh:
    json.dump(state, fh, sort_keys=True)
PY
  fi
  : >"$RESPONSE"
done <<< "$CHANGES"

log "done sent=$sent skipped=$skipped failures=$failures"
[ "$failures" -eq 0 ] || exit 2
exit 0
