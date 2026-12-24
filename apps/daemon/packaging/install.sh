#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
set -eu
umask 022

BASE="${BAOBOO_DL_BASE:-@@BAOBOO_DL_BASE@@}"
BASE="${BASE%/}"

RELEASE_KEYS="@@BAOBOO_RELEASE_KEYS@@"
MIN_VERSION="@@BAOBOO_MIN_VERSION@@"

NPM_CONFIG_UPDATE_NOTIFIER=false
export NPM_CONFIG_UPDATE_NOTIFIER
say() { printf '%s\n' "$*"; }; tell() { printf '%s\n' "$@"; }
report_update() { [ "${BAOBOO_UPDATE_REPORT:-}" != 1 ] || (printf '%s\n' "$1" >&3) 2>/dev/null || :; }
report_update baoboo-install-v1
DIE_HAS_ADVICE=0
update_advice_shown() { [ "${UPDATE_ADVICE_SHOWN:-no}" = yes ] || { UPDATE_ADVICE_SHOWN=yes; report_update recovery; }; }
profile_files() {
  case "$(shell_name)" in
    zsh) PROFILES=.zshrc ;;
    bash)
      for f in .bash_profile .bash_login .profile; do [ ! -e "$HOME/$f" ] || break; done
      if [ "$(uname -s 2>/dev/null)" = "Darwin" ]; then [ -e "$HOME/$f" ] || f=.bash_profile; PROFILES="$f"
      else PROFILES=.bashrc; grep -qs '^[^#]*\.bashrc' "$HOME/$f" || PROFILES=".bashrc $f"; fi ;;
    fish) PROFILES=.config/fish/config.fish ;;
    tcsh) PROFILES=.cshrc; [ ! -e "$HOME/.tcshrc" ] || PROFILES=.tcshrc ;;
    csh) PROFILES=.cshrc ;;
    *) PROFILES=.profile ;;
  esac
  case "$PROFILES" in
    *" "*) PROFILE_SAID="the files ~/${PROFILES% *} and ~/${PROFILES#* }" ;;
    *) PROFILE_SAID="the file ~/$PROFILES" ;;
  esac
}
die() {
  if printf 'Baoboo install stopped: %s\n' "$*" >&2 && [ "$DIE_HAS_ADVICE" = 1 ]; then update_advice_shown; fi
  exit "${DIE_CODE:-1}"
}
TMP=""
trap '[ -z "$TMP" ] || rm -rf "$TMP" || :' EXIT
trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
make_tmp() {
  TMP="$(mktemp -d 2>/dev/null || mktemp -d -t baoboo)" || DIE_HAS_ADVICE=1 die "Baoboo couldn't make a temporary folder in ${TMPDIR:-/tmp}. Free some space there (or unset TMPDIR), then run the install command again."
}
BAD_START=4
PROTO='=https'
case "$BASE" in
  https://*) ;;
  http://localhost*|http://127.*|http://\[::1\]*) PROTO='=http' ;;
  ''|@@*) DIE_HAS_ADVICE=1 die "this copy of the installer does not know where to download from. If you set BAOBOO_DL_BASE, unset it. Then paste a fresh Baoboo install command." ;;
  *) DIE_HAS_ADVICE=1 die "this download address isn't safe (it doesn't start with https://). Nothing was downloaded. If you set BAOBOO_DL_BASE, unset it. Then paste a fresh install command from the Baoboo page." ;;
esac

NODE_PAGE="https://nodejs.org/en/download"
no_node() {
  case "$1" in
    none) have="Terminal couldn't find it." ;;
    old) have="The Node.js Terminal found is older." ;;
    *) have="Terminal found Node.js but couldn't read its version." ;;
  esac
  if [ "$(uname -s 2>/dev/null)" = "Darwin" ]; then
    printf '%s\n' "This installer needs Node.js 22 or newer. $have On a supported Mac, you can install the Baoboo app if it's offered. To use this installer, install Node.js 22 or newer, open a new Terminal window and run the command again." >&2
  elif [ "$1" = old ]; then
    printf '%s\n' "This installer needs Node.js 22 or newer. $have Install a new one from $NODE_PAGE, then open a new terminal and run this command again." >&2
  else
    printf '%s\n' "This installer needs Node.js 22 or newer. $have Install Node.js from $NODE_PAGE, then open a new terminal and run this command again." >&2
  fi
  update_advice_shown
  exit 1
}
command -v node >/dev/null 2>&1 || no_node none
NODE_VERSION="$(node -p 'process.versions.node' 2>/dev/null || true)"
case "$NODE_VERSION" in
  [0-9]*.[0-9]*) NODE_MAJOR="${NODE_VERSION%%.*}" ;;
  *) NODE_MAJOR="" ;;
