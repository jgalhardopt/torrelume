#!/bin/sh
#
# Install (or remove) the Claude Code pack for Torrelume.
#
#   sh integrations/claude-code/install.sh --user        [--dry-run] [--uninstall]
#   sh integrations/claude-code/install.sh --repo <path> [--dry-run] [--uninstall]
#
# --user  copies the scripts to $TORRELUME_PACK_HOME (default ~/.config/torrelume/claude-pack) and adds the
#         hooks and the status-line wrapper to ~/.claude/settings.json ($CLAUDE_CONFIG_DIR): every
#         Claude Code session on this machine reports to Torrelume.
# --repo  copies the scripts into <repo>/.claude/torrelume/ (committed with the repo, so they work on any
#         machine that has a key) and adds the hooks to <repo>/.claude/settings.json, the Torrelume MCP
#         server to <repo>/.mcp.json, and the rule to <repo>/CLAUDE.torrelume.md, imported from
#         CLAUDE.md. A status line is wrapped there only if the project already sets one (otherwise
#         Claude Code shows your user-level one). In a repo with its own copy the user-level hooks
#         step aside, so a session is reported once.
#
# Safe to run again (a second run changes nothing). JSON is merged with jq and nothing of yours is
# replaced: your hooks stay where they are (the pack's are added after them), and your status line
# keeps running inside the wrapper, its output unchanged. --dry-run prints the diff and touches
# nothing. --uninstall removes exactly what the pack added: when nothing else changed since, every
# file is restored byte for byte from the copy taken at the first install
# ($TORRELUME_PACK_HOME/state/); otherwise only the pack's entries are removed.
#
# Needs jq (1.6 or later). Never handles a key or an address: put them in ~/.config/torrelume/key
# (mode 600) and ~/.config/torrelume/url yourself, or in $TORRELUME_KEY and $TORRELUME_URL. The MCP
# entry reads the two variables, because Claude Code expands variables there, not files.
set -u
set +x

PACK_SRC=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
SCRIPTS="lib.sh statusline.sh hooks/session-start.sh hooks/session-end.sh hooks/stop.sh hooks/task-event.sh"
IMPORT_LINE=@CLAUDE.torrelume.md

die() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}
say() { printf '%s\n' "$*"; }

usage() {
  sed -n '3,6p' "$0" | sed 's/^# \{0,1\}//'
}

MODE=
REPO=
TARGET=
DRY=0
UNINSTALL=0
while [ $# -gt 0 ]; do
  case $1 in
    --user) MODE=user; shift ;;
    --repo)
      [ $# -ge 2 ] || die "--repo needs a path"
      MODE=repo; TARGET=$2; shift 2 ;;
    --repo=*) MODE=repo; TARGET=${1#--repo=}; shift ;;
    --dry-run) DRY=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done
[ -n "$MODE" ] || { usage >&2; exit 2; }
command -v jq >/dev/null 2>&1 || die "jq is required"
jq -n '[1] | walk(.)' >/dev/null 2>&1 || die "jq 1.6 or later is required"
[ -n "${HOME-}" ] || die "HOME is not set"

PACK_HOME=${TORRELUME_PACK_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/torrelume/claude-pack}
CLAUDE_DIR=${CLAUDE_CONFIG_DIR:-$HOME/.claude}

hash_path() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$1" | sha256sum | cut -c1-16
  else
    printf '%s' "$1" | shasum -a 256 | cut -c1-16
  fi
}

case $MODE in
  user)
    SETTINGS=$CLAUDE_DIR/settings.json
    SCRIPTS_DIR=$PACK_HOME
    STATE=$PACK_HOME/state/user
    ;;
  repo)
    [ -d "$TARGET" ] || die "no such directory: $TARGET"
    REPO=$(CDPATH='' cd -- "$TARGET" && pwd) || die "cannot open $TARGET"
    SETTINGS=$REPO/.claude/settings.json
    SCRIPTS_DIR=$REPO/.claude/torrelume
    STATE=$PACK_HOME/state/repo-$(hash_path "$REPO")
    MCP=$REPO/.mcp.json
    CLAUDE_MD=$REPO/CLAUDE.md
    RULE=$REPO/CLAUDE.torrelume.md
    ;;
