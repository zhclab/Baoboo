#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
# baoboo-bootstrap-policy: developer-id-v1
set -eu
BASE="${BAOBOO_MAC_BASE:-@@BAOBOO_MAC_BASE@@}"; BASE="${BASE%/}"
RELEASE_KEYS="@@BAOBOO_RELEASE_KEYS@@"
MIN_VERSION="@@BAOBOO_MIN_VERSION@@"
SIGNED_NAME="mac/SHA256SUMS"
APP_DIR="$HOME/Applications"; APP_NAME="${BAOBOO_APP_NAME:-Baoboo.app}"; APP="$APP_DIR/$APP_NAME"
BUNDLE_ID="com.heybaoboo.desktop"; DEVELOPER_TEAM="@@BAOBOO_DEVELOPER_TEAM@@"
VERIFIED_NEW_CONTENTS=""
RECORD_DIR="$HOME/Library/Application Support/com.heybaoboo.install"; RECORD="$RECORD_DIR/${APP_NAME%.app}.installed"; JOURNAL="$RECORD_DIR/${APP_NAME%.app}.swap"; TRUST=no
BIN_DIR="$HOME/.local/bin"; LAUNCHER="$BIN_DIR/baoboo"
SPARE_DIR="$HOME/.baoboo/bin"
MARK="# Baoboo launcher, written by install-macos.sh"
marked() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(sed -n 1p "$1" 2>/dev/null)" = "#!/bin/sh" ] && [ "$(sed -n 2p "$1" 2>/dev/null)" = "$MARK" ]; }
PATH_LINE='export PATH="$HOME/.local/bin:$PATH" # added by the Baoboo installer'
unset PAIR_TOKEN; PAIR_TOKEN="${BAOBOO_PAIR_TOKEN:-}"; unset BAOBOO_PAIR_TOKEN BAOBOO_AGENT; ONE=no; QUIET=no; OPEN=no; PATH_NOTE=""; IN_FULL=no; REMOVE=no; DELETE=no; RECOVER=no
say() { [ "$QUIET" = yes ] || printf '%s\n' "$@"; }
tell() { printf '%s\n' "$@"; }; REPAIRED=no; nothing() { if [ "$REPAIRED" = yes ]; then printf 'The new update was not installed'; else printf 'Nothing was %s' "$1"; fi; }
die() { [ "$OPEN" = no ] || printf '\n'; printf 'Baoboo install: %s\n' "$*" >&2; [ "$RECOVER" != yes ] || printf '%s\n' "Nothing was removed. To try again, run the removal command again." >&2; exit 1; }
not_removed() { die "The fresh copy didn't pass Baoboo's safety check, so it was not used. If this happens twice, email info@heybaoboo.com. (Detail: ${*%% $(nothing installed).})"; }
unsafe() { [ "$RECOVER" != yes ] || not_removed "$@"; [ "$QUIET" = yes ] || die "$* Copy the install command again from the Baoboo page."; [ "$OPEN" = no ] || printf '\n'
  printf '%s\n' "This download didn't pass Baoboo's safety check, so $(nothing installed | tr NT nt). Copy the command again from the Baoboo page." "(For a helper: $*)" >&2; exit 1; }
unsafe_dl() { [ "$RECOVER" != yes ] || not_removed "$@"; [ "$QUIET" = yes ] || { [ "$OPEN" = no ] || printf '\n'; printf '%s\n%s\n' "Baoboo install: This download didn't pass Baoboo's safety check. $(nothing installed). Copy the install command again from the Baoboo page." "Detail: ${*%% $(nothing installed).}" >&2; exit 1; }; unsafe "$@"; }
[ "$(uname -s)" = "Darwin" ] || die "this installer is for a Mac. Open the Baoboo page on your Mac and copy the command there."
[ "$(id -u)" != "0" ] || die "do not run this with sudo; it installs into your own folders. Nothing was changed. Paste the command again exactly as the Baoboo page gives it."
case "$APP_NAME" in *[!A-Za-z0-9._-]*|.*|'') die "not a valid app name: $APP_NAME. Use a name like Baoboo.app. Use letters, digits, dots, dashes or underscores, and start with something other than a dot." ;; *.app) ;; *) die "the app name must end in .app. Use a name like Baoboo.app." ;; esac
plist() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null || true; }
developer_requirement() {
  printf '%s\n' "$DEVELOPER_TEAM" | LC_ALL=C grep -Eq '^[A-Z0-9]{10}$' || return 1
  printf '=identifier "%s" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "%s"\n' "$BUNDLE_ID" "$DEVELOPER_TEAM"
}
trusted_app_code() {
  TRUST=no; [ -d "$1" ] && [ ! -L "$1" ] && [ -d "$1/Contents" ] && [ ! -L "$1/Contents" ] && trust_requirement="$(developer_requirement)" || return 1; t_rc=0
  /usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/perl -e 'alarm 15; exec @ARGV or exit 126'     /usr/bin/codesign --verify --deep --strict -R "$trust_requirement" "$1" >/dev/null 2>&1 || t_rc=$?
  case "$t_rc" in 0) TRUST=yes ;; 1|3) return 1 ;; *) TRUST=unknown; return 2 ;; esac; }
too_slow() { [ "$TRUST" != unknown ] || die "This Mac didn't finish checking the Baoboo app${1:+ at $1} in time. ${2:-It was left in place}. Wait a minute, then run the same command again."; }
app_executable_here() {
  if ! developer_requirement >/dev/null && [ -n "$VERIFIED_NEW_CONTENTS" ] && [ ! -L "$APP" ] && [ ! -L "$APP/Contents" ] && [ "$(ino "$APP/Contents")" = "$VERIFIED_NEW_CONTENTS" ]; then return 0; fi
  trusted_app_code "$APP"
}
own_plain_app_for_recovery() {
  { [ "$1" = "$APP" ] || [ "$1" = "$SHARED" ]; } && [ -d "$1" ] && [ ! -L "${1%/*}" ] && [ ! -L "$1" ] && mine "$1" &&
    [ -d "$1/Contents" ] && [ ! -L "$1/Contents" ] && mine "$1/Contents" && [ -f "$1/Contents/Info.plist" ] && [ ! -L "$1/Contents/Info.plist" ] && [ "$(plist "$1" CFBundleIdentifier)" = "$BUNDLE_ID" ]
}
unverified_app() {
  too_slow "$1"; ! own_plain_app_for_recovery "$1" || die "Baoboo couldn't confirm the Developer ID signature of the existing app at $1. It was left in place. In Baoboo's menu choose Quit Baoboo and take my AIs offline, move that Baoboo.app to the Trash, then paste the command again."
  die "Baoboo couldn't confirm the Developer ID signature of the existing app at $1. It was left in place. Ask whoever manages this Mac for help, or contact info@heybaoboo.com."; }