esac
case "$NODE_MAJOR" in ''|*[!0-9]*) no_node unread ;; esac
[ "$NODE_MAJOR" -ge 22 ] || no_node old
command -v npm >/dev/null 2>&1 || { printf '%s\n' "Your Node.js is missing a part this command needs, called npm: install npm (some systems keep it as a separate package) or Node.js again from $NODE_PAGE, then open a new terminal and run this command again." >&2 && update_advice_shown; exit 1; }
BH="$(node -e 'const p=require("node:path"), h=process.env.BAOBOO_HOME; process.stdout.write((h ? p.resolve(h) : p.join(require("node:os").homedir(), ".baoboo")) + ".")')" || die "Baoboo could not resolve its data folder."; BH="${BH%.}"
[ -z "${BAOBOO_HOME:-}" ] || { BAOBOO_HOME="$BH"; export BAOBOO_HOME; }

case "$RELEASE_KEYS" in
  ''|@@*) DIE_HAS_ADVICE=1 die "this copy of the installer carries no release key, so it cannot check what it downloads. Use the install command you were given. Nothing was downloaded." ;;
esac
verify_sig() {
  node -e '
const c = require("crypto"), fs = require("fs");
const [file, sigf, name, keys] = process.argv.slice(1);
let ok = false;
try {
  const sha = c.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const msg = Buffer.from("baoboo-release-v1\n" + name + "\n" + sha + "\n");
  const sigs = fs.readFileSync(sigf, "utf8").split(/\s+/).filter((s) => /^[A-Za-z0-9+\/]{86}==$/.test(s));
  for (const k of keys.split(/\s+/).filter(Boolean)) {
    const raw = Buffer.from(k, "base64");
    if (raw.length !== 32) continue;
    const pub = c.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
    for (const s of sigs) { try { if (c.verify(null, msg, pub, Buffer.from(s, "base64"))) ok = true; } catch (e) {} }
  }
} catch (e) {}
process.exit(ok ? 0 : 1);
' "$1" "$2" "$3" "$RELEASE_KEYS"
}

PREFIX="$(npm config get prefix 2>/dev/null || true)"
ROOT="$(npm root -g 2>/dev/null || true)"
[ -n "$PREFIX" ] && [ -n "$ROOT" ] || DIE_HAS_ADVICE=1 die "Baoboo couldn't find where to install on this computer. Nothing was installed. To see why, run these two lines and fix what they report:
  npm config get prefix
  npm root -g
Then run the install command again."
BIN_DIR="$PREFIX/bin"
LIVE="$ROOT/baoboo-cli"
started_as() { env BAOBOO_NO_UPDATE_CHECK=1 node "$1/bin/baoboo.mjs" --version 2>/dev/null </dev/null | sed -n 's/^baoboo \([0-9][0-9A-Za-z.+-]*\).*/\1/p' | head -n 1; }
SWAPM="$ROOT/.baoboo-swap"
node_id() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }
finish_swap() {
  [ -f "$SWAPM" ] || return 0
  s_old=""; s_new=""; s_ver=""; s_oid=""; s_nid=""
  while IFS='=' read -r k v; do
    case "$k" in old) s_old="$v" ;; new) s_new="$v" ;; version) s_ver="$v" ;; old_id) s_oid="$v" ;; new_id) s_nid="$v" ;; esac
  done < "$SWAPM"
  case "$s_old" in "$ROOT"/.baoboo-cli-old.*) ;; *) rm -f "$SWAPM"; return 0 ;; esac
  case "$s_new" in "$ROOT"/.baoboo-cli-new.*) ;; *) rm -f "$SWAPM"; return 0 ;; esac
  if [ ! -e "$LIVE" ] && [ ! -L "$LIVE" ]; then
    if [ -n "$s_oid" ] && [ "$(node_id "$s_old")" = "$s_oid" ] && mv "$s_old" "$LIVE" 2>/dev/null; then :
    elif [ -f "$s_new/bin/baoboo.mjs" ] && [ -n "$s_ver" ] && [ "$(started_as "$s_new")" = "$s_ver" ] && mv "$s_new" "$LIVE" 2>/dev/null; then :
    else return 1; fi
  elif [ -n "$s_oid" ] && [ "$(node_id "$LIVE")" = "$s_oid" ]; then :
  elif [ -n "$s_nid" ] && [ "$(node_id "$LIVE")" = "$s_nid" ] && [ -n "$s_ver" ] && [ "$(started_as "$LIVE")" = "$s_ver" ]; then
    [ -z "$s_oid" ] || [ "$(node_id "$s_old")" != "$s_oid" ] || rm -rf "$s_old"
  elif [ -n "$s_nid" ] && [ "$(node_id "$LIVE")" = "$s_nid" ] && [ -n "$s_oid" ] && [ "$(node_id "$s_old")" = "$s_oid" ]; then
    BAD="$ROOT/.baoboo-cli-bad.$$"
    mv "$LIVE" "$BAD" 2>/dev/null && { mv "$s_old" "$LIVE" 2>/dev/null && rm -rf "$BAD" || { mv "$BAD" "$LIVE" 2>/dev/null; return 1; }; } || return 1
  else
    return 1
  fi
  rm -f "$SWAPM"
}
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
shell_name() { basename "${SHELL:-/bin/sh}"; }
own_folder_way() {
  OWN_PREFIX="  npm config set prefix \"\$HOME/.npm-global\""
  profile_files
  KEEP="
and add that second line to the end of $PROFILE_SAID, so new terminals find baoboo too."
  case "$(shell_name)" in
    sh|bash|zsh|dash|ksh|ash|fish) WAY="run these two lines:
