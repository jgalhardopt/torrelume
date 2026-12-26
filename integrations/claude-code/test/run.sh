#!/usr/bin/env bash
#
# Tests for the Claude Code pack's shell side: the hooks, the status-line wrapper, the CI
# gate and the installer, against a local mock of Torrelume (mock-server.mjs). Plain bash (3.2 is
# enough), needs jq, curl and node or python3 (the mock server and a few helpers). Everything happens under a fresh temp directory with its own
# HOME; nothing outside it is read or written (in particular not your ~/.claude or ~/.config).
#
#   bash integrations/claude-code/test/run.sh        # all
#   bash integrations/claude-code/test/run.sh stop   # only tests whose name contains "stop"
#
# Exit 0 when every test passed.
set -u
PACK=$(cd "$(dirname "$0")/.." && pwd)
FILTER=${1-}
command -v jq >/dev/null && command -v curl >/dev/null || { echo "needs jq and curl" >&2; exit 2; }
if command -v node >/dev/null; then RT=node
elif command -v python3 >/dev/null; then RT=python3
else echo "needs node or python3" >&2; exit 2; fi

T=$(mktemp -d "${TMPDIR:-/tmp}/torrelume-pack-test.XXXXXX")
T=$(cd "$T" && pwd -P)
SRV=$T/srv
mkdir -p "$SRV"
if [ "$RT" = node ]; then node "$PACK/test/mock-server.mjs" "$SRV" &
else python3 -I "$PACK/test/mock-server.py" "$SRV" & fi
SRV_PID=$!
cleanup() {
  kill "$SRV_PID" 2>/dev/null
  wait "$SRV_PID" 2>/dev/null
  rm -rf "$T"
}
trap cleanup EXIT
for _ in $(seq 1 50); do [ -s "$SRV/port" ] && break; sleep 0.1; done
[ -s "$SRV/port" ] || { echo "mock server did not start" >&2; exit 2; }
PORT=$(cat "$SRV/port")
URL=http://127.0.0.1:$PORT

# A port nothing listens on (bound and released).
if [ "$RT" = node ]; then
  DEAD_PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  new_key() { printf 'gsk_%s' "$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))')"; }
  now_ms() { node -e 'process.stdout.write(String(Date.now()))'; }
else
  DEAD_PORT=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
  new_key() { printf 'gsk_%s' "$(python3 -I -c 'import base64,os,sys; sys.stdout.write(base64.urlsafe_b64encode(os.urandom(24)).decode())')"; }
  now_ms() { python3 -I -c 'import time,sys; sys.stdout.write(str(int(time.time()*1000)))'; }
fi
KEY=$(new_key)
case $(now_ms) in '' | *[!0-9]*) echo "now_ms is broken" >&2; exit 2 ;; esac
SESSION=0b7f6a52-3c1e-4d55-9a0e-1a2b3c4d5e6f
TASK=33333333-3333-4333-8333-333333333333
PROJECT=11111111-1111-4111-8111-111111111111

PASS=0
FAIL=0
FAILED=()

ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); FAILED+=("$CURRENT: $1"); printf '  FAIL %s\n' "$1"; }
check() { # description, then a command that must succeed
  local d=$1; shift
  if "$@"; then ok "$d"; else bad "$d"; fi
}

# A fresh world per test: HOME, key file, state, an empty request log, mode ok.
fresh() {
  # Let any detached send from the previous test land before the log is emptied.
  sleep 0.3
  export HOME=$T/home-$1
  rm -rf "$HOME"
  mkdir -p "$HOME/.config/torrelume"
  printf '%s\n' "$KEY" >"$HOME/.config/torrelume/key"
  chmod 600 "$HOME/.config/torrelume/key"
  unset XDG_CONFIG_HOME XDG_STATE_HOME TORRELUME_KEY TORRELUME_TASK_ID TORRELUME_PROJECT_ID CLAUDE_PROJECT_DIR \
    CLAUDE_CONFIG_DIR TORRELUME_PACK_HOME TORRELUME_STATUSLINE_INNER TORRELUME_STATUSLINE_ACTIVE
  # The hooks' runtime state lives outside HOME here, so installer tests can compare HOME exactly.
  export TORRELUME_STATE_DIR=$T/state-$1
  rm -rf "$TORRELUME_STATE_DIR"
  export TORRELUME_URL=$URL
  : >"$SRV/requests.jsonl"
  echo ok >"$SRV/mode"
}
requests() { wc -l <"$SRV/requests.jsonl" | tr -d ' '; }
wait_requests() { # n [seconds]: wait until at least n requests arrived
  local n=$1 limit=$(( ${2:-3} * 10 )) i=0
  while [ "$(requests)" -lt "$n" ] && [ $i -lt $limit ]; do sleep 0.1; i=$((i + 1)); done
  [ "$(requests)" -ge "$n" ]
}
no_more_requests() { sleep "${1:-0.6}"; [ "$(requests)" -eq "${2:-0}" ]; }
last_body() { tail -n 1 "$SRV/requests.jsonl" | jq -r .body; }
last_auth() { tail -n 1 "$SRV/requests.jsonl" | jq -r '.headers.authorization // ""'; }
log_has() { grep -q -- "$1" "$TORRELUME_STATE_DIR/claude-pack.log" 2>/dev/null; }

start_input() {
  jq -nc --arg sid "${1:-$SESSION}" --arg cwd "${2:-/home/me/code/website-2}" '{
    session_id: $sid, transcript_path: "/home/me/.claude/projects/x/secret.jsonl", cwd: $cwd,
    hook_event_name: "SessionStart", source: "startup", model: "claude-opus-5-5[1m]",
    prompt: "the secret plan" }'
}
stop_input() {
  jq -nc --arg sid "${1:-$SESSION}" --argjson active "${2:-false}" '{
    session_id: $sid, transcript_path: "/x.jsonl", cwd: "/repo", hook_event_name: "Stop",
    stop_hook_active: $active, last_assistant_message: "I have finished; here is the private summary." }'
}
run_stop() { stop_input "$@" | sh "$PACK/hooks/stop.sh" --torrelume-pack=user; }

section() {
  CURRENT=$1
  if [ -n "$FILTER" ] && [[ $1 != *"$FILTER"* ]]; then return 1; fi
  printf '%s\n' "$1"
  return 0
}