SHARED="${BAOBOO_SHARED_APPS:-/Applications}/$APP_NAME"; mine() { [ "$(stat -f %u "$1" 2>/dev/null)" = "$(id -u)" ]; }
use_app() { APP="$1"; APP_DIR="${1%/*}"; APP_NODE="$APP/Contents/MacOS/baoboo-node"; APP_MAIN="$APP/Contents/Resources/sidecar/main.mjs"; }
find_app() {
  use_app "$HOME/Applications/$APP_NAME"; INPLACE=no
  [ -d "$SHARED" ] && [ "$(plist "$SHARED" CFBundleIdentifier)" = "$BUNDLE_ID" ] || return 0
  if [ -L "$SHARED" ] || [ -L "$SHARED/Contents" ] || [ ! -d "$SHARED/Contents" ]; then INPLACE=odd; elif ! mine "$SHARED" || ! mine "$SHARED/Contents"; then INPLACE=other
  elif trusted_app_code "$SHARED"; then INPLACE=yes; use_app "$SHARED"; else INPLACE=unverified; fi
}
newer_or_same() { printf '%s\n%s\n' "$1" "$2" | awk -F. 'NR==1{split($0,a,".")} NR==2{for(i=1;i<=3;i++) if($i+0!=a[i]+0) exit ($i+0<a[i]+0)}'; }
started() { ps -axww -o command= 2>/dev/null | WANT="$1" awk 'index($0, ENVIRON["WANT"]) { f=1 } END { exit !f }'; }
running() { started "$APP/Contents/MacOS/baoboo-desktop"; }
LOGIN_ITEM="$HOME/Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"
xml() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g; s/"/\&quot;/g'; }
login_item() { [ -f "$LOGIN_ITEM" ] && [ ! -L "$LOGIN_ITEM" ] && grep -qF "<string>$(xml "$APP_NODE")</string>" "$LOGIN_ITEM"; }
APP_LOGIN="$HOME/Library/LaunchAgents/Baoboo.plist"
app_login_item() { [ -f "$APP_LOGIN" ] && [ ! -L "$APP_LOGIN" ] && grep -qF "<string>$(xml "$APP/Contents/MacOS/baoboo-desktop")</string>" "$APP_LOGIN"; }
drop_agent() { /bin/launchctl bootout "gui/$(id -u)/$2" >/dev/null 2>&1 || true; rm -f "$1"; }
own_launcher() { [ -f "$LAUNCHER" ] && [ -x "$LAUNCHER" ] && [ ! -L "$LAUNCHER" ] && marked "$LAUNCHER"; }
app_program() { app_executable_here || unverified_app "$APP"; run_verified_app "$@"; }
ready_app_provenance() {
  v_out=$(mktemp "$TMP/verify.XXXXXX") || return 125; v_rc=0
  bounded "$1" "$v_out" app_executable_here || v_rc=$?; rm -f "$v_out" "$v_out.err"
  case "$v_rc" in 0|125) return "$v_rc" ;; 2) TRUST=unknown ;; *) TRUST=no ;; esac; unverified_app "$APP"
}
wait_verified_ready() { wait_ready "${1:-wait}" ready_app_provenance run_verified_app; }
clean_env() { env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/-u \1/p'; }
run_verified_app() { if own_launcher; then /usr/bin/env $(clean_env) -u BAOBOO_BIN BAOBOO_ENTRY="$APP_MAIN" BAOBOO_LAUNCHER="$LAUNCHER" "$APP_NODE" "$APP_MAIN" "$@"; else /usr/bin/env $(clean_env) -u BAOBOO_BIN -u BAOBOO_LAUNCHER BAOBOO_ENTRY="$APP_MAIN" "$APP_NODE" "$APP_MAIN" "$@"; fi; }
quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
runner_up() { started "$APP_NODE $APP_MAIN run"; }
monotonic_ms() { perl -MTime::HiRes=clock_gettime,CLOCK_MONOTONIC -e 'print int(clock_gettime(CLOCK_MONOTONIC)*1000)'; }
sleep_ms() { sleep "$(printf '%d.%03d' "$(($1/1000))" "$(($1%1000))")"; }
bounded() {
  b_end="$1"; b_out="$2"; shift 2; "$@" >"$b_out" 2>"$b_out.err" </dev/null & b_p=$!
  while ps -p "$b_p" >/dev/null 2>&1; do b_now=$(monotonic_ms) || return 125; b_left=$((b_end-b_now)); [ "$b_left" -gt 0 ] || return 125; sleep_ms "$((b_left<200 ? b_left : 200))"; done
  b_rc=0; wait "$b_p" || b_rc=$?; b_now=$(monotonic_ms) || return 125; [ "$b_now" -lt "$b_end" ] || return 125; return "$b_rc"
}
readiness_record() {
  R_REASON=inconclusive; R_VERSION=-; R_RESTORE=-; R_DETAIL=""; rr_wire="$2"; rr_rc="$3"; LC_ALL=C awk '/^[a-z0-9-]+ [0-9] [a-z_]+ [A-Za-z0-9.+-]+ [0-9.-]+$/ { good++ } END { exit !(NR==1 && good==1) }' "$1" || return 125
  IFS=' ' read -r rr_type rr_code rr_reason rr_version rr_restore <"$1" || return 125; [ "$rr_type:$rr_code" = "$rr_wire:$rr_rc" ] || return 125
  case "$rr_wire:$rr_code" in baoboo-service-v1:0) [ "$rr_version" = - ] || return 125; case "${4:-install}:$rr_reason" in install:installed|restart:requested|restart:stopped|restart:none) ;; *) return 125 ;; esac ;; baoboo-readiness-v1:0) [ "$rr_reason:$rr_version" = "ready:$VERSION" ] || return 125 ;;
    baoboo-readiness-v1:2) [ "$rr_reason" = other_version ] && [ "$rr_version" != "$VERSION" ] && [ "${#rr_version}" -le 128 ] && printf '%s\n' "$rr_version" | LC_ALL=C grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$' || return 125 ;;
    *:7) case "$rr_reason" in newer|damaged|restoring|migrating|not_migrated|store_newer|no_backup) ;; *) return 125 ;; esac; [ "$rr_version" = - ] && [ -s "$1.err" ] || return 125; R_DETAIL="$(cat "$1.err")" ;;
    *) [ "$rr_version" = - ] || return 125; case "$rr_wire:$rr_code:$rr_reason" in baoboo-readiness-v1:1:no_reply|baoboo-readiness-v1:3:starting|baoboo-readiness-v1:4:holder|baoboo-readiness-v1:4:draining|baoboo-readiness-v1:4:migration|baoboo-readiness-v1:4:restore|baoboo-readiness-v1:4:socket_failed|baoboo-readiness-v1:4:protocol|baoboo-readiness-v1:4:not_allowed|baoboo-readiness-v1:4:unverified|baoboo-readiness-v1:8:inconclusive) ;; baoboo-service-v1:1:busy|baoboo-service-v1:1:not_stopped) [ "${4:-install}" = restart ] || return 125 ;; baoboo-service-v1:1:no_screen|baoboo-service-v1:1:foreign|baoboo-service-v1:1:other_copy|baoboo-service-v1:1:declined|baoboo-service-v1:1:refused|baoboo-service-v1:1:unsupported|baoboo-service-v1:1:unknown|baoboo-service-v1:1:gave_up|baoboo-service-v1:1:failed) ;; *) return 125 ;; esac ;; esac
  if [ "$rr_reason" = restoring ]; then printf '%s\n' "$rr_restore" | LC_ALL=C grep -Eq '^[0-9]+$' || return 125; else [ "$rr_restore" = - ] || return 125; fi; R_REASON="$rr_reason"; R_VERSION="$rr_version"; R_RESTORE="$rr_restore"; return "$rr_rc"
}
runner_ready() {
  r_limit=$1; r_now=$(monotonic_ms) || return 125; [ "$r_now" -lt "$r_limit" ] || return 125
  if [ -n "${2:-}" ]; then "$2" "$r_limit" || return $?; r_now=$(monotonic_ms) || return 125; [ "$r_now" -lt "$r_limit" ] || return 125; fi
  r_end=$((r_now+5000)); r_file=$(mktemp "$TMP/readiness.XXXXXX") || return 125
  r_rc=0; bounded "$((r_end<r_limit ? r_end : r_limit))" "$r_file" "${3:-app_program}" status --ready --expect "$VERSION" --report || r_rc=$?; if [ "$r_rc" != 125 ]; then r_rc2=0; readiness_record "$r_file" baoboo-readiness-v1 "$r_rc" || r_rc2=$?; r_rc=$r_rc2; if [ "$r_rc" = 125 ]; then R_REASON=inconclusive; R_VERSION=-; R_RESTORE=-; R_DETAIL=""; r_rc=8; fi; fi; rm -f "$r_file" "$r_file.err"; return "$r_rc"
}
wait_ready() {
  w_last=8; w_reason=inconclusive; w_version=-; w_restore=-; w_detail=""; w_now=$(monotonic_ms) || return 8; w_end=$((w_now+30000))
  while [ "$w_now" -lt "$w_end" ]; do
    w_rc=0; runner_ready "$w_end" "${2:-}" "${3:-}" || w_rc=$?; w_now=$(monotonic_ms) || break; [ "$w_now" -lt "$w_end" ] || break; case "$w_rc" in 8|125) ;; *) w_last=$w_rc; w_reason=$R_REASON; w_version=$R_VERSION; w_restore=$R_RESTORE; w_detail=$R_DETAIL ;; esac
    case "$w_rc:${R_REASON:-inconclusive}:${1:-wait}" in 125:*|3:*|4:holder:*|4:draining:wait|1:*:wait|8:*:wait) ;; *) break ;; esac; w_left=$((w_end-w_now)); sleep_ms "$((w_left<1000 ? w_left : 1000))"; w_now=$(monotonic_ms) || break
  done; R_REASON=$w_reason; R_VERSION=$w_version; R_RESTORE=$w_restore; R_DETAIL=$w_detail; return "$w_last"
}
install_next() {
  NEXT_ACTION=none; NEXT_SETUP=no; NEXT_PREFIX="Next, run:"; NEXT_CONT=""; NEXT_CONTEXT=""; NEXT_PAGE=""; next_mode="$2"
  case "$2:${6:--}" in service:declined|service:unsupported) next_mode=manual; [ "$1:$3" != 0:yes ] || next_mode=pairing ;; esac
  case "$1:$next_mode:${9:-decision}" in 0:pairing:yes|1:pairing:yes|0:service:yes) NEXT_SETUP=yes ;; esac
  case "$1" in 0) NEXT_NOTE="Baoboo is ready."; [ "${7:--}" = - ] || NEXT_NOTE="Baoboo is ready (version $7)."; case "$next_mode:${9:-decision}" in migration:*) NEXT_ACTION=doctor ;; pairing:no|service:no) NEXT_ACTION=setup ;; esac ;;
    1) NEXT_NOTE="Baoboo is not answering yet."; case "$next_mode:$4" in service:failed) NEXT_NOTE="Baoboo couldn't load its background job." ;; manual:stopped) NEXT_NOTE="Baoboo was stopped for the update." ;; service:yes) NEXT_NOTE="Baoboo did not finish starting. It is not answering yet." ;; restart:yes) NEXT_NOTE="A restart was requested, but this version has not answered yet." ;; manual:*|linux:*|restart:*) NEXT_NOTE="Baoboo is not running in the background." ;; esac
       case "$next_mode" in pairing) NEXT_ACTION=setup ;; install-only) NEXT_ACTION=none ;; manual|linux) NEXT_ACTION=run ;; check) NEXT_ACTION="status --ready" ;; restart) if [ "$4" = yes ]; then NEXT_ACTION="status --ready"; else NEXT_ACTION=run; fi ;; *) NEXT_ACTION="service install" ;; esac ;;
    2) if [ "${7:--}" = - ]; then NEXT_NOTE="Another version of Baoboo is still answering, not this one."; else NEXT_NOTE="Version $7 of Baoboo is still answering${VERSION:+, not $VERSION}."; fi; NEXT_ACTION="run --stop" ;;
    3) NEXT_NOTE="Baoboo is still starting and has not answered yet."; NEXT_ACTION="status --ready" ;; 4) NEXT_ACTION="status --ready"; case "$5" in holder) NEXT_NOTE="Baoboo started but isn't answering. Give it a moment, then check again." ;; draining) NEXT_NOTE="Baoboo answered, but is finishing work before it stops or restarts." ;; migration) NEXT_NOTE="Baoboo is still updating and isn't answering yet. Give it a moment, then check again." ;; restore) NEXT_NOTE="Baoboo is still restoring your data and isn't answering yet. Give it a moment, then check again." ;; socket_failed) NEXT_NOTE="Baoboo is running but not answering this check." ;; *) NEXT_NOTE="Baoboo couldn't verify an answer from its background program." ;; esac ;;
    5) NEXT_NOTE="This copy of Baoboo is not installed or is incomplete."; NEXT_ACTION=page ;; 6) NEXT_NOTE="Your Baoboo data from the earlier version is not updated yet, so the new version cannot start."; NEXT_ACTION=migrate; NEXT_PREFIX="To finish, run:" ;; 7) NEXT_NOTE=""; NEXT_ACTION=guard ;; 8) NEXT_NOTE="Baoboo couldn't verify whether the background program is ready."; NEXT_ACTION="status --ready" ;; 9) NEXT_NOTE="Setup did not finish."; NEXT_ACTION=setup; NEXT_PREFIX="To try again, run:" ;; esac
  rn_observed_note="$NEXT_NOTE"; case "$next_mode:$1:${6:--}" in service:[012348]:- | service:[012348]:failed) ;; service:[012348]:*|restart:[12348]:foreign|restart:[12348]:other_copy|restart:[12348]:unknown|restart:[12348]:gave_up) NEXT_SETUP=no; case "$6" in no_screen) NEXT_ACTION="service install"; NEXT_NOTE="Baoboo couldn't check or start its login item here. Log in on the Mac's own screen and open Terminal there." ;; foreign) NEXT_ACTION="service status"; NEXT_NOTE="Baoboo left a login item it did not make alone." ;; other_copy) NEXT_ACTION="service status"; NEXT_NOTE="The login item points to another copy of Baoboo or another data folder. It was left alone." ;;
    unknown) NEXT_ACTION="service status"; NEXT_NOTE="Baoboo couldn't verify the login item." ;; gave_up) NEXT_ACTION="service status"; NEXT_NOTE="The service manager stopped restarting Baoboo." ;; refused) NEXT_ACTION="service install"; NEXT_NOTE="Baoboo did not change its login item. Use your own Terminal without sudo." ;; esac ;; esac
  case "$next_mode:$1:${6:--}" in restart:[12348]:no_screen) NEXT_ACTION="service restart"; NEXT_NOTE="Baoboo could not restart its login item here. Log in on the Mac's own screen and open Terminal there." ;; restart:[12348]:busy) NEXT_ACTION="status --ready"; NEXT_NOTE="Baoboo did not answer the restart request in time, so a restart was not confirmed." ;; restart:[12348]:not_stopped) NEXT_ACTION=run; NEXT_NOTE="An earlier copy of Baoboo may still be running. Stop it in the Terminal window where it runs (press Control-C), or restart this computer, before starting this copy." ;;
    restart:[12348]:failed) NEXT_ACTION="service status"; NEXT_NOTE="Baoboo could not restart its login item." ;; restart:[12348]:refused) NEXT_ACTION="service restart"; NEXT_NOTE="Baoboo did not change its login item. Use your own Terminal without sudo." ;; restart:1:declined|restart:1:unsupported) NEXT_ACTION=run; NEXT_NOTE="Baoboo is not running in the background." ;; esac
  case "$next_mode:$1" in restart:2|restart:3|restart:4|service:2|service:3|service:4|service:8) [ "$NEXT_NOTE" = "$rn_observed_note" ] || NEXT_NOTE="$rn_observed_note $NEXT_NOTE"; case "$1" in 3|4|8) NEXT_ACTION="status --ready" ;; esac ;; esac; case "$3:$NEXT_ACTION" in yes:setup) NEXT_ACTION=page ;; yes:none|yes:page|yes:guard) ;; yes:"run --stop") NEXT_CONT="Once the other copy has stopped, paste the install command from the Baoboo page again." ;; yes:*) NEXT_CONT="Once Baoboo is ready, paste the install command from the Baoboo page again." ;; esac
  if [ "$NEXT_ACTION" = "status --ready" ] && [ -n "${VERSION:-}" ]; then NEXT_ACTION="$NEXT_ACTION --expect $VERSION"; elif [ "$NEXT_ACTION" = "run --stop" ]; then NEXT_PREFIX="Stop the other copy first:"; fi
  case "$next_mode:$1:$NEXT_ACTION" in migration:0:doctor) NEXT_PREFIX="To check that everything works, run:" ;; migration:1:"service install") NEXT_PREFIX="To start Baoboo, run:" ;; manual:1:run) [ "$4" != stopped ] || NEXT_PREFIX="To start it again, run:" ;; service:1:*) if [ "$4" = failed ]; then NEXT_CONTEXT="Setup was not started."; [ "${6:--}" != failed ] || NEXT_PREFIX="To try again, run:"; fi ;; esac
  if [ "$1" = 6 ]; then NEXT_CONT="Then paste the install command again."; fi; if [ "$NEXT_ACTION" = page ]; then case "$1" in 0|1) NEXT_PAGE="To connect, open Terminal, paste the command from the Baoboo page there and press Return." ;; 9) NEXT_PAGE="Couldn't finish connecting this Mac. Copy the command again from the Baoboo page and paste it here." ;; *) NEXT_PAGE="$NEXT_NOTE Paste the install command from the Baoboo page again." ;; esac; fi
}
emit_guard() { printf '%s\n' "$1" | while IFS= read -r g_line; do case "$g_line" in "  baoboo "*) printf '  %s %s\n' "$2" "${g_line#  baoboo }" ;; *) printf '%s\n' "$g_line" ;; esac; done; }
render_install_next() {
  if [ "$NEXT_ACTION" = guard ]; then emit_guard "${R_DETAIL:-}" "$1" >&2; return 7; fi
  case "$2" in archive) rn_lead="Baoboo is installed. " ;; *) rn_lead="" ;; esac; [ "$2" != mac ] || [ -z "$NEXT_CONTEXT" ] || tell "$NEXT_CONTEXT"; [ -z "${SVC_DETAIL:-}" ] || tell "$SVC_DETAIL"
  case "$2:$NEXT_ACTION" in *:none) say "$3" ;; *:page) tell "$NEXT_PAGE" ;; crash:setup|mac:migrate) tell "$NEXT_NOTE $NEXT_PREFIX $1 $NEXT_ACTION" ;; mac:doctor) say "$NEXT_PREFIX $1 doctor" ;;
    mac:setup) say "$NEXT_NOTE" "Next, run this in a terminal: $1 setup" ;; archive:setup) tell "Baoboo is installed. Next, run:" "  $1 setup" "  Setup checks this computer's pairing and Claude Code." ;; *) tell "$rn_lead$NEXT_NOTE $NEXT_PREFIX" "  $1 $NEXT_ACTION" ;; esac; [ -z "$NEXT_CONT" ] || tell "$NEXT_CONT"
}
stop_unconfirmed() { die "Baoboo couldn't confirm that ${1:-the old copy} stopped. A missing answer does not prove it stopped. After it stops, paste the verified install command from the Baoboo Add page again."; }
holder_pid() {
  f="$HOME/.baoboo/runner.lock"; [ -f "$f" ] && [ -f "$f.db" ] || return 0
  /usr/bin/sqlite3 -cmd '.timeout 0' "$f.db" 'SELECT count(*) FROM sqlite_master' 2>&1 | grep -qi locked || return 0
  h="$(sed -n 's/.*"pid" *: *\([0-9][0-9]*\).*/\1/p' "$f" 2>/dev/null | head -n 1)"; [ -n "$h" ] || return 0
  ps -p "$h" -o command= 2>/dev/null | WANT="$APP_NODE $APP_MAIN run" awk 'index($0, ENVIRON["WANT"]) { f=1 } END { exit !f }' && printf '%s\n' "$h"
  return 0
}
ZDIR="${ZDOTDIR:-$HOME}"
bash_login_file() { for f in .bash_profile .bash_login .profile; do [ ! -e "$HOME/$f" ] || { printf '%s' "$HOME/$f"; return; }; done; printf '%s' "$HOME/.bash_profile"; }
drop_line() {
  [ -f "$1" ] && [ ! -L "$1" ] || return 0; dl_f="$1"; dl_tmp=""; dl_keep() { [ -z "$dl_tmp" ] || rm -f "$dl_tmp" 2>/dev/null; FAIL=yes; BAD="${BAD:-}${BAD:+, }$dl_f"; say "Couldn't update $dl_f, so it was left as it is."; return 0; }
  dl_rc=0; grep -qxF "$PATH_LINE" "$1" 2>/dev/null || dl_rc=$?; [ "$dl_rc" -ne 1 ] || return 0; [ "$dl_rc" -eq 0 ] || { dl_keep; return 0; }; dl_tmp="$(mktemp "$1.baoboo.XXXXXX" 2>/dev/null)" && [ -n "$dl_tmp" ] || { dl_tmp=""; dl_keep; return 0; }
  dl_rc=0; grep -vxF "$PATH_LINE" "$1" > "$dl_tmp" 2>/dev/null || dl_rc=$?; [ "$dl_rc" -le 1 ] && [ -f "$dl_tmp" ] || { dl_keep; return 0; }
  cnt() { grep -c "$@" 2>/dev/null || [ $? -eq 1 ]; }; dl_all="$(cnt '' "$1")" && dl_hit="$(cnt -xF "$PATH_LINE" "$1")" && dl_new="$(cnt '' "$dl_tmp")" || { dl_keep; return 0; }; case "$dl_all$dl_hit$dl_new" in *[!0-9]*|'') dl_keep; return 0 ;; esac; [ "$dl_hit" -ge 1 ] && [ "$((dl_all - dl_hit))" -eq "$dl_new" ] || { dl_keep; return 0; }; dl_rc=0; grep -q '[^[:space:]]' "$dl_tmp" 2>/dev/null || dl_rc=$?; [ "$dl_rc" -le 1 ] || { dl_keep; return 0; }
  if [ "$dl_rc" -eq 1 ]; then rm -f "$dl_tmp" && rm -f "$1" || dl_keep; else dl_mode="$(stat -f %Lp "$1" 2>/dev/null)" && [ -n "$dl_mode" ] && chmod "$dl_mode" "$dl_tmp" && mv -f "$dl_tmp" "$1" || dl_keep; fi
}
add_line() { [ ! -L "$1" ] && { grep -qxF "$PATH_LINE" "$1" 2>/dev/null || printf '\n%s\n' "$PATH_LINE" >> "$1"; }; } 2>/dev/null; lacks_line() { for f in "$@"; do grep -qxF "$PATH_LINE" "$f" 2>/dev/null || { printf '%s' "$f"; return; }; done; }
remove_with() { P_APP="$1"; P_NODE="$1/Contents/MacOS/baoboo-node"; P_MAIN="$1/Contents/Resources/sidecar/main.mjs"; }
usable() { [ -x "$1/Contents/MacOS/baoboo-node" ] && [ -f "$1/Contents/Resources/sidecar/main.mjs" ] && trusted_app_code "$1"; }
trash_copy() {
  for t in "$HOME/.Trash/$APP_NAME" "$HOME/.Trash"/*.app; do
    { [ -d "$t" ] && [ ! -L "$t" ] && [ ! -L "$t/Contents" ] && mine "$t" && [ "$(plist "$t" CFBundleIdentifier)" = "$BUNDLE_ID" ] && usable "$t"; } 2>/dev/null || continue
    remove_with "$t"; say "A Baoboo copy in the Trash takes back what Baoboo set up."; return 0; done; return 1; }
app_writes() { L="$HOME/Library"; printf '%s\n' "key|sign-in|$BUNDLE_ID" "key|device key|$BUNDLE_ID.owner-device" "login|Launch at login|$L/LaunchAgents/Baoboo.plist" "file|settings|$L/Application Support/$BUNDLE_ID" "file|settings|$L/Preferences/$BUNDLE_ID.plist" "file|settings|$L/Saved Application State/$BUNDLE_ID.savedState" "file|logs|$L/Logs/$BUNDLE_ID" "file|web data|$L/WebKit/$BUNDLE_ID" "file|web data|$L/Caches/$BUNDLE_ID" "file|web data|$L/HTTPStorages/$BUNDLE_ID" "file|web data|$L/HTTPStorages/$BUNDLE_ID.binarycookies" "file|web data|${TMPDIR:-/tmp}/$BUNDLE_ID"; }
uninstall() {
  BAD=""; bad() { BAD="${BAD:+$BAD, }$1"; }
  RES="$(mktemp "${TMPDIR:-/tmp}/baoboo-uninstall.XXXXXX")" || die "Baoboo couldn't make a temporary file. Check that your disk has free space, then run the removal command again."
  fail_exit() { say "Removal is incomplete. Baoboo kept its removal record. Check ${BAD:-the messages above}, then run the removal command again."; exit 1; }
  NO_REPORT="This copy of Baoboo couldn't report what was removed. Install the current version with the Terminal command from the Baoboo page, then run the removal command again."
  APP_BROKEN="The Baoboo app in Applications is incomplete. Move it to the Trash, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command again."; INCOMPLETE_APP=no; APP_UNSEEN="Baoboo couldn't check whether $REC_APP is still here. Check that you can open the folder it is in."
  FAIL=no; LOGIN_UNSURE=no; VERDICT=""; DATA=""
  prog() (APP_NODE="$P_NODE"; APP_MAIN="$P_MAIN"; export BAOBOO_UNINSTALL_RESULT="$RES"; run_verified_app "$@")
  sec() { "${BAOBOO_SECURITY:-/usr/bin/security}" "$1" -s "$2" -a session-token </dev/null >/dev/null 2>&1; }; perl_here() { /usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/perl "$@" 2>/dev/null; }; keychains_readable() { kc_list="$("${BAOBOO_SECURITY:-/usr/bin/security}" list-keychains </dev/null 2>/dev/null)" && printf '%s\n' "$kc_list" | perl_here -ne 'use filetest "access"; next unless /^\s*"(.*)"$/; if (@s = stat $1) { exit 2 if !$s[7] || !-r $1 } elsif ($!+0 != 2 && $!+0 != 20) { exit 2 }'; }
  left() { l_rc=0; case "$1" in key) sec find-generic-password "$2" || l_rc=$?; case "$l_rc:${3:-44}" in 0:*) ;; 44:0|44:44) l_rc=1; keychains_readable || l_rc=2 ;; *) l_rc=2 ;; esac ;; *) perl_here -e 'exit 0 if lstat $ARGV[0]; exit($!+0 == 2 || $!+0 == 20 ? 1 : 2)' "$2" || l_rc=$?; [ "$1:$l_rc" != login:1 ] || { l_out="$(/bin/launchctl print "gui/$(id -u)/${3:-Baoboo}" 2>&1)" && l_rc=2 || { printf '%s' "$l_out" | grep -qi "could not find service" || l_rc=2; }; } ;; esac; case "$l_rc" in 0) echo here ;; 1) echo gone ;; *) echo unknown ;; esac; }
  if [ -x "$P_NODE" ] && [ -f "$P_MAIN" ]; then
    trusted_app_code "$P_APP" || unverified_app "$P_APP"; UN_RC=0
    if [ "$DELETE" = yes ]; then if [ -t 0 ]; then IN=/dev/stdin; else IN=/dev/tty; fi; { : <"$IN"; } 2>/dev/null || IN=/dev/null
      prog uninstall --delete-keys <"$IN" || UN_RC=$?
    else prog uninstall </dev/null || UN_RC=$?; fi
    case "$UN_RC" in 0|3) ;; *) die "Baoboo couldn't finish removal. If Terminal showed an error, follow it. Run the removal command again." ;; esac
    VERDICT="$(sed -n 's/^verdict=//p' "$RES" | head -n 1)"; DATA="$(sed -n 's/^home=//p' "$RES" | head -n 1)"
    case "$VERDICT" in deleted|kept|declined|refused|incomplete) ;; *) die "$NO_REPORT" ;; esac
    [ "$UN_RC" = 0 ] || VERDICT=incomplete; if [ "$VERDICT" = refused ]; then say "Check which folder Baoboo uses. Then run the removal command again."; fi
    if [ "$DELETE" = yes ]; then [ "$VERDICT" = deleted ] || exit 1
    else case "$VERDICT" in kept|refused|deleted) ;; *) exit 1 ;; esac; fi
  else say "The installer couldn't find a working Baoboo copy in Applications or the Trash. It will try to stop Baoboo in the background. Its tools need two commands (below)."
    d_ours=no; if login_item; then d_ours=yes; drop_agent "$LOGIN_ITEM" com.heybaoboo.baoboo-daemon || true; fi
    PIDS="$(holder_pid)"; for p in $PIDS; do kill "$p" 2>/dev/null || true; done; for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do runner_up || break; sleep 1; done
    for d_wait in 1 1 0; do d_left="$(left login "$LOGIN_ITEM" com.heybaoboo.baoboo-daemon)"; [ "$d_left:$d_ours" = unknown:yes ] || break; sleep "$d_wait"; done; case "$d_left:$d_ours" in gone:yes) say "Removed its login item." ;; gone:no) ;; *) if [ "$d_ours" = yes ] || [ ! -r "$LOGIN_ITEM" ]; then LOGIN_UNSURE=yes; if [ "$(left file "$LOGIN_ITEM")" = gone ]; then say "Baoboo couldn't confirm that its login item is gone. Its file is not there, but macOS may still have it loaded. Restart this Mac, then run the removal command again."; else say "Baoboo couldn't confirm that its login item is gone. Check that you can open and change $LOGIN_ITEM, then run the removal command again."; fi; fi ;; esac
    if runner_up; then say "Baoboo may still run from the removed app. Open Activity Monitor and check which Baoboo process is still running before quitting it."
    elif [ -n "$PIDS" ]; then say "Stopped the background copy of Baoboo."; fi
    say "To remove Baoboo from the usual user settings of Claude Code and Codex, run:" "  claude mcp remove --scope user baoboo" "  codex mcp remove baoboo" "If you added it in a project or used a different settings folder, remove the baoboo entry there too."
    if [ "$DELETE" = yes ]; then
      if [ "$(left file "$REC_APP")" = unknown ]; then say "$APP_UNSEEN Then run the removal command again."; elif [ "$(left file "$APP")" != gone ]; then say "$APP_BROKEN"; else say "Baoboo couldn't find its removal program, so it did not remove its data or its Keychain sign-in. To delete them, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys."; fi; exit 1
    fi
  fi
  KEYCHAIN_STEP="Open Keychain Access and check for Baoboo's session-token item. If you can't check it, contact info@heybaoboo.com."; GONE=""
  if [ "$DELETE" = yes ] && [ "$FAIL" = no ]; then while IFS='|' read -r k what at; do [ "$k" != login ] || continue; k_del=0
      if [ "$k" = key ]; then sec delete-generic-password "$at" || k_del=$?; else [ "$(left "$k" "$at")" != gone ] || continue; rm -rf "$at" 2>/dev/null || true; fi
      case "$k:$(left "$k" "$at" "$k_del")" in key:gone) [ "$k_del" = 44 ] || case ", $GONE," in *", $what,"*) ;; *) GONE="${GONE:+$GONE, }$what" ;; esac ;; *:gone) case ", $GONE," in *", $what,"*) ;; *) GONE="${GONE:+$GONE, }$what" ;; esac ;;
        key:here) FAIL=yes; bad "the Keychain $what"; say "Baoboo couldn't remove the app's $what from your Keychain. In Keychain Access, search for $at and delete the item there." ;;
        key:*) FAIL=yes; bad "the Keychain $what"; say "Baoboo couldn't confirm whether its $what was removed from your Keychain. $KEYCHAIN_STEP" ;;
        *:unknown) FAIL=yes; bad "$at"; say "Baoboo couldn't check whether $at is still here. Check that you can open the folder it is in." ;;
        *) FAIL=yes; bad "$at"; say "Baoboo couldn't remove $at. Check that you can write to that folder." ;; esac; done <<EOF
$(app_writes)
EOF
    [ -z "$GONE" ] || say "Removed the app's $GONE."; [ "$FAIL" = no ] || fail_exit; fi
  if [ "$REC_CLI" = "yes" ] && command -v npm >/dev/null 2>&1; then if npm uninstall -g baoboo-cli >/dev/null 2>&1; then say "Removed the command-line program (npm package baoboo-cli)."; else FAIL=yes; bad "the npm package baoboo-cli"; tell "Baoboo couldn't remove the command-line program (npm package baoboo-cli). Run: npm uninstall -g baoboo-cli" >&2; fi; fi
  for l in "$LAUNCHER" "$SPARE_DIR/baoboo"; do if [ -f "$l" ] && [ ! -L "$l" ] && marked "$l"; then if rm -f "$l" && [ ! -e "$l" ]; then say "Removed the baoboo command."; else FAIL=yes; bad "$l"; fi; fi; done
  drop_app_login() {
    [ "$INPLACE" != yes ] || return 0; d_ours=no; if app_login_item; then d_ours=yes; drop_agent "$APP_LOGIN" Baoboo || true; fi
    case "$(left login "$APP_LOGIN"):$d_ours" in gone:yes) say "Removed the app's Launch at login." ;; gone:no) ;; *) if [ "$d_ours" = yes ] || [ ! -r "$APP_LOGIN" ]; then LOGIN_UNSURE=yes; say "Baoboo couldn't confirm that the app's Launch at login is gone. Open System Settings > General > Login Items. If Baoboo is listed there, remove it."; fi ;; esac; }; [ "$(left file "$REC_APP")" != gone ] || drop_app_login
  for f in "$ZDIR/.zshenv" "$ZDIR/.zprofile" "$ZDIR/.zshrc" "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile" "$HOME/.bashrc"; do drop_line "$f"; done
  rmdir "$BIN_DIR" "$HOME/.local" "$SPARE_DIR" 2>/dev/null || true
  [ "$FAIL" = no ] || fail_exit
  if [ "$(left file "$REC_APP")" = unknown ]; then FAIL=yes; bad "$REC_APP"; say "$APP_UNSEEN"
  elif [ "$INPLACE" = yes ]; then say "Left alone: $APP (it is in the shared Applications folder; to remove it, drag it to the Trash)."
  elif [ "$REC_APP" = "$APP" ] && [ ! -L "$APP" ] && [ -d "$APP" ] && [ "$(plist "$APP" CFBundleIdentifier)" = "$BUNDLE_ID" ] && [ -n "$REC_ID" ] && [ "$(app_id)" = "$REC_ID" ]; then if rm -rf "$APP" && [ "$(left file "$APP")" = gone ]; then say "Removed $APP"; drop_app_login
    else FAIL=yes; bad "$APP"; if [ -x "$APP_NODE" ] && [ -f "$APP_MAIN" ]; then tell "Baoboo couldn't remove $APP. Check that you can write to $APP_DIR, then run the removal command again." >&2; else INCOMPLETE_APP=yes; fi; fi
  elif [ "$REC_APP" = "$APP" ] && { [ -L "$APP" ] || { [ -e "$APP" ] && [ "$(plist "$APP" CFBundleIdentifier)" != "$BUNDLE_ID" ]; }; }; then say "Left alone: $APP (it no longer looks like Baoboo's app; to remove it, drag it to the Trash)."
  else say "Left alone: $APP (missing, or not the app this command installed)."; fi
  [ "$INCOMPLETE_APP" != yes ] || { say "$APP_BROKEN"; exit 1; }; [ "$FAIL" = no ] || fail_exit
  [ "$HOLD" != yes ] || trash_old; rm -f "$JOURNAL"; KEPT=""; KC=""; kept() { case ", $KEPT," in *", $1,"*) ;; *) KEPT="${KEPT:+$KEPT, }$1" ;; esac; }
  if [ "$DELETE" = no ]; then case "$VERDICT" in kept) kept "your data in $DATA" ;; refused) kept "your data folder" ;; '') kept "any data it saved on this Mac" ;; esac
    while IFS='|' read -r k what at; do [ "$k" != login ] || continue; case "$k:$(left "$k" "$at")" in key:here) kept "its $what in your Keychain" ;; key:unknown) KC="${KC:+$KC or }$what" ;; *:here) kept "the app's $what" ;; *:unknown) kept "the app's $what (Baoboo couldn't look at $at)" ;; esac; done <<EOF
$(app_writes)
EOF
    [ -z "$KEPT" ] || [ "$VERDICT" = refused ] || say "Baoboo kept $KEPT. To delete it later, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys."
    [ -z "$KC" ] || { kept "a Keychain item it could not check"; say "Baoboo couldn't check whether its Keychain $KC is still here. $KEYCHAIN_STEP"; }; fi
  [ -n "$KEPT" ] || [ "$LOGIN_UNSURE" = yes ] || rm -f "$RECORD" "$RECORD_DIR/install-macos.sh"
  rm -rf "$LOCK"; LOCKED=no; rmdir "$RECORD_DIR" 2>/dev/null || true
  [ "$LOGIN_UNSURE" = no ] || exit 1; exit 0
}
if [ "${1:-}" = "--uninstall" ]; then
  case "${2:-}" in --delete-keys) DELETE=yes ;; '') ;; *) die "unknown option: $2. Use --uninstall alone, or --uninstall --delete-keys." ;; esac
  REMOVE=yes; JOB=removal; PAIR_TOKEN=""; set --; no_record() { die "The removal record is missing. Email info@heybaoboo.com and we will help you remove the app and its local data."; }
  [ -f "$RECORD" ] || [ -f "$JOURNAL" ] || no_record
fi
case "$REMOVE:${BAOBOO_HOME:-$HOME/.baoboo}" in yes:*|"no:$HOME/.baoboo") ;; *) die "the Mac installer uses the default Baoboo data folder only. Nothing was changed. If you normally use a different folder, keep using its existing installation. Otherwise clear the custom data-folder setting in this Terminal before trying again." ;; esac
NO_CLI=no; C='[0123456789ABCDEFGHJKMNPQRSTVWXYZ]'; G="$C$C$C$C"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-cli) NO_CLI=yes ;;
    --pair) tell "This command is from an older Baoboo page, so nothing was installed. Copy it again from the Baoboo page and paste it here." >&2; exit 1 ;;
    *) die "unknown option: $1. Use no option, --no-cli, --uninstall or --uninstall --delete-keys." ;;
  esac; shift; done
case "$PAIR_TOKEN" in '') ;; PAIR-$G-$G-$G-$G-$G-$G-$C$C) QUIET=yes ;;
  ONE-$G-$G-$G-$G-$G-$G-$C$C) QUIET=yes; ONE=yes
    [ -n "${CLAUDE_CODE_SESSION_ID:-}" ] || { tell "This line is for Claude, so nothing was installed. Paste all of it into Claude Code in Terminal and Claude does the rest. To do it yourself instead, click Return to setup on the Baoboo page, then Copy, and paste that line here." >&2; exit 4; } ;;
  *) tell "This command looks cut off or changed, so nothing was installed. Copy it again from the Baoboo page and paste it here." >&2; exit 1 ;; esac
PROTO='=https'
can_download() {
case "$BASE" in https://*) ;;
  http://127.0.0.1:*|http://localhost:*) PROTO='=http' ;;
  *) die "the download address must start with https:// (or this copy carries none: use the install command the Baoboo web app shows (sign in at heybaoboo.com, open My AIs, choose Add your AI, then Claude Code on your computer)). Nothing was downloaded." ;; esac
case "$RELEASE_KEYS" in ''|@@*) die "this copy of the installer can't check Baoboo's signature, so nothing was downloaded. Copy the install command from the Baoboo page and paste it again." ;; esac
case "$MIN_VERSION" in [0-9]*.[0-9]*.[0-9]*) ;; *) die "this copy carries no release version. Nothing was downloaded. Copy the install command from the Baoboo page." ;; esac
MACOS_MIN=13; MACOS_NOW="$(sw_vers -productVersion 2>/dev/null || true)"; [ "${MACOS_NOW%%.*}" -ge "$MACOS_MIN" ] 2>/dev/null || die "Baoboo needs macOS $MACOS_MIN (Ventura) or newer.${MACOS_NOW:+ This Mac has macOS $MACOS_NOW.} Nothing was installed. Check your macOS version in About This Mac. If it is older, update it (System Settings > General > Software Update), or use Baoboo in your web browser at heybaoboo.com."
for t in curl shasum perl tar; do command -v "$t" >/dev/null 2>&1 || die "Terminal couldn't find $t. Try again in a new Terminal window. If it's still missing, use Baoboo in your browser at heybaoboo.com."; done
}
[ "$REMOVE" = yes ] || can_download
[ ! -L "$RECORD_DIR" ] || die "the folder $RECORD_DIR is a link (a shortcut to another folder), and this command doesn't write through links. Nothing was changed. Move that link away, then paste the command again."
mkdir -p "$RECORD_DIR"; LOCK="$RECORD_DIR/install.lock"; LOCKED=no
holder() { printf '%s %s' "$1" "$(ps -p "$1" -o lstart= 2>/dev/null)"; }; ME="$(holder $$)"
stale() { [ -d "$LOCK" ] || return 1; H="$(cat "$LOCK/holder" 2>/dev/null || true)"
  if [ -n "$H" ]; then [ "$H" != "$(holder "${H%% *}")" ]; else [ -n "$(find "$LOCK" -maxdepth 0 -mmin +1 2>/dev/null)" ]; fi; }
TMP=""; STAGE=""; HOLD=no; BACKUP=""; PREV_ID=""; NAMED=""
OLD_V=previous; HELD_STOPPED=no; trap 'trap "" INT TERM HUP; [ "$HOLD" != yes ] || [ "$NAMED" = "$BACKUP" ] || ! is_it "$BACKUP" "$PREV_ID" || kept_app >&3 || :; [ "$ONE" != yes ] || tell "BAOBOO_STEP install fail not_finished Baoboo is not connected yet. The lines above say what is missing: do it if you can, otherwise read it to the owner. Then run the same line again." >&2; [ -z "$TMP" ] || rm -rf "$TMP"; [ -z "${RES:-}" ] || rm -f "$RES"; [ "${PLANNED:-no}:$HOLD:${SWAPPED:-no}" != yes:no:no ] || rm -f "$JOURNAL"; [ -z "$STAGE" ] || [ "$HOLD:${BACKUP%/*}" = "yes:$STAGE" ] || rm -rf "$STAGE"; [ "$LOCKED" = no ] || [ "$(cat "$LOCK/holder" 2>/dev/null)" != "$ME" ] || rm -rf "$LOCK"' EXIT
swaphint() { if [ "$STOPPED" = yes ]; then tell "Baoboo was stopped for this update. Paste the verified install command from the Baoboo Add page to try again." >&2; fi; }
ino() { stat -f %i "$1" 2>/dev/null || true; }
lost_app() { _k=""; if [ -n "$2" ] && [ "$(ino "$1")" = "$2" ]; then _k="$1"; NAMED="$1"; fi; STAGE=""
  if [ -n "$_k" ]; then die "Baoboo couldn't restore your previous app. Keep $_k and contact info@heybaoboo.com."; fi; die "Baoboo couldn't confirm where your previous app is. Contact info@heybaoboo.com before retrying."
}
STOPPED=no; SWAPPED=no
exec 3>&2
interrupted() { [ "${SWAPPED:-no}" = yes ] || ! command -v swaphint >/dev/null 2>&1 || swaphint 2>&3; }
heed() { trap 'interrupted; exit 130' INT; trap 'interrupted; exit 143' TERM; trap 'interrupted; exit 129' HUP; }; heed
for try in 1 2 3; do
  mkdir "$LOCK" 2>/dev/null && { LOCKED=yes; printf '%s' "$ME" > "$LOCK/holder" || die "could not write in $RECORD_DIR. Nothing was changed. Check that this Mac has free space, then paste the command again."; break; }
  [ -z "$(find "$LOCK.takeover" -maxdepth 0 -mmin +1 2>/dev/null)" ] || rmdir "$LOCK.takeover" 2>/dev/null || true
  if [ "$try" != 3 ] && stale && mkdir "$LOCK.takeover" 2>/dev/null; then
    ! stale || { mv "$LOCK" "$LOCK.stale.$$" && rm -rf "$LOCK.stale.$$"; } || true; rmdir "$LOCK.takeover"; continue
  fi
  tell "Baoboo couldn't start this ${JOB:-install}. If another install is running, wait for it to finish. Otherwise check that you can write to $RECORD_DIR, then try again." >&2; exit 1
done
is_it() { [ -n "$2" ] && [ ! -L "$1" ] && [ "$(ino "$1")" = "$2" ]; }
put_back() { [ ! -e "$AT" ] && [ ! -L "$AT" ] && mv "$BACKUP" "$AT" 2>/dev/null && [ ! -e "$BACKUP" ] && is_it "$AT" "$PREV_ID" && note_id; }; kept_app() { NAMED="$BACKUP"; tell "Baoboo kept the previous app files at $BACKUP. Keep them until Baoboo starts again."; }
trash_old() { trap '' INT TERM HUP
  _t="$HOME/.Trash"; _d="$_t/Baoboo $OLD_V (replaced $(date +%Y%m%d-%H%M%S)-$$).app"; _to=""; [ "${AT##*/}" != Contents ] || _to=/Contents
  if [ ! -L "$_t" ] && mkdir -p "$_t" 2>/dev/null && [ ! -e "$_d" ] && { [ -z "$_to" ] || mkdir "$_d" 2>/dev/null; } && {
    if [ "$(stat -f %d "$_t")" = "$(stat -f %d "$BACKUP")" ]; then mv "$BACKUP" "$_d$_to"; else cp -pR "$BACKUP" "$_d$_to" && sync && mv "$BACKUP" "$BACKUP.done"; fi 2>/dev/null || [ ! -e "$BACKUP" ] || { rm -rf "$_d"; false; }; }; then
    HOLD=no; KEPT="$_d"; rm -rf "${BACKUP%/*}"; tell "Your previous Baoboo app is in the Trash: $_d. Open the Trash to get anything back."
  else KEPT="$BACKUP"; tell "Baoboo kept your previous app files at $BACKUP. Move them to the Trash once Baoboo works."; NAMED="$BACKUP"; fi; heed
}
app_id() { stat -f %i:%B "$APP" 2>/dev/null || true; }; save_record() { printf 'app=%s\nversion=%s\ncli=%s\nbase=%s\nid=%s\n' "$APP" "$1" "$2" "$BASE" "$(app_id)" > "$RECORD.new.$$" && mv -f "$RECORD.new.$$" "$RECORD" && [ -f "$RECORD" ]; }; note_id() { [ ! -f "$RECORD" ] || [ -L "$RECORD" ] || [ "$(sed -n 's/^app=//p' "$RECORD" | head -n 1)" != "$APP" ] || { sed "s/^id=.*/id=$(app_id)/" "$RECORD" > "$RECORD.new.$$" && mv -f "$RECORD.new.$$" "$RECORD"; } || true; }
plan_swap() { printf 'app=%s\nstage=%s\nold=%s\nnew=%s\nversion=%s\nstopped=%s\nhome=%s\n' "$APP" "$STAGE" "$PREV_ID" "$NEW_ID" "$OLD_V" "$STOPPED" "$(on_home_disk && echo yes || echo no)" > "$JOURNAL.new" && PLANNED=yes && mv -f "$JOURNAL.new" "$JOURNAL" && sync; }
planned() { sed -n "s/^$1=//p" "$JOURNAL" | head -n 1; }; on_home_disk() { [ "$(stat -f %d "$APP_DIR")" = "$(stat -f %d "$HOME")" ]; }; seen() { [ -d "$APP_DIR" ] && [ -x "$APP_DIR" ] && [ -d "$f_in" ] && [ -x "$f_in" ] && [ ! -L "$APP_DIR" ] && [ ! -L "$APP" ] && [ ! -L "$f_stage" ] || return 1; if [ -d "$f_stage" ]; then [ -x "$f_stage" ]; else is_it "$AT" "$NEW_ID" || is_it "$AT" "$PREV_ID" || { [ "$(planned home)" = yes ] && on_home_disk; }; fi; }
finish_swap() {
  rm -f "$JOURNAL.new"; [ -f "$JOURNAL" ] && [ ! -L "$JOURNAL" ] || return 0
  use_app "$(planned app)"; f_stage="$(planned stage)"; PREV_ID="$(planned old)"; NEW_ID="$(planned new)"
  case "$APP" in "$HOME/Applications/$APP_NAME") AT="$APP"; BACKUP="$f_stage/previous.app"; f_in="$APP_DIR" ;; "$SHARED") AT="$APP/Contents"; BACKUP="$f_stage/previous"; f_in="$APP_DIR"; [ "${f_stage%/*}" != "$HOME" ] || f_in="$HOME" ;; *) rm -f "$JOURNAL"; return 0 ;; esac
  case "${f_stage#"$f_in/.baoboo-install."}" in *[!A-Za-z0-9]*) rm -f "$JOURNAL"; return 0 ;; ??????) ;; *) rm -f "$JOURNAL"; return 0 ;; esac
  seen || die "Baoboo couldn't check whether $APP is still here. Check that you can open the folder it is in. Then run the same command again."
  REPAIRED=yes; f_no=0; ! is_it "$AT" "$NEW_ID" || trusted_app_code "$APP" || f_no=$?
  if [ "$f_no" = 1 ] && { [ -z "$PREV_ID" ] || is_it "$BACKUP" "$PREV_ID"; }; then rm -rf "$AT"; fi
  if is_it "$AT" "$NEW_ID"; then
    note_id; [ -e "$RECORD" ] || [ -L "$RECORD" ] || save_record "$(plist "$APP" CFBundleShortVersionString)" no || die "Baoboo couldn't finish the install that was cut short. Check that this Mac has free space, then paste the command again."
    if is_it "$BACKUP" "$PREV_ID"; then HOLD=yes; HELD_STOPPED="$(planned stopped)"; OLD_V="$(planned version)"; case "$OLD_V" in ''|*[!0-9.]*) OLD_V=previous ;; esac; fi
    if [ "$f_no" = 2 ]; then tell "This Mac took too long to check the new Baoboo app, so Baoboo doesn't know yet whether it is complete. Nothing was removed. If this command stops early, run it again in a minute."; return 0
    elif [ "$HOLD" = yes ]; then say "The last update wasn't finished. Baoboo is finishing it now."; return 0; elif [ "$f_no" = 0 ]; then say "The last install was cut short. Baoboo finished it."; fi
  elif is_it "$BACKUP" "$PREV_ID"; then
    if [ -d "${AT%/*}" ] && [ ! -e "$AT" ] && [ ! -L "$AT" ]; then put_back || lost_app "$BACKUP" "$PREV_ID"; say "The last update was cut short. Your previous app is back at $APP."
    else tell "Baoboo kept your previous app files at $BACKUP. Move them to the Trash once Baoboo works."; fi
  fi
  ! is_it "$AT" "$PREV_ID" || note_id; rm -f "$JOURNAL"; [ -e "$BACKUP" ] || rm -rf "$f_stage"
}
STAGED=.made-by-baoboo-install; sweep() { for f in "$HOME"/.baoboo-install.?????? "$HOME/Applications"/.baoboo-install.?????? "${SHARED%/*}"/.baoboo-install.??????; do [ -d "$f" ] && [ ! -L "$f" ] && [ ! -L "${f%/*}" ] && mine "$f" && [ -f "$f/$STAGED" ] && [ ! -L "$f/$STAGED" ] && [ ! -e "$f/previous" ] && [ ! -e "$f/previous.app" ] || continue; rm -rf "$f"; done; }; finish_swap; sweep; find_app
if [ "$REMOVE" = yes ]; then
  [ -f "$RECORD" ] || no_record
  REC_APP="$(sed -n 's/^app=//p' "$RECORD" | head -n 1)"; REC_CLI="$(sed -n 's/^cli=//p' "$RECORD" | head -n 1)"; REC_ID="$(sed -n 's/^id=//p' "$RECORD" | head -n 1)"
  if [ "$INPLACE" = unverified ] && { [ "$REC_APP" != "$APP" ] || [ ! -e "$APP" ]; }; then INPLACE=yes; use_app "$SHARED"; fi
  running && die "Baoboo is open. Quit it first (in Baoboo's menu bar menu, choose Quit Baoboo (leave background AIs running)), then run the removal command again. Nothing was removed."
  remove_with "$APP"
  if ! usable "$APP" && ! trash_copy && { [ -e "$APP" ] || [ -L "$APP" ]; } && ! trusted_app_code "$APP"; then
    developer_requirement >/dev/null || unverified_app "$APP"
    if [ "$TRUST" = unknown ]; then WHY_NOT="This Mac didn't finish checking the Baoboo app at $APP in time"; else WHY_NOT="The Baoboo app at $APP is damaged"; fi
    say "$WHY_NOT, so this command won't run it. It gets a fresh copy, checks it, and removes Baoboo with that one."
    RECOVER=yes; can_download; fi
  [ "$RECOVER" = yes ] || uninstall; fi