esac

WORK=$(mktemp -d "${TMPDIR:-/tmp}/torrelume-pack-install.XXXXXX") || die "no temp dir"
trap 'rm -rf "$WORK"' EXIT
CHANGED=0

# ---------------------------------------------------------------------------------------------------
# jq programs. Our entries are the ones whose command line carries `--torrelume-pack=`.
JQ_DEFS='
def is_ours:
  type == "object"
  and ((((.command // "") | tostring) + " "
        + ((.args // []) | if type == "array" then map(tostring) | join(" ") else "" end))
       | test("--torrelume-pack="));
def group_has_ours: type == "object" and ((.hooks | type) == "array") and any(.hooks[]; is_ours);
def has_our_hooks:
  (.hooks | type) == "object"
  and any(.hooks[]; type == "array" and any(.[]; group_has_ours));
def strip_hooks:
  if has_our_hooks then
    .hooks |= (to_entries
      | map(if (.value | type) == "array" and any(.value[]; group_has_ours)
            then .value |= [ .[] | if group_has_ours
                                   then (.hooks |= map(select(is_ours | not)))
                                        | select((.hooks | length) > 0)
                                   else . end ]
            else . end)
      | map(select((.value | type) != "array" or (.value | length) > 0
                   or (.key as $k | $orig_events | index($k) != null)))
      | from_entries)
    | if (.hooks | length) == 0 then del(.hooks) else . end
  else . end;
def sl_is_ours:
  (.statusLine | type) == "object" and ((.statusLine.command // "") | tostring | test("--torrelume-pack="));
def unsh: [ scan("'"'"'([^'"'"']*)'"'"'|\\\\('"'"')") | (.[0] // .[1]) ] | join("");
def sl_inner:
  (.statusLine.command
   | capture("^export TORRELUME_STATUSLINE_INNER=(?<q>(?:'"'"'[^'"'"']*'"'"'|\\\\'"'"')*); torrelume_sl=")
   | .q | unsh) // "";
'

# Install: add the template hooks (once), wrap the status line.
JQ_INSTALL=$JQ_DEFS'
def wrap($inner):
  "export TORRELUME_STATUSLINE_INNER=" + ($inner | @sh) + "; torrelume_sl="
  + (if $scope == "user" then ($slpath | @sh)
     else "\"${CLAUDE_PROJECT_DIR:-$PWD}/.claude/torrelume/statusline.sh\"" end)
  + "; [ -f \"$torrelume_sl\" ] && exec sh \"$torrelume_sl\" --torrelume-pack=" + $scope
  + "; exec sh -c \"$TORRELUME_STATUSLINE_INNER\"";
def our_groups:
  [ (.hooks // {}) | to_entries[] | .key as $k
    | (.value | if type == "array" then .[] else empty end) | select(group_has_ours)
    | { k: $k, g: . } ] | sort;
def tpl_groups: [ $tpl.hooks | to_entries[] | .key as $k | .value[] | { k: $k, g: . } ] | sort;
def add_hooks:
  reduce ($tpl.hooks | to_entries[]) as $e (.; .hooks[$e.key] = ((.hooks[$e.key] // []) + $e.value));
if type != "object" then error("not a JSON object")
elif has("hooks") and (.hooks | type) != "object" then error(".hooks is not an object")
else . end
| (if our_groups == tpl_groups then . else (strip_hooks | add_hooks) end)
| if (.statusLine | type) == "object" then
    if sl_is_ours then .statusLine.command = wrap(sl_inner)
    elif (.statusLine.type // "command") == "command" and ((.statusLine.command | type) == "string")
    then .statusLine.command = wrap(.statusLine.command)
    else . end
  elif (has("statusLine") | not) and $scope == "user" then
    .statusLine = { type: "command", command: wrap("") }
  else . end
'

# Uninstall: drop our hooks, unwrap the status line (an empty inner means we added it).
JQ_UNINSTALL=$JQ_DEFS'
strip_hooks
| if sl_is_ours then
    sl_inner as $i | if $i == "" then del(.statusLine) else .statusLine.command = $i end
  else . end
'

# ---------------------------------------------------------------------------------------------------
same_json() { # $1 $2: files holding JSON; equal once keys are sorted
  [ "$(jq -S -c . "$1" 2>/dev/null)" = "$(jq -S -c . "$2" 2>/dev/null)" ]
}

show_diff() { # $1 label, $2 old file (or /dev/null), $3 new file (or /dev/null)
  say "--- $1"
  diff -u "$2" "$3" | sed '1,2d' || :
}

# Writes the content of $2 to $1 (atomic rename; keeps the file's mode; a new file gets $3). A
# symlink (a dotfiles checkout) is written through, so the link stays a link.
put_file() {
  if [ -L "$1" ]; then
    cat -- "$2" >"$1" || die "cannot write $1"
    return 0
  fi
  _pf_dir=$(dirname -- "$1")
  mkdir -p -- "$_pf_dir" || die "cannot create $_pf_dir"
  _pf_tmp=$(mktemp "$_pf_dir/.torrelume-pack.XXXXXX") || die "cannot write in $_pf_dir"
  if [ -e "$1" ]; then cp -p -- "$1" "$_pf_tmp"; else chmod "${3:-644}" "$_pf_tmp"; fi
  if cat -- "$2" >"$_pf_tmp" && mv -f -- "$_pf_tmp" "$1"; then return 0; fi
  rm -f -- "$_pf_tmp"
  die "cannot write $1"
}

# The first install keeps every file it may touch as it was (or notes that it was absent).
save_orig() { # $1 path, $2 name
  if [ -e "$STATE/$2.orig" ] || [ -e "$STATE/$2.absent" ]; then return 0; fi
  mkdir -p -- "$STATE" || die "cannot create $STATE"
  chmod 700 "$STATE" "$(dirname -- "$STATE")" 2>/dev/null
  if [ -f "$1" ]; then cp -p -- "$1" "$STATE/$2.orig"; elif [ ! -e "$1" ]; then : >"$STATE/$2.absent"; fi
}

# The file as it was before the first install ({} or empty when it did not exist) → $2. Fails
# when there is no record (an install from before this state, or none at all).
orig_or_empty() { # $1 name, $2 out, $3 empty content
  if [ -e "$STATE/$1.orig" ]; then cp -- "$STATE/$1.orig" "$2"
  elif [ -e "$STATE/$1.absent" ]; then printf '%s' "$3" >"$2"
  else return 1; fi
}

# Install: write $2 (the new $1) or print the diff.
apply() { # $1 target, $2 new content, $3 mode for a new file
  if [ -e "$1" ] && cmp -s "$1" "$2"; then return 0; fi
  CHANGED=1
  if [ "$DRY" = 1 ]; then
    if [ -e "$1" ]; then show_diff "$1" "$1" "$2"; else show_diff "$1 (new)" /dev/null "$2"; fi
    return 0
  fi
  put_file "$1" "$2" "${3:-644}"
  say "updated $1"
}

# Uninstall: when $1 is exactly what the install made of the original ($2: same JSON, or same
# bytes), the original comes back byte for byte (or the file goes, if it did not exist). Otherwise
# $3 (the file with only the pack's part removed) is written.
unapply() { # $1 target, $2 expected-after-install, $3 stripped, $4 json|bytes, $5 state name
  _ua_match=0
  if [ -e "$2" ]; then
    if [ "$4" = json ]; then same_json "$1" "$2" && _ua_match=1; else cmp -s "$1" "$2" && _ua_match=1; fi
  fi
  if [ "$_ua_match" = 1 ] && [ -e "$STATE/$5.absent" ]; then
    CHANGED=1
    if [ "$DRY" = 1 ]; then show_diff "$1 (removed)" "$1" /dev/null; return 0; fi
    rm -f -- "$1"
    say "removed $1 (it did not exist before the install)"
    return 0
  fi
  if [ "$_ua_match" = 1 ] && [ -e "$STATE/$5.orig" ]; then
    cmp -s "$1" "$STATE/$5.orig" && return 0
    CHANGED=1
    if [ "$DRY" = 1 ]; then show_diff "$1" "$1" "$STATE/$5.orig"; return 0; fi
    put_file "$1" "$STATE/$5.orig"
    say "restored $1 (byte for byte)"
    return 0
  fi
  cmp -s "$1" "$3" && return 0
  CHANGED=1
  if [ "$DRY" = 1 ]; then show_diff "$1" "$1" "$3"; return 0; fi
  put_file "$1" "$3"
  say "updated $1 (changed since the install, or no record of it: removed the pack's part only)"
}

# ---------------------------------------------------------------------------------------------------
# The scripts.
install_scripts() {
  for _f in $SCRIPTS; do
    if [ -f "$SCRIPTS_DIR/$_f" ] && cmp -s "$PACK_SRC/$_f" "$SCRIPTS_DIR/$_f"; then continue; fi
    CHANGED=1
    if [ "$DRY" = 1 ]; then say "copy $PACK_SRC/$_f -> $SCRIPTS_DIR/$_f"; continue; fi
    mkdir -p -- "$(dirname -- "$SCRIPTS_DIR/$_f")" || die "cannot create $SCRIPTS_DIR"
    if ! { cp -- "$PACK_SRC/$_f" "$SCRIPTS_DIR/$_f" && chmod 755 "$SCRIPTS_DIR/$_f"; }; then die "cannot copy $_f"; fi
  done
  _v=$WORK/VERSION
  printf 'torrelume-claude-pack %s\n' "$(sed -n 's/^TORRELUME_PACK_VERSION=//p' "$PACK_SRC/lib.sh")" >"$_v"
  if ! { [ -f "$SCRIPTS_DIR/VERSION" ] && cmp -s "$_v" "$SCRIPTS_DIR/VERSION"; }; then
    CHANGED=1
    if [ "$DRY" = 1 ]; then say "write $SCRIPTS_DIR/VERSION"; else cp -- "$_v" "$SCRIPTS_DIR/VERSION" && chmod 644 "$SCRIPTS_DIR/VERSION"; fi
  fi
  if [ "$MODE" = user ] && [ "$DRY" = 0 ]; then chmod 700 "$SCRIPTS_DIR" 2>/dev/null; fi
  return 0
}

remove_scripts() {
  for _f in $SCRIPTS VERSION; do
    [ -e "$SCRIPTS_DIR/$_f" ] || continue
    CHANGED=1
    if [ "$DRY" = 1 ]; then say "remove $SCRIPTS_DIR/$_f"; else rm -f -- "$SCRIPTS_DIR/$_f"; fi
  done
  [ "$DRY" = 1 ] && return 0
  rmdir -- "$SCRIPTS_DIR/hooks" 2>/dev/null
  [ "$MODE" = repo ] && rmdir -- "$SCRIPTS_DIR" 2>/dev/null
  return 0
}

# ---------------------------------------------------------------------------------------------------
# settings.json
TPL=$WORK/tpl.json
if [ "$MODE" = user ]; then
  # The user scope runs the copies in $SCRIPTS_DIR: each "${CLAUDE_PROJECT_DIR}/.claude/torrelume/…"
  # becomes that absolute path, single-quoted for the shell.
  jq --arg dir "$SCRIPTS_DIR" '{ hooks: (.hooks | walk(if type == "string" then
        (gsub("\"\\$\\{CLAUDE_PROJECT_DIR\\}/\\.claude/torrelume/(?<rest>[^\"]*)\""; (($dir + "/" + .rest) | @sh))
         | gsub("--torrelume-pack=repo"; "--torrelume-pack=user"))
      else . end)) }' "$PACK_SRC/templates/settings.torrelume.json" >"$TPL" || die "bad template"
else
  jq '{ hooks }' "$PACK_SRC/templates/settings.torrelume.json" >"$TPL" || die "bad template"
fi

settings_install() { # $1 in, $2 out
  jq -e 'type == "object"' "$1" >/dev/null 2>&1 || die "$SETTINGS is not a JSON object; fix it first"
  jq --argjson orig_events "$(jq -c '[.hooks // {} | keys[]]' "$1")" --slurpfile tplv "$TPL" \
    --arg scope "$MODE" --arg slpath "$SCRIPTS_DIR/statusline.sh" \
    '$tplv[0] as $tpl | '"$JQ_INSTALL" "$1" >"$2" || die "could not merge $SETTINGS"
  # Same meaning as before: keep the bytes as they were.
  if same_json "$1" "$2"; then cp -- "$1" "$2"; fi
}

settings_strip() { # $1 in, $2 out, $3 event names to keep even when empty (JSON array)
  jq --argjson orig_events "$3" "$JQ_UNINSTALL" "$1" >"$2" || die "could not read $SETTINGS"
  if same_json "$1" "$2"; then cp -- "$1" "$2"; fi
}

# ---------------------------------------------------------------------------------------------------
# .mcp.json, CLAUDE.md, CLAUDE.torrelume.md (repo only)
MCP_SERVER=$(jq -c '.mcpServers.torrelume' "$PACK_SRC/templates/mcp.json") || die "bad mcp template"

mcp_install() { # $1 in, $2 out
  jq -e 'type == "object"' "$1" >/dev/null 2>&1 || die "$MCP is not a JSON object; fix it first"
  if jq -e --argjson s "$MCP_SERVER" '(.mcpServers.torrelume // null) as $g | $g != null and $g != $s' "$1" >/dev/null; then
    [ "${2-}" = "$WORK/mcp.new" ] && say "note: $MCP already has a different \"torrelume\" server; left as it is"
    cp -- "$1" "$2"
    return 0
  fi
  jq --argjson s "$MCP_SERVER" '.mcpServers = ((.mcpServers // {}) + { torrelume: $s })' "$1" >"$2"
  if same_json "$1" "$2"; then cp -- "$1" "$2"; fi
}

mcp_strip() { # $1 in, $2 out
  jq --argjson s "$MCP_SERVER" '
    if (.mcpServers.torrelume // null) == $s then
      del(.mcpServers.torrelume) | if (.mcpServers | length) == 0 then del(.mcpServers) else . end
    else . end' "$1" >"$2" || die "could not read $MCP"
  if same_json "$1" "$2"; then cp -- "$1" "$2"; fi
}

claude_md_install() { # $1 in, $2 out
  if grep -qxF "$IMPORT_LINE" "$1"; then cp -- "$1" "$2"; return 0; fi
  if [ -s "$1" ]; then
    cp -- "$1" "$2"
    [ "$(tail -c 1 "$1" | wc -l)" -eq 0 ] && printf '\n' >>"$2"
    printf '\n%s\n' "$IMPORT_LINE" >>"$2"
  else
    printf '%s\n' "$IMPORT_LINE" >"$2"
  fi
}

claude_md_strip() { # $1 in, $2 out
  grep -vxF "$IMPORT_LINE" "$1" >"$2" || :
}

# ---------------------------------------------------------------------------------------------------
# One target: install, or uninstall. $1 path, $2 state name, $3 kind (json|bytes), $4 install fn,
# $5 strip fn, $6 empty content, $7 mode for a new file.
target() {
  _t_cur=$WORK/$2.cur
  if [ -e "$1" ]; then cp -- "$1" "$_t_cur"; else printf '%s' "$6" >"$_t_cur"; fi
  if [ "$UNINSTALL" = 0 ]; then
    [ "$DRY" = 0 ] && save_orig "$1" "$2"
    "$4" "$_t_cur" "$WORK/$2.new"
    # A file that did not exist and would only hold the empty content stays absent.
    if [ ! -e "$1" ] && cmp -s "$_t_cur" "$WORK/$2.new"; then return 0; fi
    apply "$1" "$WORK/$2.new" "$7"
    return 0
  fi
  [ -e "$1" ] || return 0
  _t_exp=$WORK/$2.expected
  rm -f -- "$_t_exp"
  if orig_or_empty "$2" "$WORK/$2.orig" "$6"; then
    "$4" "$WORK/$2.orig" "$_t_exp"
  fi
  "$5" "$_t_cur" "$WORK/$2.stripped"
  unapply "$1" "$_t_exp" "$WORK/$2.stripped" "$3" "$2"
}

settings_install_t() { settings_install "$1" "$2"; }
settings_strip_t() {
  _ev='[]'
  [ -e "$STATE/settings.orig" ] && _ev=$(jq -c '[.hooks // {} | keys[]]' "$STATE/settings.orig" 2>/dev/null || printf '[]')
  settings_strip "$1" "$2" "$_ev"
}

rule_target() {
  if [ "$UNINSTALL" = 0 ]; then
    [ "$DRY" = 0 ] && save_orig "$RULE" rule
    if [ -e "$RULE" ] && ! cmp -s "$RULE" "$PACK_SRC/templates/CLAUDE.torrelume.md"; then
      say "note: $RULE exists and differs from the pack's; left as it is"
      return 0
    fi
    apply "$RULE" "$PACK_SRC/templates/CLAUDE.torrelume.md" 644
    return 0
  fi
  [ -e "$RULE" ] || return 0
  if [ -e "$STATE/rule.orig" ]; then return 0; fi # it was there before: not ours to remove
  if ! cmp -s "$RULE" "$PACK_SRC/templates/CLAUDE.torrelume.md"; then
    say "note: $RULE was edited since the install; left as it is"
    return 0
  fi
  CHANGED=1
  if [ "$DRY" = 1 ]; then say "remove $RULE"; return 0; fi
  rm -f -- "$RULE"
  say "removed $RULE"
}

# ---------------------------------------------------------------------------------------------------
# Directories the first install creates (deepest first), so --uninstall can take them away again.
missing_dirs() {
  _md=$1
  while [ ! -e "$_md" ] && [ "$_md" != / ] && [ "$_md" != . ]; do
    printf '%s\n' "$_md"
    _md=$(dirname -- "$_md")
  done
}
if [ "$UNINSTALL" = 0 ] && [ "$DRY" = 0 ] && [ ! -e "$STATE" ]; then
  # The state dir's chain, then the settings file's (~/.claude, or the repo's .claude).
  _created=$(missing_dirs "$STATE"; missing_dirs "$(dirname -- "$SETTINGS")")
  mkdir -p -- "$STATE" || die "cannot create $STATE"
  chmod 700 "$STATE" "$(dirname -- "$STATE")" 2>/dev/null
  printf '%s\n' "$_created" | sed '/^$/d' >"$STATE/created-dirs"
fi
[ "$UNINSTALL" = 0 ] && install_scripts
target "$SETTINGS" settings json settings_install_t settings_strip_t '{}' \
  "$([ "$MODE" = user ] && echo 600 || echo 644)"
if [ "$MODE" = repo ]; then
  target "$MCP" mcp json mcp_install mcp_strip '{}' 644
  rule_target
  target "$CLAUDE_MD" claude-md bytes claude_md_install claude_md_strip '' 644
fi
if [ "$UNINSTALL" = 1 ]; then
  remove_scripts
  if [ "$DRY" = 0 ]; then
    _created=
    [ -f "$STATE/created-dirs" ] && _created=$(cat "$STATE/created-dirs")
    rm -rf -- "$STATE"
    rmdir -- "$PACK_HOME/state" 2>/dev/null
    [ "$MODE" = user ] && rmdir -- "$PACK_HOME" 2>/dev/null
    # Only empty ones: anything else in them (your key, the other scope's install) stays.
    printf '%s\n' "$_created" | while IFS= read -r _dir; do
      [ -n "$_dir" ] && rmdir -- "$_dir" 2>/dev/null
    done
  fi
fi

if [ "$CHANGED" = 0 ]; then
  say "nothing to change ($MODE${REPO:+ $REPO})"
elif [ "$DRY" = 1 ]; then
  say "(dry run: nothing was written)"
fi

if [ "$UNINSTALL" = 0 ] && [ "$DRY" = 0 ]; then
  _kf=${XDG_CONFIG_HOME:-$HOME/.config}/torrelume/key
  if [ -z "${TORRELUME_KEY-}" ] && [ ! -e "$_kf" ]; then
    say "next: put the mandate key in $_kf (mode 600), or export TORRELUME_KEY; until then the pack sends nothing"
  fi
  _uf=${_kf%/key}/url
  if [ -z "${TORRELUME_URL-}" ] && [ ! -e "$_uf" ]; then
    say "next: put your install's address (https://…) in $_uf, or export TORRELUME_URL; there is no default"
  fi
fi
exit 0
