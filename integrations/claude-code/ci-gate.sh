#!/bin/sh
#
# Gate for a CI job that runs Claude on your subscription: automation yields to you. It asks
# Torrelume whether the job's mandate (template `ci_claude`) is active, through the MCP server's
# `ping`, and writes `run=true|false` to $GITHUB_OUTPUT. Always exits 0.
#
#   run=false  only when the answer clearly says the mandate is not active: mandate_paused,
#              mandate_expired, mandate_revoked, key_revoked, key_suspended, agent_inactive. The
#              sentinel pauses `ci_claude` when your plan's 5-hour window passes 70 % or the 7-day
#              one 80 %; key_suspended is a key that "Stop everything" stopped.
#   run=true   otherwise, including no key, no address, an unreachable server, a timeout, a 5xx or
#              an unexpected answer: the gate fails open, with a ::warning:: in the log and the summary.
#
# Env: TORRELUME_CI_KEY (a secret: a key minted from the ci_claude mandate) and TORRELUME_URL (your
# install; https, or http on loopback for tests; there is no default). Needs curl, nothing else. The
# key goes to curl on stdin (`--config -`), never in an argument or a log line.
#
# Run it from your default branch, never from a pull request's checkout: a pull request could change it.
set +x
umask 077

out() {
  if [ -n "${GITHUB_OUTPUT-}" ]; then printf '%s\n' "$1" >>"$GITHUB_OUTPUT"; fi
}
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY-}" ]; then printf '%s\n' "$1" >>"$GITHUB_STEP_SUMMARY"; fi
}
go() {
  out "run=true"
  if [ -n "${2-}" ]; then printf '::warning::Torrelume CI gate: %s; the job runs (fails open)\n' "$1"; fi
  printf 'Torrelume CI gate: %s -> the job runs\n' "$1"
  summary "Torrelume CI gate: $1 — the job runs."
  exit 0
}
skip() {
  out "run=false"
  printf '::%s::Torrelume CI gate: %s -> the job is skipped\n' "${2:-notice}" "$1"
  summary "Torrelume CI gate: $1 — the job is skipped (resume the ci_claude mandate in Torrelume, then re-run)."
  exit 0
}

key=${TORRELUME_CI_KEY-}
[ -n "$key" ] || go "no TORRELUME_CI_KEY secret" warn
case $key in gsk_*) ;; *) go "TORRELUME_CI_KEY is not a Torrelume key" warn ;; esac
rest=${key#gsk_}
[ "${#rest}" -eq 32 ] || go "TORRELUME_CI_KEY is not a Torrelume key" warn
case $rest in *[!A-Za-z0-9_-]*) go "TORRELUME_CI_KEY is not a Torrelume key" warn ;; esac

# https on any host name, or http on loopback (the tests' mock server); host and port only.
url=${TORRELUME_URL-}
[ -n "$url" ] || go "no TORRELUME_URL" warn
url=${url%/}
case $url in
  https://*) hostport=${url#https://} ;;
  http://*) hostport=${url#http://} ;;
  *) hostport= ;;
esac
host=${hostport%%:*}
if [ "$host" = "$hostport" ]; then port=; else port=${hostport#*:}; fi
case $hostport in '' | *[!A-Za-z0-9.:-]*) go "TORRELUME_URL is not https://<host>" warn ;; esac
case $port in *[!0-9]*) go "TORRELUME_URL has a bad port" warn ;; esac
case $url in
  https://*) case $host in '' | .* | -* | *..*) go "TORRELUME_URL is not https://<host>" warn ;; esac ;;
  *) case $host in 127.0.0.1 | localhost) [ -n "$port" ] || go "TORRELUME_URL needs a port" warn ;;
       *) go "TORRELUME_URL must be https" warn ;; esac ;;
esac
command -v curl >/dev/null 2>&1 || go "curl not found" warn

resp=$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/torrelume-gate.XXXXXX") || go "no temp file" warn
trap 'rm -f "$resp"' EXIT

code=$(printf 'header = "Authorization: Bearer %s"\n' "$key" |
  curl -q --config - -sS --max-time 5 --connect-timeout 5 --noproxy '*' --proto '=https,http' \
    --max-filesize 65536 \
    -H 'Content-Type: application/json' -H 'Accept: application/json' \
    -H 'MCP-Protocol-Version: 2025-11-25' \
    -o "$resp" -w '%{http_code}' \
    --data-binary '{"jsonrpc":"2.0","id":1,"method":"ping"}' \
    "$url/api/mcp" 2>/dev/null)
rc=$?
key=
rest=

case "$rc:$code" in
  0:200) go "the ci_claude mandate is active" ;;
  0:401 | 0:403)
    reason=$(sed -n 's/.*"reason"[[:space:]]*:[[:space:]]*"\([a-z_]*\)".*/\1/p' "$resp" 2>/dev/null | head -n 1)
    case $reason in
      mandate_paused | mandate_expired | mandate_revoked | key_suspended)
        skip "Torrelume says $reason"
        ;;
      # A revoked mandate's keys are revoked with it, so key_revoked is how a revocation shows; it is
      # also what a rotated key left in the secret looks like, hence a warning, not a notice.
      key_revoked | agent_inactive)
        skip "Torrelume says $reason (revoked mandate, or TORRELUME_CI_KEY needs replacing)" warning
        ;;
      *) go "Torrelume refused the key (${reason:-no reason})" warn ;;
    esac
    ;;
  0:*) go "Torrelume answered HTTP $code" warn ;;
  *) go "Torrelume unreachable (curl $rc)" warn ;;
esac
