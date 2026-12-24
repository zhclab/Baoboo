// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { make } from "../make-install-files.mjs";
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";
import { safeBake, safeEnv, safePath, signStandIn } from "./host-safe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const SYS = "/usr/bin:/bin:/usr/sbin:/sbin";
export const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");

export function standInApp(dir, version) {
  const app = path.join(dir, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents/Resources/sidecar"), { recursive: true });
  fs.writeFileSync(
    path.join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.heybaoboo.desktop</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`,
  );
  const exe = (name, text) =>
    fs.writeFileSync(path.join(app, "Contents/MacOS", name), `#!/bin/sh\n${text}\n`, {
      mode: 0o755,
    });
  exe("baoboo-desktop", "exit 0");
  exe(
    "baoboo-node",
    `printf '%s|%s\\n' "${version}" "$0 $*" >> "$HOME/app-node.log"
V="${version}"
case "$*" in
  *" --version") [ ! -f "$HOME/wont-start" ] || exit 1 ;;
  *" status --ready "*)
    if [ -f "$HOME/ready-answer" ]; then . "$HOME/ready-answer"; fi
    printf '%s\\n' "baoboo-readiness-v1 1 no_reply - -"; exit 1 ;;
  *" uninstall"*)
    H="$HOME/.baoboo"; V=kept
    case "$*" in *--delete-keys)
      if [ -f "$HOME/answer-yes" ]; then rm -rf "$H"; V=deleted; else V=declined; echo "Baoboo kept $H."; fi ;;
    esac
    printf 'home=%s\\nverdict=%s\\nleft=\\n' "$H" "$V" > "$BAOBOO_UNINSTALL_RESULT" ;;
esac
exit 0`,
  );
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}

export async function startReleases() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-op032-")));
  const key = crypto.generateKeyPairSync("ed25519").privateKey;
  const keys = [rawPublicKey(key)];
  const docroot = path.join(root, "docroot.txt");
  const release = (version) => {
    const out = path.join(root, `rel-${version}`);
    const src = fs.mkdtempSync(path.join(root, "src-"));
    make({
      out,
      version,
      base: "http://127.0.0.1:1",
      mode: "rehearsal",
      app: standInApp(src, version),
      arch: "universal",
      signingKey: key,
      keys,
    });
    return out;
  };
  const publish = (dir) => fs.writeFileSync(docroot, dir);
  const releases = { old: release("1.2.3"), next: release("1.3.0"), later: release("1.4.0") };
  publish(releases.old);
  const server = spawn(process.execPath, [path.join(here, "../static-server.mjs"), docroot], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const base = await new Promise((ok) =>
    server.stdout.once("data", (b) => ok(`http://127.0.0.1:${/port (\d+)/.exec(String(b))[1]}`)),
  );
  const script = path.join(root, "install-macos.sh");
  fs.writeFileSync(script, safeBake(SCRIPT, { base, keys }));

  const newHome = () => {
    const home = path.join(fs.mkdtempSync(path.join(root, "h-")), "home");
    fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
    fs.writeFileSync(path.join(home, ".baoboo/keys"), "the owner's data\n");
    return home;
  };
  const run = (home, args = [], { bin, env = {} } = {}) => {
    const r = spawnSync("/bin/sh", [script, ...args], {
      encoding: "utf8",
      timeout: 90_000,
      killSignal: "SIGTERM",
      input: "",
      env: {
        PATH: `${bin ? `${bin}:` : ""}${safePath(SYS)}`,
        HOME: home,
        SHELL: "/bin/zsh",
        TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
        BAOBOO_SHARED_APPS: path.join(home, "shared-apps"),
        ...safeEnv(),
        ...env,
      },
    });
    return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` };
  };
  const stop = () => {
    server.kill();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, releases, publish, newHome, run, stop };
}

export const PLACES = { own: "Applications/Baoboo.app", shared: "shared-apps/Baoboo.app" };
export const appAt = (home, place) => path.join(home, PLACES[place]);
export const RECORD_DIR = "Library/Application Support/com.heybaoboo.install";
export const record = (home) => path.join(home, RECORD_DIR, "Baoboo.installed");
export const journal = (home) => path.join(home, RECORD_DIR, "Baoboo.swap");
export const nodeLog = (home) => read(path.join(home, "app-node.log"));
export const versionOf = (app) =>
  /ShortVersionString<\/key><string>([^<]+)/.exec(read(path.join(app, "Contents/Info.plist")))?.[1];
export const trash = (home) => {
  const dir = path.join(home, ".Trash");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => path.join(dir, n)) : [];
};
export const STAGE_PLACES = ["", "Applications", "shared-apps"];
export const leftovers = (home) =>
  STAGE_PLACES.flatMap((d) => {
    const dir = path.join(home, d);
    return fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((n) => n.startsWith(".baoboo-install."))
      : [];
  });