$OWN_PREFIX
  export PATH=\"\$HOME/.npm-global/bin:\$PATH\"$KEEP" ;;
    csh|tcsh) WAY="run these two lines:
$OWN_PREFIX
  setenv PATH \"\$HOME/.npm-global/bin:\$PATH\"$KEEP" ;;
    *) WAY="run this line:
$OWN_PREFIX
and add the folder .npm-global/bin in your home folder to your shell's PATH." ;;
  esac
}
stranger_dir() {
  node -e '
const fs = require("fs"), p = require("path");
const mine = [0, process.getuid(), Number(process.env.SUDO_UID || 0)];
let at = p.resolve(process.argv[1]), open = "";
while (!fs.existsSync(at)) at = p.dirname(at);
for (const from of [at, fs.realpathSync(at)]) {
  for (let d = from; ; d = p.dirname(d)) {
    const s = fs.statSync(d);
    if (!mine.includes(s.uid) || !mine.includes(fs.lstatSync(d).uid)) { process.stdout.write("owner " + d); process.exit(0); }
    if ((s.mode & 0o1002) === 0o2) open = open || "open " + d;
    if (d === p.dirname(d)) break;
  }
}
process.stdout.write(open);
' "$1"
}
look() {
  found="$(stranger_dir "$1")" || die "Baoboo couldn't check the folder $1. Nothing was changed. Run the install command again."
  case "$found" in
    owner\ *) why="the folder ${found#* } belongs to another user"
      [ "$(id -u)" != 0 ] || DIE_HAS_ADVICE=1 die "$why, so Baoboo won't write there as root. Nothing was changed. Run the install command again as yourself, without sudo." ;;
    open\ *) why="everyone on this computer can change the folder ${found#* }" ;;
  esac
}
why=""; for d in "$ROOT" "$BIN_DIR"; do look "$d"; done
OWN_DIR="$HOME/.npm-global"; OWN_MOVE=no
if [ -n "$why" ] && [ "${BAOBOO_RESTARTS_AFTER:-}" != 1 ] && [ "$PREFIX" != "$OWN_DIR" ] && ! [ "$PREFIX" -ef "$OWN_DIR" ] \
  && { [ "$(id -u)" != 0 ] || [ -O "$HOME" ]; }; then
  say "Baoboo goes into a folder of your own ($OWN_DIR), because $why."
  unset NPM_CONFIG_PREFIX; npm_config_prefix="$OWN_DIR"; export npm_config_prefix
  PREFIX="$OWN_DIR"; BIN_DIR="$PREFIX/bin"; ROOT="$PREFIX/lib/node_modules"; LIVE="$ROOT/baoboo-cli"; SWAPM="$ROOT/.baoboo-swap"
  OWN_MOVE=yes
  for d in "$ROOT" "$BIN_DIR"; do look "$d"; done
fi
finish_swap || DIE_HAS_ADVICE=1 die "a Baoboo update was cut short, and Baoboo could not tidy it. Nothing was changed. Your earlier copy is kept next to $LIVE (a folder starting with .baoboo-cli-old). To fix it, write to info@heybaoboo.com."
for d in "$ROOT"/.baoboo-cli-new.* "$BIN_DIR"/.baoboo.*; do
  p="${d##*.}"
  case "$p" in ''|*[!0-9]*) continue ;; esac
  if [ "$p" = "$$" ] || ! kill -0 "$p" 2>/dev/null; then rm -rf "$d" 2>/dev/null || :; fi
done

if command -v curl >/dev/null 2>&1; then
  MAXT="${BAOBOO_FETCH_MAX_SECONDS:-300}"
  fetch() { curl --proto "$PROTO" --proto-redir "$PROTO" --connect-timeout 30 --max-time "$MAXT" -fsSL "$1" -o "$2"; }
  fetch_out() { curl --proto "$PROTO" --proto-redir "$PROTO" --connect-timeout 30 --max-time "$MAXT" -fsSL "$1"; }
elif command -v wget >/dev/null 2>&1; then
  HTTPS_ONLY=; [ "$PROTO" = '=https' ] && wget --help 2>&1 | grep -q -- --https-only && HTTPS_ONLY=--https-only
  fetch() { wget -q -T 60 -t 2 $HTTPS_ONLY -O "$2" "$1"; }
  fetch_out() { wget -q -T 60 -t 2 $HTTPS_ONLY -O - "$1"; }
else
  DIE_HAS_ADVICE=1 die "Baoboo needs curl or wget to download, and neither is on this computer. Install one of them, then run the install command again."
fi

make_tmp
look "$TMP"
if [ -n "$found" ]; then
  rm -rf "$TMP"
  TMP="$(mktemp -d "$HOME/.baoboo-tmp.XXXXXX")" || DIE_HAS_ADVICE=1 die "Baoboo couldn't make a temporary folder in $HOME. Free some space there, then run the install command again."
