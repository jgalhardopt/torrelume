# shellcheck shell=sh
#
# Shared by the Claude Code pack's hooks and status line (integrations/claude-code/). POSIX sh;
# needs curl and jq, and fails open without them.
#
# Rules every script here keeps:
#   - Fail open. Torrelume unreachable, slow (2 s cap), erroring or refusing: the script exits 0 and
#     prints nothing; the reason goes to the local log. The only thing that ever changes Claude
#     Code's behaviour is the deliberate Stop reminder (hooks/stop.sh).
#   - The key never leaves the shell: read from $TORRELUME_KEY or ~/.config/torrelume/key (a regular file,
#     mode 600, owned by this user; anything looser is refused), checked for the gsk_ shape, and
#     handed to curl on stdin as a config line (`--config -`), so it is never in a process argument,
#     a URL, an environment variable we export, a log line or a trace (`set +x`, curl `-q` so no
#     ~/.curlrc can turn on --verbose or --trace).
#   - Input from Claude Code (hook stdin) is read only with jq, never evaluated; only the session
#     id, the start source, the model id, the cwd *basename* and the end reason are ever sent.
#   - Nothing is written outside the state directory ($TORRELUME_STATE_DIR, else
#     $XDG_STATE_HOME/torrelume, else ~/.local/state/torrelume; mode 700).
set +x
umask 077
LC_ALL=C
export LC_ALL

TORRELUME_PACK_VERSION=1
# Seconds; the cap for every call from a hook or the status line.
TORRELUME_HTTP_TIMEOUT=2

torrelume_state_dir() {
  if [ -n "${TORRELUME_STATE_DIR-}" ]; then
    _gs_d=$TORRELUME_STATE_DIR
  elif [ -n "${XDG_STATE_HOME-}" ]; then
    _gs_d=$XDG_STATE_HOME/torrelume
  elif [ -n "${HOME-}" ]; then
    _gs_d=$HOME/.local/state/torrelume
  else
    return 1
  fi
  [ -d "$_gs_d" ] || mkdir -p "$_gs_d" 2>/dev/null || return 1
  printf '%s' "$_gs_d"
}

# One line per failure: when, which part, why. Never a key, a body or a response.
torrelume_log() {
  _gl_d=$(torrelume_state_dir) || return 0
  _gl_f=$_gl_d/claude-pack.log
  if [ -f "$_gl_f" ] && [ "$(wc -c <"$_gl_f" 2>/dev/null || echo 0)" -gt 262144 ]; then
    mv -f "$_gl_f" "$_gl_f.1" 2>/dev/null
  fi
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >>"$_gl_f" 2>/dev/null
  return 0
}

torrelume_config_file() { # $1 name: key or url
  if [ -n "${XDG_CONFIG_HOME-}" ]; then
    printf '%s' "$XDG_CONFIG_HOME/torrelume/$1"
  elif [ -n "${HOME-}" ]; then
    printf '%s' "$HOME/.config/torrelume/$1"
  else
    return 1
  fi
}
torrelume_key_file() { torrelume_config_file key; }

# `gsk_` + 32 base64url characters. Pure shell: no subprocess sees it.
torrelume_key_valid() {
  case $1 in gsk_*) ;; *) return 1 ;; esac
  _kv_rest=${1#gsk_}
  [ "${#_kv_rest}" -eq 32 ] || return 1
  case $_kv_rest in *[!A-Za-z0-9_-]*) return 1 ;; esac
  return 0
}

# Cheap presence check (no read, no log): is there any key to try?
torrelume_have_key() {
  [ -n "${TORRELUME_KEY-}" ] && return 0
  _hk_f=$(torrelume_key_file) || return 1
  [ -e "$_hk_f" ]
}

# Prints the key on stdout (for `$(…)` only). Refuses a key file anyone else could read or swap.
torrelume_read_key() {
  if [ -n "${TORRELUME_KEY-}" ]; then
    if torrelume_key_valid "$TORRELUME_KEY"; then
      printf '%s' "$TORRELUME_KEY"
      return 0
    fi
    torrelume_log key "TORRELUME_KEY is not a Torrelume key (gsk_ + 32 characters); not sending"
    return 1
  fi
  _rk_f=$(torrelume_key_file) || return 1
  [ -e "$_rk_f" ] || return 1
  if [ -L "$_rk_f" ] || [ ! -f "$_rk_f" ]; then
    torrelume_log key "$_rk_f is not a regular file; not sending"
    return 1
  fi
  # ls -ln: mode, links, uid. `set -f` so nothing in the line is globbed.
  _rk_line=$(ls -ln "$_rk_f" 2>/dev/null) || return 1
  set -f
  # shellcheck disable=SC2086
  set -- $_rk_line
  set +f
  _rk_mode=$1
  _rk_uid=$3
  case $_rk_mode in
    -rw------- | -r-------- | -rw-------@ | -r--------@ | -rw-------. | -r--------.) ;;
    *)
      torrelume_log key "$_rk_f has mode $_rk_mode (needs 600 or 400, no ACL); not sending"
      return 1
      ;;
  esac
  if [ "$_rk_uid" != "$(id -u)" ]; then
    torrelume_log key "$_rk_f is not owned by uid $(id -u); not sending"
    return 1
  fi
  _rk_key=
  IFS= read -r _rk_key <"$_rk_f" || :
  _rk_key=$(printf '%s' "$_rk_key" | tr -d ' \t\r')
  if ! torrelume_key_valid "$_rk_key"; then
    torrelume_log key "$_rk_f does not hold a Torrelume key (gsk_ + 32 characters); not sending"
    _rk_key=
    return 1
  fi
  printf '%s' "$_rk_key"
  _rk_key=
}