[ -z "$PAIR_TOKEN" ] || { printf 'Installing Baoboo (this can take a few minutes) ... '; OPEN=yes; }
T="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)" || T=""; [ -d "$T" ] || T="${TMPDIR:-/tmp}"; TMP="$(mktemp -d "${T%/}/baoboo-install.XXXXXXXX")" || die "could not make a temporary folder in $T. $(nothing installed). Check that this Mac has free space, then paste the command again."
fetch() { curl --proto "$PROTO" --proto-redir "$PROTO" --connect-timeout 30 --max-time "${BAOBOO_FETCH_MAX_SECONDS:-1200}" -fsSL --retry 2 "$BASE/$1" -o "$2"; }
get() {
  rc=0; fetch "$1" "$2" 2>"$TMP/curl.err" || rc=$?
  [ "$rc" -eq 0 ] || [ "$QUIET" = yes ] || cat "$TMP/curl.err" >&2
  [ "$rc" -ne 1 ] || unsafe "Baoboo couldn't download the installer files. $(nothing installed)."
  [ "$rc" -eq 0 ] || [ "$RECOVER" != yes ] || die "Baoboo couldn't download the fresh copy it needs for the removal. Check your internet connection and free space."
  [ "$rc" -eq 0 ] || [ "$QUIET" = no ] || { printf '\n%s\n%s\n' "Baoboo couldn't download the installer files. Check your internet connection. If Terminal couldn't write the file, check free space and access to the temporary folder. Then paste a fresh install command." "(For a helper: $3 $(cat "$TMP/curl.err"))" >&2; exit 1; }
  [ "$rc" -eq 0 ] || die "$3 Check your internet connection. If Terminal couldn't write the file, check free space and access to the temporary folder. Then paste a fresh install command."
}
hex() { od -An -tx1 | tr -d ' \n'; }; sha() { shasum -a 256 "$1" | awk '{print $1}'; }
say "Checking the newest Baoboo for Mac ..."
get SHA256SUMS "$TMP/SHA256SUMS" "Baoboo couldn't download the file list. $(nothing installed)."
get SHA256SUMS.sig "$TMP/SHA256SUMS.sig" "Baoboo couldn't download the file list's signature. $(nothing installed)."
MSG="$(printf 'baoboo-release-v1\n%s\n%s\n' "$SIGNED_NAME" "$(sha "$TMP/SHA256SUMS")" | hex)"
cat > "$TMP/verify.pl" <<'PERL'
use strict; use warnings; use Math::BigInt try => 'GMP'; use Digest::SHA qw(sha512);
my ($pkh, $sigh, $msgh) = map { my $l = <STDIN>; defined $l ? ($l =~ s/\s+//gr) : '' } 1 .. 3;
sub fail { exit 1 }
fail unless $pkh =~ /^[0-9a-f]{64}$/ && $sigh =~ /^[0-9a-f]{128}$/ && $msgh =~ /^(?:[0-9a-f]{2})*$/;
my ($pk, $sig, $msg) = map { pack 'H*', $_ } $pkh, $sigh, $msgh;
my $p = Math::BigInt->new(2)->bpow(255)->bsub(19);
my $L = Math::BigInt->new(2)->bpow(252)->badd(Math::BigInt->new('27742317777372353535851937790883648493'));
sub md { $_[0]->copy->bmod($p) }
sub inv { $_[0]->copy->bmodpow($p->copy->bsub(2), $p) }
my $d = md(Math::BigInt->new(-121665)->bmul(inv(Math::BigInt->new(121666))));
my $I = Math::BigInt->new(2)->bmodpow(scalar($p->copy->bsub(1)->bdiv(4)), $p);
sub lenum { Math::BigInt->from_hex(unpack 'H*', scalar reverse $_[0]) }
sub add { my ($P, $Q) = @_; # extended coordinates, unified formula (also doubles)
  my $A = md(($P->[1] - $P->[0]) * ($Q->[1] - $Q->[0])); my $B = md(($P->[1] + $P->[0]) * ($Q->[1] + $Q->[0]));
  my $C = md($P->[3] * 2 * $d * $Q->[3]); my $D = md($P->[2] * 2 * $Q->[2]);
  my ($E, $F, $G, $H) = ($B - $A, $D - $C, $D + $C, $B + $A);
  [md($E * $F), md($G * $H), md($F * $G), md($E * $H)] }
sub mul { my ($s, $P) = @_; my $Q = [map { Math::BigInt->new($_) } 0, 1, 1, 0];
  for my $bit (split //, substr($s->as_bin, 2)) { $Q = add($Q, $Q); $Q = add($Q, $P) if $bit } $Q }
sub decode { my @b = unpack 'C32', $_[0]; my $sign = $b[31] >> 7; $b[31] &= 0x7f; # undef: not a canonical curve point
  my $y = lenum(pack 'C32', @b); return undef if $y >= $p;
  my $u = md($y * $y - 1); my $v = md($d * $y * $y + 1);
  my $x = md($u * $v**3 * ($u * $v**7)->bmodpow(($p - 5) / 8, $p)); my $vx2 = md($v * $x * $x);
  if ($vx2 != md($u)) { return undef if $vx2 != md(-$u); $x = md($x * $I) }
  return undef if $x == 0 && $sign;
  $x = $p - $x if ($x->copy->band(1)) != $sign;
  [$x, $y, Math::BigInt->new(1), md($x * $y)] }
sub encode { my $P = shift; my $zi = inv($P->[2]); my $x = md($P->[0] * $zi); my $y = md($P->[1] * $zi);
  $y = $y + Math::BigInt->new(2)->bpow(255) if $x->copy->band(1); my $h = substr($y->as_hex, 2);
  scalar reverse pack 'H*', ('0' x (64 - length $h)) . $h }
my $Bp = decode(encode([Math::BigInt->new(0), md(Math::BigInt->new(4) * inv(Math::BigInt->new(5))), Math::BigInt->new(1), Math::BigInt->new(0)])) or fail;
my $A = decode($pk) or fail; decode(substr $sig, 0, 32) or fail;
my $S = lenum(substr $sig, 32); fail unless $S < $L; my $h = lenum(sha512(substr($sig, 0, 32) . $pk . $msg))->bmod($L);
my $nA = [md(-$A->[0]), $A->[1], $A->[2], md(-$A->[3])];
fail unless encode(add(mul($S, $Bp), mul($h, $nA))) eq substr($sig, 0, 32);
exit 0;
PERL
SIGNED=no; for k in $RELEASE_KEYS; do KH="$(printf '%s' "$k" | base64 -D 2>/dev/null | hex)"
  for s in $(grep -E '^[A-Za-z0-9+/]{86}==$' "$TMP/SHA256SUMS.sig" || true); do
    SH="$(printf '%s' "$s" | base64 -D 2>/dev/null | hex)"
    if printf '%s\n%s\n%s\n' "$KH" "$SH" "$MSG" | perl "$TMP/verify.pl"; then SIGNED=yes; break 2; fi
  done; done
[ "$SIGNED" = yes ] || unsafe "Baoboo couldn't verify the file list's signature. $(nothing installed)."
say "Signature ok."
grep -Evq '^([0-9a-f]{64}  [0-9]+\.[0-9]+\.[0-9]+/[A-Za-z0-9_-][A-Za-z0-9._-]*|minimum [0-9]+\.[0-9]+\.[0-9]+)$' "$TMP/SHA256SUMS" && unsafe_dl "the file list has a line this installer does not understand. $(nothing installed)."
case "$(uname -m)" in arm64) ARCHES="arm64 universal" ;; x86_64) ARCHES="x64 universal" ;; *) die "this Mac's processor ($(uname -m)) is not supported. $(nothing installed). Use Baoboo in your web browser at heybaoboo.com." ;; esac
ENTRY=""; for a in $ARCHES; do ENTRY="$(grep -E "  [0-9.]+/Baoboo-[0-9.]+-mac-$a\.app\.tar\.gz\$" "$TMP/SHA256SUMS" | head -n 1 || true)"; [ -z "$ENTRY" ] || break; done
[ -n "$ENTRY" ] || die "this release doesn't have a download for your Mac ($(uname -m)). $(nothing installed). Use Baoboo at heybaoboo.com for now."
FILE="${ENTRY#*  }"; WANT="${ENTRY%%  *}"; VERSION="${FILE%%/*}"
[ "$FILE" = "$VERSION/Baoboo-$VERSION-mac-${a}.app.tar.gz" ] || unsafe_dl "the file list names a mismatched version. $(nothing installed)."
if [ "$RECOVER" = no ]; then
case "$INPLACE" in unverified) unverified_app "$SHARED" ;; other|odd) die "This installer couldn't update Baoboo at $SHARED. It left the app in place. Ask whoever manages this Mac for help, or email info@heybaoboo.com." ;; esac
refuse_app() { too_slow "$APP"; [ ! -L "$APP_DIR" ] || die "$APP_DIR is a link, and this command doesn't write through links. $(nothing replaced). Move that link away, then paste the command again."
  ! own_plain_app_for_recovery "$APP" || die "Baoboo couldn't verify the app at $APP. $(nothing replaced). In Baoboo's menu choose Quit Baoboo and take my AIs offline, move that Baoboo.app to the Trash, then paste the command again."
  die "Baoboo couldn't verify the app at $APP. $(nothing replaced). Check that folder and ask whoever manages this Mac for help before moving anything."; }
