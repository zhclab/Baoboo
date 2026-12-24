// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import process from "node:process";
import path from "node:path";
import { bakeInstaller } from "../make-install-files.mjs";

export const STAND_IN_TEAM = "TESTTEAM01";
const BUNDLE_ID = "com.heybaoboo.desktop";
const MARK = "Contents/_CodeSignature/stand-in";
export const NOT_FOUND =
  "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.";

export function signStandIn(app, { team = STAND_IN_TEAM, identifier = BUNDLE_ID } = {}) {
  fs.mkdirSync(path.join(app, path.dirname(MARK)), { recursive: true });
  fs.writeFileSync(path.join(app, MARK), `${identifier} ${team}\n`);
  return app;
}

let dir;
export function standInDir() {
  if (dir) return dir;
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "baoboo-standins-"));
  const log = path.join(dir, "calls.log");
  const write = (name, body) =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  write(
    "launchctl",
    `echo "launchctl $*" >> '${log}'\nif [ "$1" = print ]; then [ ! -f "$HOME/launchctl-print" ] || . "$HOME/launchctl-print"; echo "Could not find service" >&2; exit 113; fi\nexit 0`,
  );
  write(
    "security",
    `echo "security $*" >> '${log}'
[ "$1" != list-keychains ] || exit 0
echo "${NOT_FOUND}" >&2; exit 44`,
  );
  write(
    "codesign",
    `[ "$#" = 6 ] && [ "$1 $2 $3 $4" = "--verify --deep --strict -R" ] || exit 2
slow="$(/bin/cat "$HOME/codesign-slow" 2>/dev/null)"
case "$slow" in ''|0) ;; always) kill -ALRM $$ ;; *) echo "$((slow - 1))" > "$HOME/codesign-slow"; kill -ALRM $$ ;; esac
want="$(printf '%s\\n' "$5" | /usr/bin/sed -n 's/^=identifier "\\([^"]*\\)" and anchor apple generic and .*certificate leaf\\[subject\\.OU\\] = "\\([A-Z0-9]*\\)"$/\\1 \\2/p')"
[ -n "$want" ] && [ "$(/bin/cat "$6/${MARK}" 2>/dev/null)" = "$want" ] || exit 3`,
  );
  process.once("exit", () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  });
  return dir;
}
export function standInCalls() {
  try {
    return fs
      .readFileSync(path.join(standInDir(), "calls.log"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}
export function stubSystemTools(baked) {
  if (!callsRealLaunchctl(baked))
    throw new Error(
      "the installer no longer calls /bin/launchctl: update tools/install/test/host-safe.mjs",
    );
  return stubRemaining(baked);
}
export function stubRemaining(text) {
  return text
    .replace(/\/bin\/launchctl\b/g, `'${path.join(standInDir(), "launchctl")}'`)
    .replace(/\/usr\/bin\/codesign\b/g, `'${path.join(standInDir(), "codesign")}'`);
}
export function bakeSigned(text, opts) {
  return bakeInstaller(text, { developerTeam: STAND_IN_TEAM, ...opts });
}
export function safeBake(text, opts) {
  return stubSystemTools(bakeSigned(text, opts));
}
export function safeEnv() {
  return { BAOBOO_SECURITY: path.join(standInDir(), "security") };
}
export function safePath(p) {
  return `${standInDir()}${p ? `:${p}` : ""}`;
}
export function callsRealLaunchctl(text) {
  return /\/bin\/launchctl\b/.test(text);
}