# Is $1 a base URL the key may be sent to? https on any host name, or http on loopback (local
# development, tests). Host and port only: no path, query or user info.
torrelume_url_valid() {
  case $1 in
    https://*) _uv_hp=${1#https://} ;;
    http://*) _uv_hp=${1#http://} ;;
    *) return 1 ;;
  esac
  case $_uv_hp in '' | *[!A-Za-z0-9.:-]*) return 1 ;; esac
  _uv_host=${_uv_hp%%:*}
  if [ "$_uv_host" = "$_uv_hp" ]; then _uv_port=; else _uv_port=${_uv_hp#*:}; fi
  case $_uv_port in *[!0-9]*) return 1 ;; esac
  case $1 in
    https://*) case $_uv_host in '' | .* | -* | *..*) return 1 ;; esac ;;
    http://*)
      case $_uv_host in 127.0.0.1 | localhost) ;; *) return 1 ;; esac
      [ -n "$_uv_port" ] || return 1
      ;;
  esac
  return 0
}

# The address of your install, from ~/.config/torrelume/url (one line) or $TORRELUME_URL. There is no
# default: without one the pack sends nothing. The file wins over the environment, and a
# different $TORRELUME_URL next to it is refused, so a project's own settings cannot point your key at
# another server.
torrelume_base_url() {
  _bu=
  _bu_f=$(torrelume_config_file url) || _bu_f=
  if [ -n "$_bu_f" ] && [ -f "$_bu_f" ]; then IFS= read -r _bu <"$_bu_f" || :; fi
  _bu=$(printf '%s' "$_bu" | tr -d ' \t\r')
  _bu=${_bu%/}
  _bu_env=${TORRELUME_URL-}
  _bu_env=${_bu_env%/}
  if [ -n "$_bu" ] && [ -n "$_bu_env" ] && [ "$_bu" != "$_bu_env" ]; then
    torrelume_log url "TORRELUME_URL differs from $_bu_f; not sending"
    return 1
  fi
  _bu=${_bu:-$_bu_env}
  if [ -z "$_bu" ]; then
    torrelume_log url "no address: set TORRELUME_URL or write it to $_bu_f; not sending"
    return 1
  fi
  if ! torrelume_url_valid "$_bu"; then
    torrelume_log url "TORRELUME_URL must be https://<host>[:port] or http://127.0.0.1:<port>; not sending"
    return 1
  fi
  printf '%s' "$_bu"
}

torrelume_is_uuid() {
  case $1 in ????????-????-????-????-????????????) ;; *) return 1 ;; esac
  case $1 in *[!0-9a-fA-F-]*) return 1 ;; esac
  return 0
}

torrelume_need() {
  for _n in "$@"; do
    if ! command -v "$_n" >/dev/null 2>&1; then
      torrelume_log setup "$_n not found; the Torrelume pack does nothing without it"
      return 1
    fi
  done
  return 0
}

# POSTs the file $1 to /api/hooks/claude-code, the answer into $2. Prints the HTTP status; returns
# curl's exit status (3 when there is no usable key or URL, in which case nothing was sent).
torrelume_post() {
  _gp_url=$(torrelume_base_url) || return 3
  _gp_key=$(torrelume_read_key) || return 3
  printf 'header = "Authorization: Bearer %s"\n' "$_gp_key" |
    curl -q --config - -sS \
      --max-time "$TORRELUME_HTTP_TIMEOUT" --connect-timeout "$TORRELUME_HTTP_TIMEOUT" \
      --noproxy '*' --proto '=https,http' --max-filesize 65536 \
      -H 'Content-Type: application/json' -H 'Accept: application/json' \
      -o "$2" -w '%{http_code}' --data-binary @"$1" \
      "$_gp_url/api/hooks/claude-code" 2>/dev/null
  _gp_rc=$?
  _gp_key=
  return $_gp_rc
}

# Logs what went wrong with a call: $1 part, $2 curl status, $3 HTTP status.
torrelume_log_result() {
  case $2 in
    0) [ "$3" = 200 ] || torrelume_log "$1" "Torrelume answered HTTP $3 (failing open)" ;;
    3) : ;; # no key / URL: already logged where it was decided
    6 | 7) torrelume_log "$1" "Torrelume unreachable (curl $2; failing open)" ;;
    28) torrelume_log "$1" "Torrelume timed out after ${TORRELUME_HTTP_TIMEOUT}s (failing open)" ;;
    *) torrelume_log "$1" "curl failed ($2; failing open)" ;;
  esac
}