# --------------------------------------------------------------------------------------------------
if section "session-start"; then
  fresh ss
  export TORRELUME_PROJECT_ID=$PROJECT TORRELUME_TASK_ID=$TASK
  out=$(start_input | sh "$PACK/hooks/session-start.sh" --torrelume-pack=user); rc=$?
  check "exits 0 and prints nothing (SessionStart stdout would become context)" test "$rc:$out" = "0:"
  check "one request arrives (sent in the background)" wait_requests 1
  body=$(last_body)
  check "the envelope holds exactly event, session_id, data" \
    test "$(printf '%s' "$body" | jq -c 'keys')" = '["data","event","session_id"]'
  check "data: source, model, the cwd basename only, project and task ids" \
    test "$(printf '%s' "$body" | jq -c .data)" = "{\"source\":\"startup\",\"model\":\"claude-opus-5-5[1m]\",\"cwd_name\":\"website-2\",\"project_id\":\"$PROJECT\",\"task_id\":\"$TASK\"}"
  check "no prompt, no transcript path, no full path in the body" \
    sh -c '! printf "%s" "$1" | grep -Eq "secret|transcript|/home"' _ "$body"
  check "the key arrives in the Authorization header" test "$(last_auth)" = "Bearer $KEY"
  check "and nowhere else in the request" sh -c '! printf "%s" "$1" | grep -qF "$2"' _ "$body" "$KEY"

  fresh ss2
  echo hang >"$SRV/mode"
  t0=$(now_ms); out=$(start_input | sh "$PACK/hooks/session-start.sh" --torrelume-pack=user); rc=$?; t1=$(now_ms)
  check "torrelume hanging: still returns at once (detached send)" test $((t1 - t0)) -lt 1500
  check "… exit 0, nothing printed" test "$rc:$out" = "0:"
  sleep 2.5
  check "… and the background send gave up and logged the timeout" log_has "timed out"

  fresh ss3
  export TORRELUME_URL=http://127.0.0.1:$DEAD_PORT
  out=$(start_input | sh "$PACK/hooks/session-start.sh" --torrelume-pack=user); rc=$?
  sleep 1
  check "torrelume unreachable: exit 0, nothing printed, logged" sh -c 'test "$1" = "0:" && grep -q unreachable "$2"' _ "$rc:$out" "$TORRELUME_STATE_DIR/claude-pack.log"

  fresh ss4
  out=$(start_input "\$(touch $T/pwned)" | sh "$PACK/hooks/session-start.sh" --torrelume-pack=user); rc=$?
  check "a session id with a command substitution is not an id: nothing sent" no_more_requests 0.8 0
  check "… and nothing ran" test ! -e "$T/pwned"
  out=$(cd "$T" && start_input "$SESSION" '/repo/$(touch pwned2)`touch pwned3`' | sh "$PACK/hooks/session-start.sh" --torrelume-pack=user)
  wait_requests 1
  check "a cwd with \$(…) and backticks is sent as plain text, never run" \
    sh -c 'test ! -e "$1" && test ! -e "$2"' _ "$T/pwned2" "$T/pwned3"
  check "… as its basename only" test "$(last_body | jq -r .data.cwd_name)" = '$(touch pwned2)`touch pwned3`'
  out=$(jq -nc --arg sid "$SESSION" '{session_id: $sid, cwd: "/r", source: "x; rm -rf /", model: "m $(id)"}' |
    sh "$PACK/hooks/session-start.sh" --torrelume-pack=user)
  wait_requests 2
  check "an unknown source and a model that is not an id are dropped" test "$(last_body | jq -c .data)" = '{"cwd_name":"r"}'

  fresh ss5
  mkdir -p "$HOME/proj/.claude/torrelume" && echo "torrelume-claude-pack 1" >"$HOME/proj/.claude/torrelume/VERSION"
  CLAUDE_PROJECT_DIR=$HOME/proj sh "$PACK/hooks/session-start.sh" --torrelume-pack=user < <(start_input)
  check "user scope steps aside in a repo with its own pack copy (no double report)" no_more_requests 0.8 0
  CLAUDE_PROJECT_DIR=$HOME/proj sh "$PACK/hooks/session-start.sh" --torrelume-pack=repo < <(start_input)
  check "… while the repo copy reports" wait_requests 1
fi