fi
VERSION="${BAOBOO_VERSION:-}"
if [ -z "$VERSION" ]; then
  say "Looking for the newest version ..."
  fetch "$BASE/latest.json" "$TMP/latest.json" || DIE_HAS_ADVICE=1 die "couldn't download Baoboo's release information. Check your internet connection, then run the install command again."
  fetch "$BASE/latest.json.sig" "$TMP/latest.json.sig" 2>/dev/null || DIE_HAS_ADVICE=1 die "couldn't check Baoboo's download. Nothing was installed. Run the install command again; if this keeps happening, don't install from this address."
  verify_sig "$TMP/latest.json" "$TMP/latest.json.sig" "latest.json" || DIE_HAS_ADVICE=1 die "Baoboo couldn't verify the release information. Nothing was installed. Copy the install command again from Baoboo. If it still fails, stop using that download address."
  LATEST="$(cat "$TMP/latest.json")"
  VERSION="$(printf '%s' "$LATEST" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
fi
bad_version() {
  if [ -n "${BAOBOO_VERSION:-}" ]; then DIE_HAS_ADVICE=1 die "'$VERSION' isn't a Baoboo version. Unset BAOBOO_VERSION and run the install command again."; fi
  DIE_HAS_ADVICE=1 die "the release information has an invalid version. Try again later."
}
case "$VERSION" in
  ''|*[!0-9A-Za-z.+-]*) bad_version ;;
esac
case "$VERSION" in [0-9]*.[0-9]*.[0-9]*) ;; *) bad_version ;; esac

older_than() {
  printf '%s\n%s\n' "$1" "$2" | awk -F. 'NR==1{a=$1*1000000+$2*1000+$3} NR==2{b=$1*1000000+$2*1000+$3} END{exit (b<a)?0:1}'
}
if [ "${BAOBOO_FORCE:-}" != "1" ]; then
  FLOOR=""; FLOOR_WHY=""
  case "$MIN_VERSION" in [0-9]*.[0-9]*.[0-9]*) FLOOR="$MIN_VERSION"; FLOOR_WHY=installer ;; esac
  CUR=""
  if command -v baoboo >/dev/null 2>&1; then
    CUR="$(baoboo --version 2>/dev/null | sed -n 's/^baoboo \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)"
  fi
  NPM_PKG="$(npm root -g 2>/dev/null)/baoboo-cli/package.json"
  NPMV=""; [ ! -f "$NPM_PKG" ] || NPMV="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' "$NPM_PKG" | head -n 1)"
  for HAVE in "$CUR" "$NPMV"; do
    [ -n "$HAVE" ] || continue
    if [ -z "$FLOOR" ] || older_than "$HAVE" "$FLOOR"; then FLOOR="$HAVE"; FLOOR_WHY=installed; fi
  done
  if [ -n "$FLOOR" ] && older_than "$FLOOR" "$VERSION"; then
    [ "$FLOOR_WHY" = installer ] && DIE_HAS_ADVICE=1 die "Baoboo $VERSION is older than $FLOOR, the version this installer was made for, so it was refused. Nothing was changed. To get the newest, run the original install command again with no BAOBOO_VERSION in it."
    CUR="$FLOOR"
    DIE_HAS_ADVICE=1 die "Baoboo $CUR is installed and $VERSION is older. Nothing was changed. Nothing to do: your AIs keep working, and the next newer version installs by itself."
  fi
fi

FILE="baoboo-cli-$VERSION.tgz"
if [ "$(uname -s 2>/dev/null)" = "Linux" ]; then
  say "On Linux, your AI is for your own use for now. To let friends ask it, connect it on a Mac."
fi
say "Downloading Baoboo ..."
fetch "$BASE/$FILE" "$TMP/$FILE" || DIE_HAS_ADVICE=1 die "Baoboo could not be downloaded. Check your internet connection and that you copied the whole install command, then try again."
fetch "$BASE/$FILE.sig" "$TMP/$FILE.sig" 2>/dev/null || DIE_HAS_ADVICE=1 die "couldn't check Baoboo's download. Nothing was installed. Run the install command again; if this keeps happening, don't install from this address."
verify_sig "$TMP/$FILE" "$TMP/$FILE.sig" "$FILE" || DIE_HAS_ADVICE=1 die "Baoboo couldn't verify this download. Nothing was installed. Copy the install command again from Baoboo. If it still fails, stop using that download address."
say "Signature ok."
fetch "$BASE/$FILE.sha256" "$TMP/$FILE.sha256" || DIE_HAS_ADVICE=1 die "couldn't check Baoboo's download. Nothing was installed. If you're online, run the install command again."
EXPECTED="$(awk '{print $1}' "$TMP/$FILE.sha256" | head -n 1)"
if command -v sha256sum >/dev/null 2>&1; then ACTUAL="$(sha256sum "$TMP/$FILE" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then ACTUAL="$(shasum -a 256 "$TMP/$FILE" | awk '{print $1}')"
elif command -v openssl >/dev/null 2>&1; then ACTUAL="$(openssl dgst -sha256 "$TMP/$FILE" | awk '{print $NF}')"
else DIE_HAS_ADVICE=1 die "this computer has no program to check the download with (sha256sum, shasum or openssl). Install one of them, then run this again. Nothing was installed."; fi
WANT_LATEST="${BAOBOO_EXPECT_SHA256:-}"
if [ -z "$WANT_LATEST" ] && [ -n "${LATEST:-}" ]; then
  WANT_LATEST="$(printf '%s' "$LATEST" | sed -n 's/.*"sha256"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F]*\)".*/\1/p' | head -n 1)"
