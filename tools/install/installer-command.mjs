// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const BOOTSTRAP_VERIFIER = "verify-bootstrap.pl";
export const BOOTSTRAP_VERIFIER_SHA256 =
  "2cb618e830d6bcf76d842a71db6be15360dc16b241c57d9a1014e46549e20c45";
export const OFFICIAL_BASE = "https://heybaoboo.com/mac";
const setupUnavailable =
  '/usr/bin/printf "%s\\n" "Baoboo setup is unavailable from this address. Use the verified install command on the Baoboo Add page."';

export function installCommand(base = OFFICIAL_BASE, keys = officialBootstrapKeys()) {
  if (
    !/^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/[A-Za-z0-9._~/-]*)?$/.test(base) ||
    !keys.length ||
    !keys.every((key) => /^[A-Za-z0-9+/]{43}=$/.test(key))
  )
    return setupUnavailable;
  const url = base.replace(/\/$/, "");
  const files = [BOOTSTRAP_VERIFIER, "install-macos.sh", "install-macos.sh.sig"]
    .map((name) => "'" + url + "/" + name + "' -o " + name)
    .join(" ");
  const makeTemp =
    '(d=$(umask 077; /usr/bin/mktemp -d "${TMPDIR:-/tmp}/baoboo-install.XXXXXX") || exit 1; trap \'/bin/rm -rf "$d"\' EXIT; cd "$d"';
  const fetch =
    "/usr/bin/curl -q --proto '=https' --proto-redir '=https' --fail-early --max-time 60 --max-filesize 1048576 -fsSL " +
    files;
  const checkVerifier =
    "/usr/bin/printf '%s  %s\\n' " +
    BOOTSTRAP_VERIFIER_SHA256 +
    " " +
    BOOTSTRAP_VERIFIER +
    " | /usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/shasum -a 256 -c";
  const checkScript =
    "/usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/perl ./" +
    BOOTSTRAP_VERIFIER +
    " install-macos.sh install-macos.sh.sig " +
    keys.join(" ");
  return [makeTemp, fetch, checkVerifier, checkScript, "/bin/sh install-macos.sh)"].join(" && ");
}

export function configuredInstallCommand(configured) {
  if (!configured) return installCommand();
  const route =
    /'(https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._~-]+)*)\/install-macos\.sh'/.exec(
      configured,
    )?.[1] ??
    /(?:^|\s)(https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._~-]+)*)\/install-macos\.sh(?:\s|$)/.exec(
      configured,
    )?.[1];
  if (!route)
    throw new Error("The installer override does not name an HTTPS Mac release directory.");
  return installCommand(route);
}

function officialBootstrapKeys() {
  return JSON.parse(
    fs.readFileSync(path.join(repo, "apps/daemon/packaging/release-keys.json"), "utf8"),
  ).keys;
}