[ ! -L "$APP_DIR" ] && [ ! -L "$APP" ] || refuse_app
mkdir -p "$APP_DIR"; fi
HAVE=""; OLD_ONLINE=no; APP_ID=""; RERUN=no
verified_app() {
  TRUST=no; [ ! -L "$APP_DIR" ] && [ -d "$1" ] && [ ! -L "$1" ] && mine "$1" && [ ! -L "$RECORD" ] &&
    { [ "$INPLACE" = yes ] || [ "$(sed -n 's/^app=//p' "$RECORD")" = "$APP" ]; } &&
    links="$(find "$1" -type l -print)" && [ -z "$links" ] && [ -f "$1/Contents/Info.plist" ] && [ "$(plist "$1" CFBundleIdentifier)" = "$BUNDLE_ID" ] &&
    trusted_app_code "$1"
}
if [ "$RECOVER" = no ] && [ -e "$APP" ]; then
  [ "$INPLACE" = yes ] || [ -f "$RECORD" ] || die "$APP exists, but this installer cannot find its removal record. Move it away, then run this again. $(nothing changed)."
  APP_ID="$(ino "$APP")"; [ -n "$APP_ID" ] && verified_app "$APP" || refuse_app
  HAVE="$(plist "$APP" CFBundleShortVersionString)"; printf '%s\n' "$HAVE" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || refuse_app