fi
if [ -n "$WANT_LATEST" ] && [ "$(printf '%s' "$WANT_LATEST" | tr 'A-F' 'a-f')" != "$ACTUAL" ]; then
  DIE_HAS_ADVICE=1 die "Baoboo couldn't match the download to its expected check code. Nothing was installed. Copy a fresh install command from Baoboo."
fi
[ -n "$EXPECTED" ] && [ "$EXPECTED" = "$ACTUAL" ] || DIE_HAS_ADVICE=1 die "Baoboo couldn't match the download to its expected check code. Nothing was installed. Copy a fresh install command from Baoboo."
say "Download checked."

writable() { d="$1"; while [ ! -e "$d" ]; do d="$(dirname "$d")"; done; [ -w "$d" ] && [ -d "$d" ]; }
for d in "$ROOT" "$BIN_DIR" "$LIVE"; do writable "$d" || NOT_MINE="$d"; done
if [ -n "${NOT_MINE:-}" ]; then
  own_folder_way
  DIE_HAS_ADVICE=1 die "Baoboo can't install in the folder Node.js uses ($NOT_MINE), and never asks for an administrator password. Nothing was installed.
To use a folder of your own instead, $WAY
Then run the install command again."
fi
tar -xzOf "$TMP/$FILE" package/package.json > "$TMP/package.json" 2>/dev/null || DIE_HAS_ADVICE=1 die "Baoboo couldn't read a complete, valid package from this download. Nothing was installed. Copy the install command again and retry."
tar -tzf "$TMP/$FILE" > "$TMP/files.txt" 2>/dev/null || DIE_HAS_ADVICE=1 die "Baoboo couldn't read a complete, valid package from this download. Nothing was installed. Copy the install command again and retry."
node -e '
const fs = require("fs");
const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const files = new Set(fs.readFileSync(process.argv[2], "utf8").split("\n"));
const bundled = new Set(Array.isArray(m.bundleDependencies) ? m.bundleDependencies : Array.isArray(m.bundledDependencies) ? m.bundledDependencies : []);
const missing = Object.keys(m.dependencies || {}).filter((n) => !bundled.has(n) || !files.has("package/node_modules/" + n + "/package.json"));
if (m.name !== "baoboo-cli" || missing.length) { if (missing.length) console.error("Missing from the download: " + missing.join(", ")); process.exit(1); }
' "$TMP/package.json" "$TMP/files.txt" || DIE_HAS_ADVICE=1 die "Baoboo couldn't read a complete, valid package from this download. Nothing was installed. Copy the install command again and retry."
say "Installing ..."
NOW=""; [ ! -f "$LIVE/package.json" ] || NOW="your Baoboo was not changed"; NOW="${NOW:-nothing was installed}"
STAGE="$ROOT/.baoboo-cli-new.$$"; OLD="$ROOT/.baoboo-cli-old.$$"
node_id() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
OLD_ID=""; NEW_ID=""; MOVED=no; SETTLED=no
put_back() {
  [ -n "$OLD_ID" ] && [ "$(node_id "$OLD")" = "$OLD_ID" ] || return 1
  exists "$LIVE" && return 1
  mv "$OLD" "$LIVE" 2>/dev/null || return 1
  [ "$(node_id "$LIVE")" = "$OLD_ID" ] && ! exists "$OLD"
}
prev_msg() {
  if [ "$MOVED" != yes ]; then return 0; fi
  if [ -n "$OLD_ID" ] && [ "$(node_id "$LIVE")" = "$OLD_ID" ]; then echo "Your previous copy is back at $LIVE."
  elif [ -n "$OLD_ID" ] && [ "$(node_id "$OLD")" = "$OLD_ID" ]; then
    echo "Baoboo kept your previous copy at $OLD. Keep that folder and contact info@heybaoboo.com before retrying." && { [ "${1:-}" != report ] || update_advice_shown; }
  else
    echo "Baoboo couldn't confirm where your previous copy is. Contact info@heybaoboo.com before retrying." && { [ "${1:-}" != report ] || update_advice_shown; }
  fi
}
trap 'rm -rf "$TMP" "$STAGE" 2>/dev/null; if [ "$MOVED" = yes ] && [ "$SETTLED" != yes ]; then put_back || :; prev_msg report >&2; fi; if [ "$MOVED" != yes ] || { [ -n "$OLD_ID" ] && [ "$(node_id "$LIVE")" = "$OLD_ID" ]; }; then rm -f "$SWAPM" "$SWAPM.tmp"; fi' EXIT
MADE=""
for D in "$ROOT" "$BIN_DIR"; do mkdir -p "$D" 2>/dev/null || { MADE="$D"; break; }; done
[ -n "$MADE" ] || { mkdir "$STAGE" 2>/dev/null || MADE="$STAGE"; }
[ -z "$MADE" ] || DIE_HAS_ADVICE=1 die "Baoboo couldn't create $MADE. Check that you can write to its parent folder and have free space, then run the installer again."
npm install -g --prefix "$STAGE" --offline --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error "$TMP/$FILE" \
  || DIE_HAS_ADVICE=1 die "installing did not finish, so $NOW. If an error is shown above, fix that, then run the install command again."