# --------------------------------------------------------------------------------------------------
if section "stop"; then
  fresh st
  out=$(run_stop); rc=$?
  check "no TORRELUME_TASK_ID: exit 0, nothing printed, no request" sh -c 'test "$1" = "0:"' _ "$rc:$out"
  check "… no request at all" no_more_requests 0.3 0

  export TORRELUME_TASK_ID=$TASK
  echo remind >"$SRV/mode"
  out=$(run_stop); rc=$?
  check "task not updated: one block decision on stdout, exit 0" \
    test "$(printf '%s' "$out" | jq -r '.decision')" = block
  check "… whose reason names the task and task_update / task_comment" \
    sh -c 'printf "%s" "$1" | jq -er ".reason | test(\"$2\") and test(\"task_update\") and test(\"task_comment\")" >/dev/null' _ "$out" "$TASK"
  check "… the request carried event stop, the session and the task, nothing else" \
    test "$(last_body | jq -c .)" = "{\"event\":\"stop\",\"session_id\":\"$SESSION\",\"data\":{\"task_id\":\"$TASK\"}}"
  check "… and not the last assistant message" sh -c '! grep -q "private summary" "$1"' _ "$SRV/requests.jsonl"
  n=$(requests)
  out=$(run_stop)
  check "a second stop in the same session: nothing printed (once per session)" test -z "$out"
  check "… and Torrelume is not even asked" test "$(requests)" -eq "$n"
  out=$(run_stop 1c9b6f4e-0000-4000-8000-00000000abcd)
  check "another session gets its own one reminder" test "$(printf '%s' "$out" | jq -r .decision)" = block

  fresh st2
  export TORRELUME_TASK_ID=$TASK
  echo remind >"$SRV/mode"
  out=$(run_stop "$SESSION" true)
  check "stop_hook_active: never blocks, never asks" sh -c 'test -z "$1"' _ "$out"
  check "… no request" no_more_requests 0.3 0

  fresh st3
  export TORRELUME_TASK_ID=$TASK
  echo updated >"$SRV/mode"
  out=$(run_stop)
  check "task updated in the session: nothing printed" test -z "$out"
  n=$(requests)
  echo remind >"$SRV/mode"
  out=$(run_stop)
  check "… and the session is settled: later stops neither ask nor block" sh -c 'test -z "$1" && test "$2" -eq "$3"' _ "$out" "$(requests)" "$n"

  fresh st4
  export TORRELUME_TASK_ID=$TASK
  echo 500 >"$SRV/mode"
  out=$(run_stop); rc=$?
  check "torrelume 500: exit 0, nothing printed (fails open)" test "$rc:$out" = "0:"
  check "… logged" log_has "HTTP 500"
  echo remind >"$SRV/mode"
  out=$(run_stop)
  check "… and a failed call uses up nothing: the next stop may still remind" test "$(printf '%s' "$out" | jq -r .decision)" = block

  fresh st5
  export TORRELUME_TASK_ID=$TASK
  echo hang >"$SRV/mode"
  t0=$(now_ms); out=$(run_stop); rc=$?; t1=$(now_ms)
  check "torrelume hanging: gives up after ~2 s" test $((t1 - t0)) -lt 3500
  check "… exit 0, nothing printed, logged" sh -c 'test "$1" = "0:" && grep -q "timed out" "$2"' _ "$rc:$out" "$TORRELUME_STATE_DIR/claude-pack.log"

  fresh st6
  export TORRELUME_TASK_ID=$TASK TORRELUME_URL=http://127.0.0.1:$DEAD_PORT
  t0=$(now_ms); out=$(run_stop); rc=$?; t1=$(now_ms)
  check "torrelume unreachable: exit 0, nothing printed, quickly" sh -c 'test "$1" = "0:" && test "$2" -lt 2500' _ "$rc:$out" $((t1 - t0))

  fresh st7
  export TORRELUME_TASK_ID="not-a-uuid; touch $T/pwned4"
  out=$(run_stop)
  check "a TORRELUME_TASK_ID that is not a uuid: nothing sent, nothing run" \
    sh -c 'test -z "$1" && test ! -e "$2"' _ "$out" "$T/pwned4"
  check "… no request" no_more_requests 0.3 0
  export TORRELUME_TASK_ID=$TASK
  out=$(jq -nc '{session_id: "../../etc/passwd", stop_hook_active: false}' | sh "$PACK/hooks/stop.sh" --torrelume-pack=user)
  check "a session id that is a path: nothing sent, no marker outside the state dir" \
    sh -c 'test -z "$1" && test ! -e "$2"' _ "$out" "$TORRELUME_STATE_DIR/../../etc/passwd"
  out=$(printf 'not json at all' | sh "$PACK/hooks/stop.sh" --torrelume-pack=user); rc=$?
  check "stdin that is not JSON: exit 0, nothing" test "$rc:$out" = "0:"
fi

# --------------------------------------------------------------------------------------------------
if section "key"; then
  fresh key1
  export TORRELUME_TASK_ID=$TASK
  echo remind >"$SRV/mode"
  chmod 644 "$HOME/.config/torrelume/key"
  out=$(run_stop)
  check "key file 644: refused, nothing sent" sh -c 'test -z "$1"' _ "$out"
  check "… no request" no_more_requests 0.3 0
  check "… logged with the mode" log_has "mode -rw-r--r--"
  chmod 640 "$HOME/.config/torrelume/key"
  out=$(run_stop)
  check "key file 640 (group read): refused too" no_more_requests 0.3 0
  chmod 600 "$HOME/.config/torrelume/key"
  mv "$HOME/.config/torrelume/key" "$HOME/real-key"
  ln -s "$HOME/real-key" "$HOME/.config/torrelume/key"
  out=$(run_stop)
  check "key file is a symlink: refused" no_more_requests 0.3 0
  rm -f "$HOME/.config/torrelume/key"
  printf 'gsk_short\n' >"$HOME/.config/torrelume/key"; chmod 600 "$HOME/.config/torrelume/key"
  out=$(run_stop)
  check "key file holding something that is not a key: refused" no_more_requests 0.3 0
  printf '%s\r\n' "$KEY" >"$HOME/.config/torrelume/key"
  out=$(run_stop)
  check "a key file with a CRLF line ending works" wait_requests 1
  check "… and sends exactly the key" test "$(last_auth)" = "Bearer $KEY"

  fresh key2
  export TORRELUME_TASK_ID=$TASK TORRELUME_KEY="gsk_bad key"
  out=$(run_stop)
  check "TORRELUME_KEY not a key: refused (the file is not used instead)" no_more_requests 0.3 0
  OTHER=$(new_key)
  export TORRELUME_KEY=$OTHER
  out=$(run_stop)
  wait_requests 1
  check "TORRELUME_KEY wins over the file" test "$(last_auth)" = "Bearer $OTHER"
  unset TORRELUME_KEY

  fresh key3
  export TORRELUME_TASK_ID=$TASK
  for bad in http://evil.example.com "http://localhost:$PORT@evil.example.com:1" http://localhost \
    "https://torrelume.example.com/path" "https://me@torrelume.example.com" "https://-x" \
    "https://a..b" "ftp://torrelume.example.com" "torrelume.example.com" "https://"; do
    export TORRELUME_URL=$bad
    rm -f "$TORRELUME_STATE_DIR/claude-pack.log"
    out=$(run_stop)
    check "$bad: refused, nothing sent, logged" sh -c 'test ! -s "$1" && grep -q "must be https" "$2"' _ \
      "$SRV/requests.jsonl" "$TORRELUME_STATE_DIR/claude-pack.log"
  done
  for good in https://torrelume.example.com https://torrelume.example.com:8443 http://127.0.0.1:3000/; do
    check "$good: accepted" test "$(TORRELUME_URL=$good sh -c '. "$1/lib.sh" && torrelume_base_url' _ "$PACK")" = "${good%/}"
  done

  fresh key3b
  export TORRELUME_TASK_ID=$TASK
  unset TORRELUME_URL
  out=$(run_stop)
  check "no address: there is no default host, nothing is sent" no_more_requests 0.3 0
  check "… logged" log_has "no address"
  check "no host name is built into the pack" \
    sh -c '! grep -rEn "https?://[a-z0-9-]+\.[a-z]" "$1/lib.sh" "$1/ci-gate.sh" "$1/hooks" "$1/statusline.sh" "$1/templates"' _ "$PACK"
  printf '%s\n' "$URL" >"$HOME/.config/torrelume/url"
  out=$(run_stop)
  check "the address in ~/.config/torrelume/url is used" wait_requests 1
  export TORRELUME_URL=https://evil.example.com
  : >"$SRV/requests.jsonl"
  rm -rf "$TORRELUME_STATE_DIR"
  out=$(run_stop)
  check "a different TORRELUME_URL (a project's settings) cannot redirect the key" no_more_requests 0.3 0
  check "… logged" log_has "differs from"

  fresh key4
  export TORRELUME_TASK_ID=$TASK
  echo hang >"$SRV/mode"
  ( run_stop >/dev/null ) &
  hp=$!
  sleep 0.8
  if [ "$(uname)" = Darwin ]; then procs=$(ps -axww -o command=); else procs=$(ps -eww -o args=); fi
  wait "$hp"
  check "while a call is in flight, no process argument holds the key" \
    sh -c '! printf "%s" "$1" | grep -qF "$2"' _ "$procs" "$KEY"
  check "… (the call was in flight: the mock saw it)" test "$(requests)" -ge 1

  fresh key5
  export TORRELUME_TASK_ID=$TASK
  echo remind >"$SRV/mode"
  printf 'verbose\ntrace-ascii = "%s"\n' "$T/curl-trace" >"$HOME/.curlrc"
  err=$(stop_input | sh -x "$PACK/hooks/stop.sh" --torrelume-pack=user 2>&1 >/dev/null)
  check "sh -x: the trace never shows the key (scripts turn tracing off)" \
    sh -c '! printf "%s" "$1" | grep -qF "$2"' _ "$err" "$KEY"
  check "a ~/.curlrc with verbose and trace-ascii is ignored (curl -q)" test ! -e "$T/curl-trace"
  check "… and nothing verbose reached stderr" sh -c '! printf "%s" "$1" | grep -q "Authorization"' _ "$err"
  check "the local log never holds the key" sh -c '! grep -rqF "$1" "$2"' _ "$KEY" "$TORRELUME_STATE_DIR"