fi
[ ! -L "$RECORD" ] && [ ! -L "$RECORD_DIR" ] || die "$RECORD (or its folder) is a link, and this command doesn't write through links. $(nothing changed). Move that link away, then paste the command again."
FLOOR="$MIN_VERSION"; REC_VERSION=""; [ ! -f "$RECORD" ] || REC_VERSION="$(sed -n 's/^version=\([0-9]*\.[0-9]*\.[0-9]*\)$/\1/p' "$RECORD" | head -n 1)"
for f in "$(sed -n 's/^minimum //p' "$TMP/SHA256SUMS" | head -n 1)" "$REC_VERSION" "$HAVE"; do [ -z "$f" ] || ! newer_or_same "$FLOOR" "$f" || FLOOR="$f"; done
newer_or_same "$FLOOR" "$VERSION" || die "the Baoboo on offer is older than this installer allows. $(nothing changed). Copy the latest install command from the Baoboo page."
if [ -n "$HAVE" ] && [ "$HAVE" = "$VERSION" ] && { [ ! -x "$APP_NODE" ] || [ ! -f "$APP_MAIN" ]; }; then
  die "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Then run the install command again."
elif [ -n "$HAVE" ] && [ "$HAVE" = "$VERSION" ]; then
  say "This version of Baoboo is already installed in $APP_DIR."; RERUN=yes; if [ "$HOLD" = yes ] && [ "$HELD_STOPPED" != yes ]; then RERUN=no; ! login_item || OLD_ONLINE=yes; fi