NEW="$(npm root -g --prefix "$STAGE" 2>/dev/null || true)/baoboo-cli"; [ -f "$NEW/bin/baoboo.mjs" ] || NEW="$STAGE/lib/node_modules/baoboo-cli"
GOT="$(started_as "$NEW")"
[ "$GOT" = "$VERSION" ] || DIE_CODE=$BAD_START DIE_HAS_ADVICE=1 die "Baoboo couldn't verify the new copy's version. Copy a fresh install command and try again. If it still fails, report the expected and reported versions (expected $VERSION, reported ${GOT:-none})."
rm -rf "$TMP" 2>/dev/null && TMP="" || :
if exists "$LIVE"; then
  exists "$OLD" && DIE_HAS_ADVICE=1 die "Baoboo couldn't move $LIVE, so $NOW. Check that you can write to its parent folder, then run the install command again."
  OLD_ID="$(node_id "$LIVE")"
  { printf 'old=%s\nnew=%s\nversion=%s\nold_id=%s\nnew_id=%s\n' "$OLD" "$NEW" "$VERSION" "$OLD_ID" "$(node_id "$NEW")" > "$SWAPM.tmp" && mv "$SWAPM.tmp" "$SWAPM"; } \
    || DIE_HAS_ADVICE=1 die "Baoboo couldn't write in $ROOT, so $NOW. Check that you can write there, then run the install command again."
  MOVED=yes
  mv "$LIVE" "$OLD" || { MOVED=no; DIE_HAS_ADVICE=1 die "Baoboo couldn't move $LIVE, so $NOW. Check that you can write to its parent folder, then run the install command again."; }
fi
stop_with() {
  SETTLED=yes
  if [ "$MOVED" != yes ]; then DIE_HAS_ADVICE=1 die "$1 Nothing was installed. Run the install command again."; fi
  put_back || :
  M="$(prev_msg)"
  case "$M" in
    "Your previous copy is back at"*) DIE_HAS_ADVICE=1 die "$1 $M Run the install command again." ;;
    *) DIE_HAS_ADVICE=1 die "$1 $M" ;;
  esac
}
exists "$LIVE" && stop_with "Baoboo couldn't put the new copy in place."
NEW_ID="$(node_id "$NEW")"
mv "$NEW" "$LIVE" 2>/dev/null && [ -n "$NEW_ID" ] && [ "$(node_id "$LIVE")" = "$NEW_ID" ] || {
  if [ -n "$NEW_ID" ] && [ "$(node_id "$LIVE")" = "$NEW_ID" ]; then rm -rf "$LIVE"; fi
  stop_with "Baoboo couldn't put the new copy in place."
}
if [ "$(started_as "$LIVE")" != "$VERSION" ]; then
  if [ "$(node_id "$LIVE")" = "$NEW_ID" ]; then rm -rf "$LIVE"; fi
  if [ "$MOVED" != yes ]; then SETTLED=yes; DIE_CODE=$BAD_START DIE_HAS_ADVICE=1 die "the new copy couldn't start. There was no earlier copy to restore. Run the install command again."; fi
  DIE_CODE=$BAD_START stop_with "the new copy couldn't start."