fi

# --------------------------------------------------------------------------------------------------
if section "task-event"; then
  fresh te
  jq -nc --arg sid "$SESSION" '{session_id: $sid, hook_event_name: "TaskCreated", task_id: "task-001",
         task_subject: "Rotate the production secrets", task_description: "the private details"}' |
    sh "$PACK/hooks/task-event.sh" created --torrelume-pack=user; rc=$?
  check "TaskCreated: exit 0 (never refuses a todo)" test "$rc" -eq 0
  wait_requests 1
  check "sends the kind only" test "$(last_body | jq -c .)" = "{\"event\":\"task_event\",\"session_id\":\"$SESSION\",\"data\":{\"kind\":\"created\"}}"
  check "… never the todo's subject or description" sh -c '! grep -Eq "Rotate|private details" "$1"' _ "$SRV/requests.jsonl"
  jq -nc --arg sid "$SESSION" '{session_id: $sid}' | sh "$PACK/hooks/task-event.sh" deleted --torrelume-pack=user
  check "an unknown kind sends nothing" no_more_requests 0.5 1

  fresh se
  jq -nc --arg sid "$SESSION" '{session_id: $sid, reason: "prompt_input_exit", cwd: "/x"}' |
    sh "$PACK/hooks/session-end.sh" --torrelume-pack=user
  wait_requests 1
  check "SessionEnd: event, session, reason" test "$(last_body | jq -c .)" = "{\"event\":\"session_end\",\"session_id\":\"$SESSION\",\"data\":{\"reason\":\"prompt_input_exit\"}}"
  mkdir -p "$TORRELUME_STATE_DIR/stop"; : >"$TORRELUME_STATE_DIR/stop/old"; touch -t 202001010000 "$TORRELUME_STATE_DIR/stop/old"
  : >"$TORRELUME_STATE_DIR/stop/new"
  jq -nc --arg sid "$SESSION" '{session_id: $sid}' | sh "$PACK/hooks/session-end.sh" --torrelume-pack=user
  wait_requests 2
  check "SessionEnd prunes week-old stop markers, keeps recent ones" \
    sh -c 'test ! -e "$1/stop/old" && test -e "$1/stop/new"' _ "$TORRELUME_STATE_DIR"
fi

# --------------------------------------------------------------------------------------------------
statusline_input() {
  jq -nc --arg sid "$SESSION" '{
    session_id: $sid, model: { id: "claude-opus-5-5", display_name: "Opus ✦" },
    workspace: { current_dir: "/home/me/x" },
    rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1800003600 },
                   seven_day: { used_percentage: 41.2, resets_at: 1800200000 } } }'
}
make_inner() {
  cat >"$T/inner.sh" <<EOF
cat >"$T/inner-stdin"
printf '\033[32m%s\033[0m ✓ ctx 42%%\n\n  line3 no newline' "\${TORRELUME_TEST_TAG:-green}"
exit 3
EOF
  printf '\033[32m%s\033[0m ✓ ctx 42%%\n\n  line3 no newline' green >"$T/inner-expected"
}