# Sends the JSON string $1 in a detached background process and returns at once: the hook or the
# status line never waits for Torrelume. $2 names the part for the log.
torrelume_send_detached() {
  _sd_d=$(torrelume_state_dir) || return 0
  _sd_b=$(mktemp "$_sd_d/body.XXXXXX" 2>/dev/null) || return 0
  printf '%s' "$1" >"$_sd_b" || {
    rm -f "$_sd_b"
    return 0
  }
  (
    trap 'rm -f "$_sd_b" "$_sd_b.resp"' EXIT
    _sd_code=$(torrelume_post "$_sd_b" "$_sd_b.resp")
    torrelume_log_result "$2" "$?" "$_sd_code"
  ) </dev/null >/dev/null 2>&1 &
  return 0
}

# Parses the `--torrelume-pack=<scope>` argument and steps aside for a repo's own copy: a user-scope
# hook does nothing in a project that carries the pack itself (.claude/torrelume/VERSION), so a session
# is never reported twice.
torrelume_scope_from_args() {
  TORRELUME_SCOPE=user
  for _sa in "$@"; do
    case $_sa in --torrelume-pack=repo) TORRELUME_SCOPE=repo ;; esac
  done
  if [ "$TORRELUME_SCOPE" = user ] && [ -n "${CLAUDE_PROJECT_DIR-}" ] &&
    [ -f "$CLAUDE_PROJECT_DIR/.claude/torrelume/VERSION" ]; then
    return 1
  fi
  return 0
}

# The status line's 1-per-minute-per-machine claim. A timestamp file, updated under a lock file
# created with the shell's own noclobber redirection (an O_EXCL open). Not `mkdir`: the one of
# uutils coreutils lets two concurrent calls both succeed. A lock older
# than a minute is a killed status line's and is taken over. Returns 0 when this process may send.
torrelume_claim_minute() {
  _cm_d=$(torrelume_state_dir) || return 1
  _cm_stamp=$_cm_d/statusline.last
  _cm_now=$(date +%s)
  _cm_last=0
  [ -f "$_cm_stamp" ] && { IFS= read -r _cm_last <"$_cm_stamp" || :; }
  case $_cm_last in '' | *[!0-9]*) _cm_last=0 ;; esac
  # A stamp from the future (clock moved back) does not block for ever.
  [ "$_cm_last" -gt $((_cm_now + 60)) ] && _cm_last=0
  [ $((_cm_now - _cm_last)) -ge 60 ] || return 1
  _cm_lock=$_cm_d/statusline.lock
  if ! (set -C && : >"$_cm_lock") 2>/dev/null; then
    if [ -n "$(find "$_cm_lock" -mmin +1 2>/dev/null)" ]; then
      rm -f "$_cm_lock"
      (set -C && : >"$_cm_lock") 2>/dev/null || return 1
    else
      return 1
    fi
  fi
  _cm_last=0
  [ -f "$_cm_stamp" ] && { IFS= read -r _cm_last <"$_cm_stamp" || :; }
  case $_cm_last in '' | *[!0-9]*) _cm_last=0 ;; esac
  [ "$_cm_last" -gt $((_cm_now + 60)) ] && _cm_last=0
  _cm_ok=1
  if [ $((_cm_now - _cm_last)) -ge 60 ]; then
    printf '%s\n' "$_cm_now" >"$_cm_stamp.$$" && mv -f "$_cm_stamp.$$" "$_cm_stamp" && _cm_ok=0
  fi
  rm -f "$_cm_lock"
  return $_cm_ok
}

# The status line's sample, from the JSON file $1 (what Claude Code gave the status line): the two
# windows' used_percentage and resets_at, nothing else. Sent at most once a minute per machine.
torrelume_statusline_forward() {
  torrelume_have_key || return 0
  torrelume_claim_minute || return 0
  torrelume_need jq curl || return 0
  _sf_body=$(jq -c '
    def pct: if type == "number" and . >= 0 and . <= 100 then . else null end;
    def epoch: if type == "number" and . >= 1000000000 and . <= 9999999999 then floor else null end;
    (.rate_limits // {}) as $r
    | select((.session_id | type) == "string"
             and (.session_id | test("\\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\\z")))
    | { five_hour_pct: ($r.five_hour.used_percentage | pct),
        seven_day_pct: ($r.seven_day.used_percentage | pct),
        five_hour_resets_at: ($r.five_hour.resets_at | epoch),
        seven_day_resets_at: ($r.seven_day.resets_at | epoch) } as $d
    | select($d.five_hour_pct != null or $d.seven_day_pct != null)
    | { event: "subscription_sample", session_id, data: ($d + { observed_at: (now | floor) }) }
  ' "$1" 2>/dev/null) || return 0
  [ -n "$_sf_body" ] || return 0
  torrelume_send_detached "$_sf_body" statusline
}