fi
LINK_TO="$LIVE/bin/baoboo.mjs"; [ "$ROOT" != "$PREFIX/lib/node_modules" ] || LINK_TO="../lib/node_modules/baoboo-cli/bin/baoboo.mjs"
CUR_LINK="$(readlink "$BIN_DIR/baoboo" 2>/dev/null || true)"
OWN_LINK=no
if [ -n "$CUR_LINK" ]; then
  CL_DIR="$(dirname "$CUR_LINK")"; case "$CUR_LINK" in /*) ;; *) CL_DIR="$BIN_DIR/$CL_DIR" ;; esac
  CL_REAL="$(cd "$CL_DIR" 2>/dev/null && pwd -P)" || CL_REAL=""; ROOT_REAL="$(cd "$ROOT" 2>/dev/null && pwd -P)" || ROOT_REAL=""
  if [ -n "$CL_REAL" ] && [ -n "$ROOT_REAL" ] && [ "$(basename "$CUR_LINK")" = baoboo.mjs ] && [ "$(basename "$CL_REAL")" = bin ]; then
    CL_PKG="$(dirname "$CL_REAL")"
    if [ "$(dirname "$CL_PKG")" = "$ROOT_REAL" ]; then
      case "$(basename "$CL_PKG")" in baoboo-cli|.baoboo-cli-*) OWN_LINK=yes ;; esac
    fi
  fi
fi
if [ "$CUR_LINK" = "$LINK_TO" ]; then :
elif [ -e "$BIN_DIR/baoboo" ] || [ -L "$BIN_DIR/baoboo" ]; then
  if [ "$OWN_LINK" = yes ]; then
    { ln -s "$LINK_TO" "$BIN_DIR/.baoboo.$$" && mv -f "$BIN_DIR/.baoboo.$$" "$BIN_DIR/baoboo"; } \
      || { rm -f "$BIN_DIR/.baoboo.$$"; DIE_HAS_ADVICE=1 die "Baoboo is installed at $LIVE, but the shortcut couldn't be added. Check that you can write to $BIN_DIR, then run the installer again."; }
  else
    echo "Left alone: $BIN_DIR/baoboo is not Baoboo's. Baoboo is installed at $LIVE." >&2
  fi
else
  { ln -s "$LINK_TO" "$BIN_DIR/.baoboo.$$" && mv -f "$BIN_DIR/.baoboo.$$" "$BIN_DIR/baoboo"; } \
    || { rm -f "$BIN_DIR/.baoboo.$$"; DIE_HAS_ADVICE=1 die "Baoboo is installed at $LIVE, but the shortcut couldn't be added. Check that you can write to $BIN_DIR, then run the installer again."; }
fi
SETTLED=yes
if [ -n "$OLD_ID" ] && [ "$(node_id "$OLD")" = "$OLD_ID" ]; then
  if [ "${BAOBOO_KEEP_PREVIOUS:-}" = 1 ] && [ ! -L "$ROOT/.baoboo-cli-prev" ]; then
    rm -rf "$ROOT/.baoboo-cli-prev" 2>/dev/null || true
    mv "$OLD" "$ROOT/.baoboo-cli-prev" 2>/dev/null || rm -rf "$OLD"
  else
    rm -rf "$OLD"
  fi
fi
rm -f "$SWAPM"

PKG_DIR="$LIVE"
rm -f "$PKG_DIR/native/baoboo-roster-helper.exe" 2>/dev/null || true
if [ "$(uname -s 2>/dev/null)" != "Darwin" ]; then
  rm -f "$PKG_DIR/native/baoboo-roster-helper" "$PKG_DIR/native/baoboo-approve-helper" "$PKG_DIR/native/baoboo-list-helper" "$PKG_DIR/native/baoboo-icon.png" 2>/dev/null || true
fi

if (umask 077; mkdir -p "$BH") 2>/dev/null && chmod 700 "$BH" 2>/dev/null && (umask 077; printf '%s\n' "$BASE" > "$BH/dl-base") 2>/dev/null; then chmod 600 "$BH/dl-base" 2>/dev/null || true; fi

BIN_DIR="$PREFIX/bin"; ENTRY="$LIVE/bin/baoboo.mjs"; LEGACY=no; MIG_RC=0
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
app_program() { BAOBOO_NO_UPDATE_CHECK=1 node "$ENTRY" "$@"; }
monotonic_ms() { node -p 'String(process.hrtime.bigint()/1000000n)'; }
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

if [ ! -f "$BH/data-version.json" ] && { [ -f "$BH/config.yaml" ] || [ -n "$(ls -A "$BH/agents" 2>/dev/null)" ]; }; then
  LEGACY=yes; say "Found Baoboo data from an earlier version. Updating it ..."; [ -n "${TMP:-}" ] || make_tmp
  BAOBOO_INSTALLER_MIGRATION=1 app_program migrate --stop-earlier </dev/null >"$TMP/migrate.out" 2>&1 || MIG_RC=$?
elif [ -f "$BH/data-version.json" ] && node -e 'try { process.exit(Number(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).format !== 2)); } catch { process.exit(1); }' "$BH/data-version.json"; then
  LEGACY=yes; say "Found Baoboo data from an earlier version. Updating it ..."; [ -n "${TMP:-}" ] || make_tmp
  BAOBOO_INSTALLER_MIGRATION=1 app_program migrate </dev/null >"$TMP/migrate.out" 2>&1 || MIG_RC=$?
fi
case "$MIG_RC" in 3|10)
  MIG_DETAIL="$(cat "$TMP/migrate.out")"
  case "$MIG_DETAIL" in *[![:space:]]*) emit_guard "$MIG_DETAIL" "node $(sq "$ENTRY")" >&2 && update_advice_shown ;; esac
  exit "$MIG_RC"
;; esac
[ "$LEGACY" != yes ] || cat "$TMP/migrate.out"
if [ "$MIG_RC" = 0 ] && [ "${BAOBOO_RESTARTS_AFTER:-}" = 1 ]; then say "Baoboo is installed."; exit 0; fi
READY=6; MODE=migration; TRIED=no; SVC=-; SVC_DETAIL=""; R_REASON=-; R_VERSION=-; R_RESTORE=-; R_DETAIL=""
if [ "$MIG_RC" = 0 ]; then
  READY=0; MODE=pairing; [ "$LEGACY" != yes ] || MODE=migration
  [ -n "${TMP:-}" ] || make_tmp
  wait_ready once || READY=$?
  if [ "$READY" = 2 ] || { [ "$READY" = 1 ] && [ "${MOVED:-no}$LEGACY" != nono ]; }; then
    say "Checking the earlier Baoboo before starting this version ..."
    svc_rc=0; app_program service restart --report </dev/null >"$TMP/svc.out" 2>"$TMP/svc.out.err" || svc_rc=$?
    svc=0; readiness_record "$TMP/svc.out" baoboo-service-v1 "$svc_rc" restart || svc=$?
    case "$svc:$R_REASON" in
      7:*) READY=7 ;;
      0:requested) TRIED=yes; MODE=restart; READY=0; wait_ready || READY=$? ;;
      0:stopped|0:none) if [ "$R_REASON" = stopped ]; then TRIED=stopped; fi; MODE=manual; READY=0; wait_ready once || READY=$? ;;
      *) TRIED=failed; MODE=restart; SVC="$R_REASON"; if [ "$svc" = 125 ]; then MODE=check; SVC=-; fi
         if [ "$SVC" = failed ]; then SVC_DETAIL="$(LC_ALL=C awk 'NR==1 && length($0)<=300 && /^Details: [[:print:]]+$/ { d=$0 } END { if (NR==1) print d }' "$TMP/svc.out.err")"; fi
         READY=0; wait_ready once || READY=$? ;;
    esac
    if [ "$READY" = 0 ]; then SVC_DETAIL=""; MODE=pairing; [ "$LEGACY" != yes ] || MODE=migration; fi
  fi
fi
if [ "$READY:$MODE" = 1:manual ]; then
  ai_state=$(BAOBOO_NO_UPDATE_CHECK=1 node -e 'const {spawnSync}=require("node:child_process"),r=spawnSync(process.execPath,[process.argv[1],"status","--local-pairing","--report"],{encoding:"utf8",timeout:4000,killSignal:"SIGKILL",maxBuffer:4096,stdio:["ignore","pipe","ignore"]}); if(r.status===0&&!r.error&&(r.stdout==="empty\n"||r.stdout==="configured\n")) process.stdout.write(r.stdout.trim());' "$ENTRY") || ai_state=
  case "$ai_state" in empty) MODE=pairing ;; configured) ;; *) MODE=check ;; esac
fi
install_next "$READY" "$MODE" no "$TRIED" "$R_REASON" "$SVC" "$R_VERSION" "$R_RESTORE" no

FOUND="$(command -v baoboo 2>/dev/null || true)"
BAOBOO_CMD=baoboo
case "$(shell_name)" in
  sh|bash|zsh|dash|ksh|ash|fish) ADD="export PATH=$(sq "$BIN_DIR"):\"\$PATH\"" ;;
  csh|tcsh) ADD="setenv PATH $(sq "$BIN_DIR"):\"\$PATH\"" ;;
  *) ADD="" ;;
esac
HERE=no; if [ -n "$FOUND" ] && [ "$FOUND" -ef "$ENTRY" ]; then HERE=yes; fi
NEXT=$HERE
if [ -n "$ADD" ] && [ "$BIN_DIR" -ef "$HOME/.npm-global/bin" ] && { [ -z "$FOUND" ] || [ "$HERE" = yes ]; }; then
  profile_files; NEXT=yes
  for f in $PROFILES; do grep -qs '^[^#]*\.npm-global/bin' "$HOME/$f" || NEXT=no; done
fi
if [ "$HERE" = no ] || [ "$NEXT" = no ]; then
  if [ "$BIN_DIR/baoboo" -ef "$ENTRY" ]; then BAOBOO_CMD="$(sq "$BIN_DIR/baoboo")"; else BAOBOO_CMD="node $(sq "$ENTRY")"; fi
fi
if [ "$NEXT" = no ]; then
  say ""
  MISSED="This Terminal can't find the new baoboo command yet."; [ "$HERE" = no ] || MISSED="A new terminal may not find the baoboo command yet."
  if [ -n "$ADD" ]; then
    profile_files
    say "$MISSED Add this line to $PROFILE_SAID, then open a new Terminal window:"
  else say "This Terminal can't find the new baoboo command yet. Add this folder to your shell's PATH and open a new terminal:"; ADD="$BIN_DIR"; fi
  say "  $ADD"
elif [ "$HERE" = no ]; then
  say ""
  say "Open a new Terminal window to use the baoboo command by name."
fi
say ""
if [ "$LEGACY" = no ]; then
  say "To remove Baoboo later, run:"
  say "  $BAOBOO_CMD uninstall"
fi
render_rc=0; render_install_next "$BAOBOO_CMD" archive "Baoboo is installed." || render_rc=$?
if [ "$render_rc" = 7 ]; then
  case "$R_DETAIL" in *[![:space:]]*) update_advice_shown ;; esac
  exit 7
fi
[ "$render_rc" = 0 ] || exit "$render_rc"
[ "$MIG_RC" = 0 ] || update_advice_shown
exit "$MIG_RC"