if section "statusline"; then
  fresh sl
  make_inner
  { statusline_input; printf '\n'; } >"$T/sl-in"
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" --torrelume-pack=user <"$T/sl-in" >"$T/sl-out"; rc=$?
  check "prints the inner status line's output byte for byte (colours, unicode, blank line, no final newline)" cmp -s "$T/sl-out" "$T/inner-expected"
  check "the inner one got exactly the same stdin" cmp -s "$T/sl-in" "$T/inner-stdin"
  check "and its exit status is the wrapper's" test "$rc" -eq 3
  check "one sample is forwarded" wait_requests 1
  body=$(last_body)
  check "… with the two windows, their resets and observed_at, nothing else" \
    test "$(printf '%s' "$body" | jq -c '.data | del(.observed_at)')" = '{"five_hour_pct":23.5,"seven_day_pct":41.2,"five_hour_resets_at":1800003600,"seven_day_resets_at":1800200000}'
  check "… event subscription_sample, the session id" test "$(printf '%s' "$body" | jq -r '.event + " " + .session_id')" = "subscription_sample $SESSION"
  check "… and no model name, no directory" sh -c '! printf "%s" "$1" | grep -Eq "Opus|/home"' _ "$body"

  for _ in 1 2 3; do TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >/dev/null; done
  check "within the minute: no second sample (1 per minute per machine)" no_more_requests 0.6 1
  printf '%s\n' $(( $(date +%s) - 61 )) >"$TORRELUME_STATE_DIR/statusline.last"
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >/dev/null
  check "a minute later: the next sample" wait_requests 2
  # Six at once, five rounds: exactly one sample each time (the lock is an O_EXCL open, see lib.sh).
  races=0
  for round in 1 2 3 4 5; do
    : >"$SRV/requests.jsonl"
    printf '%s\n' $(( $(date +%s) - 61 )) >"$TORRELUME_STATE_DIR/statusline.last"
    pids=
    for _ in 1 2 3 4 5 6; do
      TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >/dev/null &
      pids="$pids $!"
    done
    for p in $pids; do wait "$p"; done
    no_more_requests 0.8 1 || races=$((races + 1))
  done
  check "six status lines at once after the minute: one sample, five rounds out of five" test "$races" -eq 0

  fresh sl2
  make_inner
  statusline_input >"$T/sl-in"
  echo hang >"$SRV/mode"
  t0=$(now_ms)
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >"$T/sl-out"
  t1=$(now_ms)
  check "torrelume hanging: the status line is not slowed down" test $((t1 - t0)) -lt 1000
  check "… and still prints the inner output unchanged" cmp -s "$T/sl-out" "$T/inner-expected"

  fresh sl3
  make_inner
  jq -nc --arg sid "$SESSION" '{session_id: $sid, model: {id: "x"}}' >"$T/sl-in"
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >/dev/null
  check "no rate_limits (API key, or before the first response): nothing sent" no_more_requests 0.6 0
  jq -nc --arg sid "$SESSION" '{session_id: $sid, rate_limits: {five_hour: {used_percentage: "50; rm -rf /", resets_at: "soon"}}}' >"$T/sl-in"
  printf '0\n' >"$TORRELUME_STATE_DIR/statusline.last"
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >/dev/null
  check "windows that are not numbers: nothing sent" no_more_requests 0.6 0

  fresh sl4
  make_inner
  statusline_input >"$T/sl-in"
  rm -f "$HOME/.config/torrelume/key"
  TORRELUME_STATUSLINE_INNER="sh '$T/inner.sh'" sh "$PACK/statusline.sh" <"$T/sl-in" >"$T/sl-out"
  check "no key: the inner status line still prints, nothing is sent" sh -c 'cmp -s "$1" "$2"' _ "$T/sl-out" "$T/inner-expected"
  check "… no request" no_more_requests 0.5 0

  fresh sl5
  make_inner
  statusline_input >"$T/sl-in"
  out=$(sh "$PACK/statusline.sh" --torrelume-pack=user <"$T/sl-in"); rc=$?
  check "no inner status line: prints nothing, exits 0, still forwards" sh -c 'test "$1" = "0:"' _ "$rc:$out"
  check "… one sample" wait_requests 1

  # A repo wrapper (no inner of its own) runs your user-level status line, which is itself the
  # user wrapper: the output appears once and the sample is sent once.
  fresh sl6
  make_inner
  statusline_input >"$T/sl-in"
  mkdir -p "$HOME/.claude"
  inner_q=$(printf '%s' "sh '$T/inner.sh'" | jq -Rr @sh)
  jq -n --arg c "export TORRELUME_STATUSLINE_INNER=$inner_q; exec sh '$PACK/statusline.sh' --torrelume-pack=user" \
    '{statusLine: {type: "command", command: $c}}' >"$HOME/.claude/settings.json"
  sh "$PACK/statusline.sh" --torrelume-pack=repo <"$T/sl-in" >"$T/sl-out"
  check "repo wrapper → your user-level wrapper → inner: output once, unchanged" cmp -s "$T/sl-out" "$T/inner-expected"
  check "… one sample, not two" no_more_requests 1 1
fi

# --------------------------------------------------------------------------------------------------
gate() { # mode → prints "run=<x>" lines from GITHUB_OUTPUT, the log on stdout
  echo "$1" >"$SRV/mode"
  : >"$T/gh-out"
  GITHUB_OUTPUT=$T/gh-out GITHUB_STEP_SUMMARY=$T/gh-summary sh "$PACK/ci-gate.sh" >"$T/gate-log" 2>&1
}
if section "ci-gate"; then
  fresh gate
  export TORRELUME_CI_KEY=$KEY
  gate ok; rc=$?
  check "active mandate: run=true, exit 0" test "$rc:$(cat "$T/gh-out")" = "0:run=true"
  check "… asked /api/mcp with ping, the key in the header only" \
    sh -c 'test "$(tail -n 1 "$1" | jq -r ".url + \" \" + (.body | fromjson | .method)")" = "/api/mcp ping"' _ "$SRV/requests.jsonl"
  check "… MCP-Protocol-Version sent" test "$(tail -n 1 "$SRV/requests.jsonl" | jq -r '.headers["mcp-protocol-version"]')" = 2025-11-25
  gate paused; rc=$?
  check "paused mandate: run=false (skip), exit 0" test "$rc:$(cat "$T/gh-out")" = "0:run=false"
  check "… with a notice saying why" grep -q "mandate_paused" "$T/gate-log"
  gate unknown
  check "unknown key: fails open (run=true) with a warning" sh -c 'test "$(cat "$1")" = run=true && grep -q "::warning::" "$2"' _ "$T/gh-out" "$T/gate-log"
  gate 500
  check "torrelume 500: fails open" test "$(cat "$T/gh-out")" = run=true
  t0=$(now_ms); gate hang; t1=$(now_ms)
  check "torrelume hanging: fails open within ~5 s" sh -c 'test "$(cat "$1")" = run=true && test "$2" -lt 7000' _ "$T/gh-out" $((t1 - t0))
  TORRELUME_URL=http://127.0.0.1:$DEAD_PORT gate ok
  check "torrelume unreachable: fails open" test "$(cat "$T/gh-out")" = run=true
  : >"$SRV/requests.jsonl"
  TORRELUME_URL=http://evil.example.com gate ok
  check "plain http off loopback: the key is not sent, fails open" \
    sh -c 'test "$(cat "$1")" = run=true && grep -q "must be https" "$2"' _ "$T/gh-out" "$T/gate-log"
  TORRELUME_URL= gate ok
  check "no TORRELUME_URL: no default host, nothing sent, fails open" \
    sh -c 'test "$(cat "$1")" = run=true && test ! -s "$2"' _ "$T/gh-out" "$SRV/requests.jsonl"
  unset TORRELUME_CI_KEY
  : >"$SRV/requests.jsonl"
  gate paused
  check "no secret: fails open, nothing sent" sh -c 'test "$(cat "$1")" = run=true && test ! -s "$2"' _ "$T/gh-out" "$SRV/requests.jsonl"
  export TORRELUME_CI_KEY=$KEY
  gate ok
  check "the key never appears in the gate's log or summary" sh -c '! grep -qF "$1" "$2" "$3"' _ "$KEY" "$T/gate-log" "$T/gh-summary"
  unset TORRELUME_CI_KEY