else running && die "Baoboo is open. Quit it first (in Baoboo's menu bar menu, choose Quit Baoboo (leave background AIs running)), then run the install command again. $(nothing changed)."
  say "Downloading Baoboo for this Mac ($a) ..."
  get "$FILE" "$TMP/app.tar.gz" "Baoboo couldn't download the app. $(nothing installed)."
  [ "$(sha "$TMP/app.tar.gz")" = "$WANT" ] || unsafe_dl "the app download does not match the signed file list. $(nothing installed)."
  say "Download checked."
  tar -tzf "$TMP/app.tar.gz" > "$TMP/names" || unsafe_dl "could not read the app archive. $(nothing installed)."
  grep -Ev '^Baoboo\.app(/|$)' "$TMP/names" | grep -q . && unsafe_dl "the app archive holds files outside Baoboo.app. $(nothing installed)."
  grep -Eq '(^|/)\.\.(/|$)' "$TMP/names" && unsafe_dl "the app archive has a file path that leaves the app folder. $(nothing installed)."
  tar -tvzf "$TMP/app.tar.gz" | grep -Ev '^[d-]' | grep -q . && unsafe_dl "the app archive holds links or special files. $(nothing installed)."
  if [ "$RECOVER" = yes ]; then STAGE="$TMP/stage"; mkdir "$STAGE"; else STAGE="$(mktemp -d "$APP_DIR/.baoboo-install.XXXXXX" 2>/dev/null)" || { STAGE=""; [ "$INPLACE" != yes ] || [ "$(stat -f %d "$HOME")" != "$(stat -f %d "$APP")" ] || STAGE="$(mktemp -d "$HOME/.baoboo-install.XXXXXX")" || STAGE=""; }
    [ -n "$STAGE" ] || { m=""; [ "$INPLACE" != yes ] || m=" Or drag Baoboo to the Trash first: the command then installs it in your own Applications folder."; die "could not prepare the app in $APP_DIR. $(nothing changed). Check that you can write to that folder and that its disk has free space, then paste the command again.$m"; }; touch "$STAGE/$STAGED" || true; fi
  tar -xzf "$TMP/app.tar.gz" -C "$STAGE" || die "could not unpack the app. $(nothing installed). Check that this Mac has free space, then paste the command again."
  find "$STAGE" -name "$(printf '*[\001-\037\177]*')" | grep -q . && unsafe_dl "the app archive has a file name with a hidden control character. $(nothing installed)."
  [ "$(plist "$STAGE/Baoboo.app" CFBundleIdentifier)" = "$BUNDLE_ID" ] && [ "$(plist "$STAGE/Baoboo.app" CFBundleShortVersionString)" = "$VERSION" ] \
    || unsafe_dl "the unpacked app is not Baoboo $VERSION. $(nothing installed)."
  ! developer_requirement >/dev/null || trusted_app_code "$STAGE/Baoboo.app" || { too_slow "" "$(nothing installed)"; unsafe_dl "the app does not match this release's Developer ID. $(nothing installed)."; }
  STAGED_CONTENTS="$(ino "$STAGE/Baoboo.app/Contents")"; [ -n "$STAGED_CONTENTS" ] || unsafe_dl "the verified app could not be identified. $(nothing installed)."
  OLD_ONLINE=no; ! login_item || OLD_ONLINE=yes
  probe="$STAGE/Baoboo.app/Contents"; entry="$probe/Resources/sidecar/main.mjs"
  [ -f "$entry" ] && /usr/bin/env $(clean_env) -u BAOBOO_BIN -u BAOBOO_LAUNCHER BAOBOO_ENTRY="$entry" perl -e 'alarm 15; exec @ARGV or exit 1' "$probe/MacOS/baoboo-node" "$entry" --version </dev/null >"$TMP/probe.out" 2>&1 ||
    die "This Mac couldn't start the new Baoboo. $(nothing changed). If macOS says it blocked Baoboo, stop. Copy the install command again from the Baoboo page. If it still fails, email info@heybaoboo.com."
  if [ "$RECOVER" = yes ]; then RECOVER=done; remove_with "$STAGE/Baoboo.app"; uninstall; fi
  unchanged() { [ ! -L "$APP_DIR" ] && [ ! -L "$APP" ] && { if [ -n "$APP_ID" ]; then [ "$(ino "$APP")" = "$APP_ID" ] && verified_app "$APP"; else [ ! -e "$APP" ]; fi; }; }
  unchanged || refuse_app
  if [ "$HOLD" = yes ] && { { [ "$AT" != "$APP" ] && [ "$AT" != "$APP/Contents" ]; } || (VERSION="$HAVE"; wait_verified_ready once) 2>/dev/null; }; then trash_old; HOLD=no; rm -f "$JOURNAL"; fi
  if [ -e "$APP" ] && [ -x "$APP_NODE" ] && [ -f "$APP_MAIN" ] && runner_up; then
    [ "$OPEN" = no ] || { printf '\n'; OPEN=no; }; STOPPED=yes
    say "Baoboo is giving active answers time to finish before the update (this can take a few minutes) ..."
    app_program run --stop </dev/null >"$TMP/stop.out" 2>&1 || { [ ! -s "$TMP/stop.out" ] || cat "$TMP/stop.out" >&2; stop_unconfirmed; }
    for _ in 1 2 3 4 5 6 7 8 9 10; do runner_up || break; sleep 1; done; ! runner_up || stop_unconfirmed
  fi
  unchanged || { swaphint; refuse_app; }
  trap '' INT TERM HUP
  if [ "$HOLD" = yes ]; then
    rm -rf "$AT"; put_back || lost_app "$BACKUP" "$PREV_ID"; HOLD=no; rm -rf "${BACKUP%/*}"; HAVE="$OLD_V"; APP_ID="$(ino "$APP")"; fi
  AT="$APP"; SRC="$STAGE/Baoboo.app"; PREV_ID="$APP_ID"; OLD_V="${HAVE:-previous}"
  BACKUP="$STAGE/previous.app"
  if [ "$INPLACE" = yes ]; then AT="$APP/Contents"; SRC="$SRC/Contents"; BACKUP="$STAGE/previous"; PREV_ID="$(ino "$AT")"; [ -n "$PREV_ID" ] || { swaphint; die "Baoboo couldn't read the app at $APP, so the new app was not installed. Check that folder, then paste the command again."; }; fi
  NEW_ID="$(ino "$SRC")"; [ -n "$NEW_ID" ] || { swaphint; die "Baoboo couldn't check the new app, so it was not installed. Paste the command again."; }
  plan_swap || { swaphint; die "Baoboo couldn't write down the update before starting it, so the new app was not installed. Check that this Mac has free space, then paste the command again."; }
  if [ -n "$PREV_ID" ]; then
    HOLD=yes; mv "$AT" "$BACKUP" 2>/dev/null || {
      ! is_it "$AT" "$PREV_ID" || [ -e "$BACKUP" ] || HOLD=no
      swaphint; die "Baoboo couldn't move the app's files. Check that you can write to $APP_DIR, then try again. If macOS still won't let Terminal update Baoboo in Applications, ask whoever manages this Mac for help. Still stuck? Email info@heybaoboo.com."; }
    is_it "$BACKUP" "$PREV_ID" && { [ "$INPLACE" = yes ] || verified_app "$BACKUP" || [ "$TRUST" = unknown ]; } || lost_app "$BACKUP" "$PREV_ID"
  fi
  mv "$SRC" "$AT" || {
    if is_it "$AT" "$NEW_ID"; then rm -rf "$AT" 2>/dev/null; fi
    [ -n "$PREV_ID" ] || { swaphint; die "Baoboo couldn't move the app into place. Paste the command again."; }
    if put_back && [ -x "$APP_NODE" ] && [ -f "$APP_MAIN" ]; then HOLD=no; swaphint; die "Baoboo couldn't put the update in place. Your previous app is back at $APP. Paste the command again."; fi
    lost_app "$BACKUP" "$PREV_ID"; }
  if ! is_it "$AT" "$NEW_ID"; then
    [ -z "$PREV_ID" ] || lost_app "$BACKUP" "$PREV_ID"
    swaphint; die "Baoboo couldn't confirm the new app at $APP. Check that folder, then paste the command again."
  fi
  SWAPPED=yes; VERIFIED_NEW_CONTENTS="$STAGED_CONTENTS"; app_executable_here || unverified_app "$APP"
  heed
  say "Installed the Baoboo app in $APP${HAVE:+ (updated)}."