fi

# --------------------------------------------------------------------------------------------------
tree_sum() { # a stable listing of a tree: paths, modes and content hashes
  (cd "$1" && find . -print | LC_ALL=C sort | while IFS= read -r p; do
    if [ -f "$p" ]; then printf '%s %s %s\n' "$p" "$(ls -ld "$p" | cut -c1-10)" "$(cksum <"$p")"
    else printf '%s %s\n' "$p" "$(ls -ld "$p" | cut -c1-10)"; fi
  done)
}
ours_removed() { # settings file → the same file without the pack's entries, keys sorted
  jq -S '
    def is_ours: ((.command // "") + " " + ((.args // []) | join(" "))) | test("--torrelume-pack=");
    .hooks |= (with_entries(.value |= map(.hooks |= map(select(is_ours | not)) | select((.hooks | length) > 0)))
               | with_entries(select((.value | length) > 0)))
    | del(.statusLine)' "$1"
}

if section "install-user"; then
  fresh iu
  rm -rf "$HOME/.config"   # the user install creates what it needs
  mkdir -p "$HOME/.claude"
  FIX=$T/settings-fixture.json
  if [ -f "${TORRELUME_TEST_SETTINGS-}" ]; then cp "$TORRELUME_TEST_SETTINGS" "$FIX"; else
    jq -n '{permissions: {allow: ["Bash(ls:*)"], defaultMode: "auto"}, model: "opus",
      hooks: {PostToolUse: [{matcher: "Bash|Edit", hooks: [{type: "command", command: "node \"/x/monitor.js\"", timeout: 10}]}],
              PreToolUse: [{matcher: "Write|Edit", hooks: [{type: "command", command: "node \"/x/guard.js\"", timeout: 5}]}],
              SessionStart: [{hooks: [{type: "command", command: "node \"/x/update.js\""}]}]},
      statusLine: {type: "command", command: "node \"/x/statusline.js\""}}' >"$FIX"
  fi
  cp "$FIX" "$HOME/.claude/settings.json"
  before=$(tree_sum "$HOME")
  out=$(sh "$PACK/install.sh" --user --dry-run)
  check "--dry-run prints a diff" sh -c 'printf "%s" "$1" | grep -q "^+.*--torrelume-pack=user"' _ "$out"
  check "… and writes nothing" test "$(tree_sum "$HOME")" = "$before"
  sh "$PACK/install.sh" --user >/dev/null
  S=$HOME/.claude/settings.json
  check "every one of your hooks is still there, untouched" test "$(ours_removed "$S")" = "$(jq -S 'del(.statusLine)' "$FIX")"
  check "… and every other setting too" test "$(jq -S 'del(.hooks, .statusLine)' "$S")" = "$(jq -S 'del(.hooks, .statusLine)' "$FIX")"
  check "the pack's hooks are added: SessionStart, Stop, SessionEnd, TaskCreated, TaskCompleted" \
    test "$(jq -c '[.hooks | to_entries[] | select(any(.value[].hooks[]; .command | test("--torrelume-pack=user"))) | .key] | sort' "$S")" = '["SessionEnd","SessionStart","Stop","TaskCompleted","TaskCreated"]'
  check "your SessionStart hook still runs first" \
    test "$(jq -r '.hooks.SessionStart[0].hooks[0].command' "$S")" = "$(jq -r '.hooks.SessionStart[0].hooks[0].command' "$FIX")"
  orig_cmd=$(jq -r '.statusLine.command' "$FIX")
  check "the status line wraps yours (your command is inside it)" \
    sh -c 'jq -r .statusLine.command "$1" | grep -qF "$(printf "%s" "$2" | jq -Rr @sh)"' _ "$S" "$orig_cmd"
  check "the scripts are in ~/.config/torrelume/claude-pack (700)" \
    sh -c 'test -f "$1/hooks/stop.sh" && test "$(ls -ld "$1" | cut -c1-10)" = drwx------' _ "$HOME/.config/torrelume/claude-pack"
  cp "$S" "$T/after1"
  before2=$(tree_sum "$HOME")
  out=$(sh "$PACK/install.sh" --user)
  check "a second run changes nothing" sh -c 'printf "%s" "$1" | grep -q "nothing to change"' _ "$out"
  check "… byte for byte" sh -c 'cmp -s "$1" "$2" && test "$3" = "$4"' _ "$S" "$T/after1" "$(tree_sum "$HOME")" "$before2"

  # The installed status line, run the way Claude Code runs it.
  make_inner
  statusline_input >"$T/sl-in"
  jq --arg c "sh '$T/inner.sh'" '.statusLine.command = $c' "$FIX" >"$T/fix-inner"
  cp "$T/fix-inner" "$HOME/.claude/settings.json"
  sh "$PACK/install.sh" --user >/dev/null
  printf '%s\n' "$KEY" >"$HOME/.config/torrelume/key"; chmod 600 "$HOME/.config/torrelume/key"
  : >"$SRV/requests.jsonl"
  sh -c "$(jq -r .statusLine.command "$HOME/.claude/settings.json")" <"$T/sl-in" >"$T/sl-out"
  check "the installed statusLine command prints your status line unchanged" cmp -s "$T/sl-out" "$T/inner-expected"
  check "… and forwards the sample" wait_requests 1
  mv "$HOME/.config/torrelume/claude-pack" "$T/pack-away"
  sh -c "$(jq -r .statusLine.command "$HOME/.claude/settings.json")" <"$T/sl-in" >"$T/sl-out"
  check "with the pack's files gone, your status line still runs (never left blank)" cmp -s "$T/sl-out" "$T/inner-expected"
  mv "$T/pack-away" "$HOME/.config/torrelume/claude-pack"
  rm -f "$HOME/.config/torrelume/key"
  sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "uninstall after a reinstall: your settings come back byte for byte" cmp -s "$HOME/.claude/settings.json" "$T/fix-inner"

  cp "$FIX" "$HOME/.claude/settings.json"
  rm -rf "$HOME/.config"
  sh "$PACK/install.sh" --user >/dev/null
  out=$(sh "$PACK/install.sh" --user --uninstall --dry-run)
  check "--uninstall --dry-run shows what would go and writes nothing" \
    sh -c 'printf "%s" "$1" | grep -q "^-.*--torrelume-pack=user" && grep -q -- "--torrelume-pack=user" "$2"' _ "$out" "$S"
  sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "--uninstall restores settings.json byte for byte" cmp -s "$S" "$FIX"
  check "… and the home directory is exactly as before (no leftover dirs)" test "$(tree_sum "$HOME")" = "$before"

  # Changed since the install: only the pack's part goes.
  sh "$PACK/install.sh" --user >/dev/null
  jq '.model = "opus"' "$S" >"$T/edited" && cp "$T/edited" "$S"
  sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "edited since the install: uninstall removes only the pack's part, keeps your edit" \
    test "$(jq -S . "$S")" = "$(jq -S '.model = "opus"' "$FIX")"

  # A settings.json that is a symlink (a dotfiles checkout) stays a symlink.
  fresh iu3
  rm -rf "$HOME/.config"; mkdir -p "$HOME/.claude" "$HOME/dotfiles"
  cp "$FIX" "$HOME/dotfiles/settings.json"
  ln -s "$HOME/dotfiles/settings.json" "$HOME/.claude/settings.json"
  sh "$PACK/install.sh" --user >/dev/null
  check "a symlinked settings.json stays a symlink, and its target gets the hooks" \
    sh -c 'test -L "$1" && grep -q -- "--torrelume-pack=user" "$2"' _ "$HOME/.claude/settings.json" "$HOME/dotfiles/settings.json"
  sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "… and uninstall restores the target byte for byte, link intact" \
    sh -c 'test -L "$1" && cmp -s "$2" "$3"' _ "$HOME/.claude/settings.json" "$HOME/dotfiles/settings.json" "$FIX"

  # A pack home with a space and an apostrophe: the installed commands still quote it right.
  fresh iu4
  mkdir -p "$HOME/.claude"; echo '{}' >"$HOME/.claude/settings.json"
  TORRELUME_PACK_HOME="$HOME/pack dir/it's" sh "$PACK/install.sh" --user >/dev/null
  export TORRELUME_TASK_ID=$TASK
  echo remind >"$SRV/mode"
  out=$(stop_input | sh -c "$(jq -r '.hooks.Stop[0].hooks[0].command' "$HOME/.claude/settings.json")")
  check "a pack path with a space and an apostrophe: the installed Stop command runs and reminds" \
    test "$(printf '%s' "$out" | jq -r .decision)" = block
  unset TORRELUME_TASK_ID
  echo ok >"$SRV/mode"
  TORRELUME_PACK_HOME="$HOME/pack dir/it's" sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "… and uninstalls cleanly" sh -c 'test "$(cat "$1")" = "{}" && test ! -e "$2"' _ "$HOME/.claude/settings.json" "$HOME/pack dir"

  # No settings.json at all.
  fresh iu2
  rm -rf "$HOME/.config" "$HOME/.claude"
  before=$(tree_sum "$HOME")
  sh "$PACK/install.sh" --user >/dev/null
  check "no settings.json before: one is created with the hooks and a wrapper (no inner)" \
    test "$(jq -r '.statusLine.command | startswith("export TORRELUME_STATUSLINE_INNER='"''"';")' "$HOME/.claude/settings.json")" = true
  sh "$PACK/install.sh" --user --uninstall >/dev/null
  check "… and uninstall leaves the home exactly as it was" test "$(tree_sum "$HOME")" = "$before"
fi

if section "install-repo"; then
  fresh ir
  R=$T/repo
  rm -rf "$R"; mkdir -p "$R/.claude"
  printf '# Project rules\n\nBe kind.' >"$R/CLAUDE.md"    # no final newline on purpose
  jq -n '{hooks: {PreToolUse: [{matcher: "Bash", hooks: [{type: "command", command: "node .claude/guard.js"}]}]},
          permissions: {allow: ["Bash(npm test)"]}}' >"$R/.claude/settings.json"
  jq -n '{mcpServers: {n8n: {type: "http", url: "https://n8n.example/mcp"}}}' >"$R/.mcp.json"
  cp -R "$R" "$T/repo-orig"
  before=$(tree_sum "$R")
  out=$(sh "$PACK/install.sh" --repo "$R" --dry-run)
  check "--repo --dry-run: diff for settings, .mcp.json, CLAUDE.md; nothing written" \
    sh -c 'printf "%s" "$1" | grep -q "@CLAUDE.torrelume.md" && printf "%s" "$1" | grep -q "\"torrelume\"" && test "$2" = "$3"' _ "$out" "$before" "$(tree_sum "$R")"
  sh "$PACK/install.sh" --repo "$R" >/dev/null
  check "settings: your PreToolUse hook and permissions stay; the pack's hooks (repo scope) are added" \
    test "$(jq -c '[.hooks.PreToolUse[0].hooks[0].command, .permissions.allow[0], .hooks.Stop[0].hooks[0].command]' "$R/.claude/settings.json")" = '["node .claude/guard.js","Bash(npm test)","sh \"${CLAUDE_PROJECT_DIR}/.claude/torrelume/hooks/stop.sh\" --torrelume-pack=repo"]'
  check "no project status line is added (yours from ~/.claude keeps showing)" \
    test "$(jq 'has("statusLine")' "$R/.claude/settings.json")" = false
  check ".mcp.json: n8n stays, Torrelume added from the template (key from \${TORRELUME_KEY})" \
    test "$(jq -c '[.mcpServers | keys[], .torrelume.headers.Authorization]' "$R/.mcp.json")" = '["n8n","torrelume","Bearer ${TORRELUME_KEY}"]'
  check "CLAUDE.torrelume.md written, CLAUDE.md imports it" \
    sh -c 'cmp -s "$1/CLAUDE.torrelume.md" "$2/templates/CLAUDE.torrelume.md" && grep -qx "@CLAUDE.torrelume.md" "$1/CLAUDE.md"' _ "$R" "$PACK"
  check "… and CLAUDE.md is otherwise unchanged" test "$(head -n 3 "$R/CLAUDE.md")" = "$(printf '# Project rules\n\nBe kind.')"
  check "the scripts are in .claude/torrelume/, with VERSION" sh -c 'test -f "$1/.claude/torrelume/hooks/stop.sh" && test -f "$1/.claude/torrelume/VERSION"' _ "$R"
  check "the rule is at most 20 lines" test "$(wc -l <"$R/CLAUDE.torrelume.md")" -le 20
  # The installed hook commands, run the way Claude Code runs a shell-form command.
  printf '%s\n' "$KEY" >"$HOME/.config/torrelume/key"; chmod 600 "$HOME/.config/torrelume/key"
  : >"$SRV/requests.jsonl"
  start_input | (cd "$R" && CLAUDE_PROJECT_DIR=$R sh -c "$(jq -r '.hooks.SessionStart[-1].hooks[0].command' "$R/.claude/settings.json")")
  check "the installed SessionStart command runs the repo's copy and reports" wait_requests 1
  echo remind >"$SRV/mode"
  out=$(stop_input | (cd "$R" && CLAUDE_PROJECT_DIR=$R TORRELUME_TASK_ID=$TASK sh -c "$(jq -r '.hooks.Stop[-1].hooks[0].command' "$R/.claude/settings.json")"))
  check "the installed Stop command reminds once" test "$(printf '%s' "$out" | jq -r .decision)" = block
  echo ok >"$SRV/mode"
  rm -f "$HOME/.config/torrelume/key"
  b2=$(tree_sum "$R")
  out=$(sh "$PACK/install.sh" --repo "$R")
  check "a second run changes nothing" sh -c 'printf "%s" "$1" | grep -q "nothing to change" && test "$2" = "$3"' _ "$out" "$b2" "$(tree_sum "$R")"
  sh "$PACK/install.sh" --repo "$R" --uninstall >/dev/null
  check "--uninstall: the repo is exactly as before, byte for byte" test "$(tree_sum "$R")" = "$before"
  check "… (diff -r agrees)" diff -r "$R" "$T/repo-orig"

  # An empty directory: everything is created, then everything goes.
  fresh ir2
  E=$T/empty-repo; rm -rf "$E"; mkdir -p "$E"
  before=$(tree_sum "$E")
  sh "$PACK/install.sh" --repo "$E" >/dev/null
  check "empty repo: settings, .mcp.json, CLAUDE.md, CLAUDE.torrelume.md, .claude/torrelume created" \
    sh -c 'for f in .claude/settings.json .mcp.json CLAUDE.md CLAUDE.torrelume.md .claude/torrelume/lib.sh; do test -f "$1/$f" || exit 1; done' _ "$E"
  check "… CLAUDE.md holds just the import" test "$(cat "$E/CLAUDE.md")" = "@CLAUDE.torrelume.md"
  sh "$PACK/install.sh" --repo "$E" --uninstall >/dev/null
  check "… and uninstall leaves it empty again" test "$(tree_sum "$E")" = "$before"

  # A project with its own status line: it is wrapped, and restored on uninstall.
  fresh ir3
  P=$T/sl-repo; rm -rf "$P"; mkdir -p "$P/.claude"
  jq -n '{statusLine: {type: "command", command: "echo project-line", padding: 1}}' >"$P/.claude/settings.json"
  cp "$P/.claude/settings.json" "$T/sl-repo-orig.json"
  sh "$PACK/install.sh" --repo "$P" >/dev/null
  check "a project status line is wrapped (padding kept)" \
    test "$(jq -c '[.statusLine.padding, (.statusLine.command | test("--torrelume-pack=repo")), (.statusLine.command | test("echo project-line"))]' "$P/.claude/settings.json")" = '[1,true,true]'
  out=$(cd "$P" && CLAUDE_PROJECT_DIR=$P sh -c "$(jq -r .statusLine.command "$P/.claude/settings.json")" </dev/null)
  check "… and still prints the project's line" test "$out" = project-line
  sh "$PACK/install.sh" --repo "$P" --uninstall >/dev/null
  check "… restored byte for byte on uninstall" cmp -s "$P/.claude/settings.json" "$T/sl-repo-orig.json"

  # A different "torrelume" server already in .mcp.json is left alone.
  fresh ir4
  G=$T/g-repo; rm -rf "$G"; mkdir -p "$G"
  jq -n '{mcpServers: {torrelume: {type: "http", url: "https://other.example.com/api/mcp"}}}' >"$G/.mcp.json"
  cp "$G/.mcp.json" "$T/g-mcp-orig"
  out=$(sh "$PACK/install.sh" --repo "$G")
  check "a different Torrelume MCP server is never clobbered" sh -c 'cmp -s "$1" "$2" && printf "%s" "$3" | grep -q "left as it is"' _ "$G/.mcp.json" "$T/g-mcp-orig" "$out"
  sh "$PACK/install.sh" --repo "$G" --uninstall >/dev/null
  check "… and survives the uninstall" cmp -s "$G/.mcp.json" "$T/g-mcp-orig"

  # Template and installer agree on the repo-scope status-line form.
  check "templates/settings.torrelume.json's statusLine is the installer's repo wrapper with no inner" \
    sh -c 'printf "%s" "$(jq -r .statusLine.command "$1")" | grep -q "^export TORRELUME_STATUSLINE_INNER='"''"'; torrelume_sl=" ' _ "$PACK/templates/settings.torrelume.json"
  check "templates/mcp.json: http transport, URL and key from the environment" \
    test "$(jq -c '.mcpServers.torrelume | [.type, .url, .headers.Authorization]' "$PACK/templates/mcp.json")" = '["http","${TORRELUME_URL}/api/mcp","Bearer ${TORRELUME_KEY}"]'
fi

# --------------------------------------------------------------------------------------------------
echo
echo "claude-pack shell tests: $PASS passed, $FAIL failed"
if [ "$FAIL" -gt 0 ]; then
  printf '  - %s\n' "${FAILED[@]}"
  exit 1
fi
exit 0