fi
DATA="$HOME/.baoboo"; LEGACY=no; MIG_RC=0; OLD_SVC=no; DONE02=no; UNRECORDED=no
[ -x "$APP_NODE" ] && grep -q '"from": *"0\.2\.x"' "$DATA/data-version.json" 2>/dev/null && grep -q '"state": *"complete"' "$DATA/data-version.json" && DONE02=yes
stop_old_item() {
  [ -f "$LOGIN_ITEM" ] && [ ! -L "$LOGIN_ITEM" ] && ! login_item && grep -qF "<string>com.heybaoboo.baoboo-daemon</string>" "$LOGIN_ITEM" && grep -qF "$1" "$LOGIN_ITEM" || return 0
  OLD_SVC=yes; launchctl bootout "gui/$(id -u)/com.heybaoboo.baoboo-daemon" >/dev/null 2>&1 || true
  PRINT_OUT="$(launchctl print "gui/$(id -u)/com.heybaoboo.baoboo-daemon" 2>&1)" && PRINT_RC=0 || PRINT_RC=$?
  if [ "$PRINT_RC" != 0 ] && printf '%s' "$PRINT_OUT" | grep -qi "could not find service"; then say "Stopped the earlier Baoboo."; else stop_unconfirmed "the earlier copy"; fi; }
if [ -x "$APP_NODE" ] && [ ! -f "$DATA/data-version.json" ] && { [ -f "$DATA/config.yaml" ] || [ -n "$(ls -A "$DATA/agents" 2>/dev/null)" ]; }; then
  LEGACY=yes; UNRECORDED=yes; [ "$OPEN" = no ] || { printf '\n'; OPEN=no; }; say "Found Baoboo data from an earlier version. Updating it ..."
  stop_old_item "<string>com.heybaoboo.baoboo-daemon</string>"
  BAOBOO_INSTALLER_MIGRATION=1 app_program migrate --stop-earlier </dev/null >"$TMP/migrate.out" 2>&1 || MIG_RC=$?
  case "$MIG_RC" in 3|10) ;; *) cat "$TMP/migrate.out" ;; esac; ! grep -Fxq 'Stopped the earlier version of Baoboo that was running.' "$TMP/migrate.out" || STOPPED=yes
else
  [ "$DONE02" != yes ] || stop_old_item "/node_modules/baoboo-cli/"
  if [ -f "$DATA/data-version.json" ] && perl -MJSON::PP -0777 -e 'exit !((decode_json(<>)->{format} // 0) == 2)' "$DATA/data-version.json" 2>/dev/null; then
    LEGACY=yes; BAOBOO_INSTALLER_MIGRATION=1 app_program migrate </dev/null >"$TMP/migrate.out" 2>&1 || MIG_RC=$?; case "$MIG_RC" in 3|10) ;; *) cat "$TMP/migrate.out" ;; esac
  fi
fi
[ "$LEGACY$RERUN" = nono ] || ! login_item || OLD_ONLINE=yes
READY=6; MODE=pairing; TRIED=no; PAIR=no; SVC=-; SVC_DETAIL=""; R_REASON=-; R_VERSION=-; R_RESTORE=-; R_DETAIL=""; [ -z "$PAIR_TOKEN" ] || PAIR=yes
if [ "$MIG_RC" = 0 ]; then READY=0; MANAGED=no; [ "$OLD_ONLINE$OLD_SVC" = nono ] || MANAGED=yes
  if [ ! -x "$APP_NODE" ] || [ ! -f "$APP_MAIN" ]; then READY=5; else wait_verified_ready once || READY=$?; fi
  if [ -f "$DATA/service-choice.json" ] && [ ! -L "$DATA/service-choice.json" ] && perl -MJSON::PP -0777 -e 'my $state = decode_json(<>); exit !(ref($state) eq "HASH" && ($state->{choice} // "") eq "off")' "$DATA/service-choice.json" 2>/dev/null; then MODE=service; SVC=declined; [ "$NO_CLI:$PAIR:$MANAGED" != yes:no:no ] || MODE=install-only
  elif [ "$MANAGED" = yes ] || [ "$RERUN:$READY:$PAIR:$NO_CLI" = yes:1:no:no ]; then MODE=service
    if [ "$READY" = 1 ]; then svc_rc=0; app_program service install --report </dev/null >"$TMP/svc.out" 2>"$TMP/svc.out.err" || svc_rc=$?
      svc=0; readiness_record "$TMP/svc.out" baoboo-service-v1 "$svc_rc" || svc=$?; case "$svc" in
        0) TRIED=yes; READY=0; wait_verified_ready || READY=$?; [ "$READY" != 0 ] || say "Baoboo loaded its background job." ;;
        7) READY=7 ;; *) TRIED=failed; SVC="$R_REASON"; [ "$svc" != 125 ] || SVC=unknown; if [ "$SVC" = failed ]; then SVC_DETAIL="$(LC_ALL=C awk 'NR==1 && length($0)<=300 && /^Details: [[:print:]]+$/ { d=$0 } END { if (NR==1) print d }' "$TMP/svc.out.err")"; fi; READY=0; wait_verified_ready once || READY=$? ;; esac; fi
  elif [ "${STOPPED:-no}" = yes ]; then MODE=manual; TRIED=stopped
  elif [ "$READY" = 2 ]; then MODE=manual
  elif [ "$LEGACY$PAIR" = yesno ]; then MODE=migration
  elif [ "$NO_CLI$PAIR" = yesno ]; then MODE=install-only; fi; fi; [ "$LEGACY$PAIR$READY" != yesno0 ] || MODE=migration
keep_previous() { trash_old; }
if [ "${HOLD:-no}" = yes ]; then
  [ "$(ino "$BACKUP")" = "$PREV_ID" ] || lost_app "$BACKUP" "$PREV_ID"
  if [ "$READY" = 0 ] || { [ "$MODE" = pairing ] && [ "$READY" = 1 ] && [ "${STOPPED:-no}${HELD_STOPPED:-no}" = nono ]; }; then keep_previous; else KEPT="$BACKUP"; kept_app; fi
fi
OLDCLI="$(command -v baoboo 2>/dev/null || true)"; OLDPKG="$(realpath "$OLDCLI" 2>/dev/null || true)"; OLDPKG="${OLDPKG%/node_modules/baoboo-cli/*}"
CLI=no; [ ! -f "$RECORD" ] || CLI="$(sed -n 's/^cli=//p' "$RECORD" | head -n 1)"
LAUNCHER_ADDED=no; BCMD=""
verified_followup() { tell "To continue later, use the verified install command from the Baoboo Add page. If this app could not be verified, contact info@heybaoboo.com."; }
[ "$NO_CLI" = yes ] || developer_requirement >/dev/null || say "This release doesn't name a Developer ID that Baoboo can check again later, so it did not add a Terminal command."
if [ "$NO_CLI" = no ] && [ -x "$APP_NODE" ] && [ -f "$APP_MAIN" ] && developer_requirement >/dev/null; then
  OWN_PLACE=yes; foreign() { { [ -e "$LAUNCHER" ] || [ -L "$LAUNCHER" ]; } && ! marked "$LAUNCHER"; }
  if foreign; then say "Left alone: $LAUNCHER is not Baoboo's. The installer will try to add the baoboo command in $SPARE_DIR."; OWN_PLACE=no; BIN_DIR="$SPARE_DIR"; LAUNCHER="$SPARE_DIR/baoboo"; fi
  WROTE=yes; mkdir -p "$BIN_DIR" 2>/dev/null || WROTE=no
  if foreign; then WROTE=no; SPARE_FOREIGN=yes; say "Left alone: $LAUNCHER is not Baoboo's either."; fi
  { printf '#!/bin/sh\n%s\nAPP=%s\nLAUNCHER=%s\nREQUIREMENT=%s\n' "$MARK" "$(quoted "$APP")" "$(quoted "$LAUNCHER")" "$(quoted "$(developer_requirement)")"
    cat <<'LAUNCHER_END'
NODE="$APP/Contents/MacOS/baoboo-node"; MAIN="$APP/Contents/Resources/sidecar/main.mjs"
[ -L "$APP" ] || { [ -x "$NODE" ] && [ -f "$MAIN" ]; } || { echo "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Sign in at heybaoboo.com and run the Mac install command shown there." >&2; exit 127; }
[ ! -L "$APP" ] && /usr/bin/codesign --verify --deep --strict -R "$REQUIREMENT" "$APP" >/dev/null 2>&1 ||
  { printf '%s\n' "Baoboo couldn't verify this app's Developer ID. It was not opened. Sign in at heybaoboo.com and use the Mac install command shown on the Baoboo Add page." >&2; exit 127; }
exec /usr/bin/env $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/-u \1/p') -u BAOBOO_BIN BAOBOO_ENTRY="$MAIN" BAOBOO_LAUNCHER="$LAUNCHER" "$NODE" "$MAIN" "$@"
LAUNCHER_END
  } 2>/dev/null > "$LAUNCHER.new.$$" && [ "$WROTE" = yes ] && chmod 755 "$LAUNCHER.new.$$" && mv -f "$LAUNCHER.new.$$" "$LAUNCHER" || WROTE=no
  if [ "$WROTE" = yes ]; then say "Added the baoboo command ($LAUNCHER). It uses Node.js from the app."
    FIRST="$(command -v baoboo 2>/dev/null || true)"
    OURS=no; for f in "$ZDIR/.zshenv" "$ZDIR/.zprofile" "$ZDIR/.zshrc" "$(bash_login_file)" "$HOME/.bashrc"; do ! grep -qxF "$PATH_LINE" "$f" 2>/dev/null || OURS=yes; done
    case ":$PATH:" in *":$BIN_DIR:"*) [ "$OURS" = yes ] || [ "$FIRST" != "$LAUNCHER" ] || OWN_PLACE=already ;; esac
    if [ "$OWN_PLACE" = yes ]; then ADDED=no
      case "$(basename "${SHELL:-/bin/zsh}")" in
        zsh) drop_line "$ZDIR/.zshenv"; add_line "$ZDIR/.zprofile" && add_line "$ZDIR/.zshrc" && ADDED=yes ;;
        bash) add_line "$(bash_login_file)" && add_line "$HOME/.bashrc" && ADDED=yes ;;
      esac
      [ "$ADDED" = yes ] || { IN_FULL=yes; WHAT="line to your shell's settings file"; case "$(basename "${SHELL:-/bin/zsh}")" in sh|ksh|*ash|*zsh|fish) HAND="export PATH=\"$BIN_DIR:\$PATH\"" ;; csh|tcsh) HAND="setenv PATH \"$BIN_DIR:\$PATH\"" ;; *) WHAT="folder to your shell's PATH"; HAND="$BIN_DIR" ;; esac; say "To use the baoboo command in new terminals, add this $WHAT:" "  $HAND"; }
      if [ "$ADDED" != yes ]; then case "$(basename "${SHELL:-/bin/zsh}")" in zsh) PFILE="$(lacks_line "$ZDIR/.zprofile" "$ZDIR/.zshrc")" ;; bash) PFILE="$(lacks_line "$(bash_login_file)" "$HOME/.bashrc")" ;; sh|dash|ksh) PFILE="$(lacks_line "$HOME/.profile")" ;; *) PFILE="" ;; esac
        if [ -w "$PFILE" ] || { [ -n "$PFILE" ] && [ ! -e "$PFILE" ] && [ -w "$(dirname "$PFILE")" ]; }; then EASY="The easy way: when"; [ "$QUIET" = no ] || EASY=When; tell "$EASY this has finished, paste this command to make baoboo work in new terminals. It adds one line to the file $PFILE (once, even if you paste it twice):" "  grep -qxF '$PATH_LINE' $(quoted "$PFILE") 2>/dev/null || printf '\\n%s\\n' '$PATH_LINE' >> $(quoted "$PFILE")"; fi; fi
    fi
    LAUNCHER_ADDED=yes; BCMD="$(quoted "$LAUNCHER")"; if [ "$FIRST" = "$LAUNCHER" ]; then BCMD=baoboo
    elif [ -n "$FIRST" ] || [ "$OWN_PLACE" = no ] || [ "$IN_FULL" = yes ]; then PATH_NOTE="When Baoboo asks you to type a baoboo command in Terminal, type $(quoted "$LAUNCHER") in place of baoboo (another program here is called baoboo, or Terminal can't find it). For example: $(quoted "$LAUNCHER") doctor"
    else PATH_NOTE="When Baoboo asks you to type a baoboo command, do it in a new Terminal window (press Command-N): this window doesn't know the command yet."; fi
  else
    rm -f "$LAUNCHER.new.$$" 2>/dev/null || true; [ "${SPARE_FOREIGN:-no}" = yes ] || say "Couldn't add the Terminal command. Open Baoboo from $APP_DIR."
  fi
fi
[ "$READY:$LAUNCHER_ADDED" != 0:yes ] || { { [ "$UNRECORDED$MIG_RC" = yes0 ] || [ "$DONE02$MIG_RC" = yes0 ]; } && [ -n "$OLDCLI" ] && [ "$OLDPKG" != "$(realpath "$OLDCLI" 2>/dev/null)" ] && grep -q '"version": *"0\.2\.' "$OLDPKG/node_modules/baoboo-cli/package.json" 2>/dev/null \
  && npm uninstall -g --prefix "${OLDPKG%/lib}" baoboo-cli >/dev/null 2>&1 && say "Removed the earlier baoboo command ($OLDCLI)."; hash -r 2>/dev/null || true; }
[ ! -L "$RECORD_DIR" ] || die "the folder $RECORD_DIR is a link. The app is installed, but Baoboo couldn't note it there. Move that link away, then paste the command again."
RECORD_SAVED=no; RESULT="Baoboo is installed, but its removal record couldn't be saved. Email info@heybaoboo.com before removing it, so nothing is left behind."
if save_record "$VERSION" "$CLI"; then
  [ "$HOLD" = yes ] || rm -f "$JOURNAL"; RECORD_SAVED=yes; RESULT="The app is installed."
  if [ "$READY" = 0 ]; then RESULT="done."; say ""; say "Done. The Baoboo app is in $APP_DIR. To update later, use the install command from the Baoboo page.${KEPT:+ Your previous app: $KEPT}"; fi
else say "$RESULT"; fi
if [ "$RECORD_SAVED" = yes ]; then
  if [ -f "$0" ] && [ "$(basename "$0")" = install-macos.sh ] && { [ "$(cd "$(dirname "$0")" && pwd)/install-macos.sh" = "$RECORD_DIR/install-macos.sh" ] || { cp "$0" "$RECORD_DIR/install-macos.sh.new.$$" && mv -f "$RECORD_DIR/install-macos.sh.new.$$" "$RECORD_DIR/install-macos.sh"; }; }; then say "To remove what this command added, run:" "  sh $(quoted "$RECORD_DIR/install-macos.sh") --uninstall"; else say "Baoboo could not save the removal helper. Use the verified command on the Baoboo Add page to reinstall the helper before removing Baoboo."; fi
fi
[ "$OPEN" = no ] || { tell "$RESULT"; OPEN=no; }; [ -z "$PATH_NOTE" ] || [ "$ONE" = yes ] || printf '%s\n' "$PATH_NOTE"
case "$MIG_RC" in 3|10) if [ -n "$BCMD" ]; then emit_guard "$(cat "$TMP/migrate.out")" "$BCMD" >&2; else verified_followup >&2; fi; exit "$MIG_RC" ;; esac
HANDOFF=no; [ -t 0 ] && IN=/dev/stdin || IN=/dev/tty
if { [ "$LAUNCHER_ADDED$PAIR" != nono ] || { [ "$NO_CLI" = no ] && [ -n "$VERIFIED_NEW_CONTENTS" ]; }; } && [ "$LEGACY$PAIR" != yesno ] && [ -t 1 ] && { : <"$IN"; } 2>/dev/null; then HANDOFF=yes; fi
install_next "$READY" "$MODE" "$PAIR" "$TRIED" "$R_REASON" "$SVC" "$R_VERSION" "$R_RESTORE" "$HANDOFF"; case "$ONE$MIG_RC$READY" in yes00|yes01) NEXT_SETUP=yes ;; esac
render_verified_next() {
  if [ -n "$BCMD" ] || [ "$NEXT_ACTION" = page ]; then render_install_next "$BCMD" "$1" "$2"
  elif [ "$NEXT_ACTION" = guard ]; then verified_followup >&2; return 7
  elif [ "$NEXT_ACTION" = none ] && developer_requirement >/dev/null; then say "$2"
  else [ -z "$NEXT_NOTE" ] || tell "$NEXT_NOTE"; verified_followup; fi
}
OPEN_IT="Open Baoboo from $APP_DIR (or Spotlight)"
if [ "$TRIED:$PAIR:$NEXT_ACTION" = stopped:no:run ]; then NEXT_ACTION=none; OPEN_IT="Your AIs paused for the update. $OPEN_IT to wake them up"; fi
if [ "$NEXT_SETUP" = no ]; then render_verified_next mac "$OPEN_IT." || exit $?; exit "$MIG_RC"; fi
say ""; say "Checking Baoboo setup on this Mac ..."; export BAOBOO_INSTALLER_SETUP=1; rc=0
if [ "$ONE" = yes ]; then tell "BAOBOO_STEP install ok installed Baoboo is installed on this Mac."; (BAOBOO_PAIR_TOKEN="$PAIR_TOKEN"; export BAOBOO_PAIR_TOKEN; app_program setup --agent --token-from-env </dev/null) || rc=$?; case "$rc" in 0|4) ONE=done ;; esac; exit "$rc"; fi
if [ -n "${PAIR_TOKEN:-}" ]; then (BAOBOO_PAIR_TOKEN="$PAIR_TOKEN"; export BAOBOO_PAIR_TOKEN; app_program setup --token-from-env <"$IN") || rc=$?
else app_program setup <"$IN" || rc=$?; fi
case "$rc" in 0|3|4) ;; *) install_next 9 pairing "$PAIR" no handoff_failed - - - no; render_verified_next crash "" ;; esac; exit "$rc"
