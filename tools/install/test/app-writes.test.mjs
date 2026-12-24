// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOT_FOUND } from "./host-safe.mjs";
import { appAt, read, record, startReleases } from "./harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.join(here, "../../../apps/desktop/src-tauri");
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const ID = "com.heybaoboo.desktop";
const DEVICE = `${ID}.owner-device`;

function listed(home, tmp) {
  const fn = SCRIPT.split("\n").find((l) => l.startsWith("app_writes() {"));
  if (!fn) return [];
  const r = spawnSync("/bin/sh", ["-c", `set -eu\n${fn}\napp_writes`], {
    encoding: "utf8",
    env: { HOME: home, TMPDIR: tmp, BUNDLE_ID: ID, PATH: "/usr/bin:/bin" },
  });
  expect(r.stderr).toBe("");
  return r.stdout
    .trim()
    .split("\n")
    .map((l) => {
      const [kind, what, at] = l.split("|");
      return { kind, what, at };
    });
}

function shipped(text) {
  const out = [];
  let inTests = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (
      !inTests &&
      lines[i].startsWith("#[cfg(test)]") &&
      /^(pub )?mod \w+ \{/.test(lines[i + 1])
    ) {
      inTests = true;
      continue;
    }
    if (inTests) {
      if (lines[i] === "}") inTests = false;
      continue;
    }
    out.push(lines[i].replace(/(^|\s)\/\/.*$/, ""));
  }
  return out.join("\n");
}
const src = Object.fromEntries(
  fs
    .readdirSync(path.join(DESKTOP, "src"))
    .filter((f) => f.endsWith(".rs"))
    .map((f) => [f, shipped(fs.readFileSync(path.join(DESKTOP, "src", f), "utf8"))]),
);
const constant = (file, name) => new RegExp(`const ${name}: &str = "([^"]+)"`).exec(src[file])?.[1];

function part(arg) {
  const known = {
    BUNDLE_ID: constant("home.rs", "BUNDLE_ID"),
    "home::BUNDLE_ID": constant("home.rs", "BUNDLE_ID"),
    FOLDER: constant("instance.rs", "FOLDER"),
    "self.keychain_service(smoke)": constant("keychain.rs", "SERVICE"),
    'format!("{LAUNCH_AGENT_NAME}.plist")': `${constant("home.rs", "LAUNCH_AGENT_NAME")}.plist`,
  };
  return /^"[^"{}]*"$/.test(arg) ? arg.slice(1, -1) : known[arg];
}
function libraryPaths(text) {
  const found = [];
  for (const m of text.matchAll(/\.join\(\s*"Library/g)) {
    let at = m.index;
    const parts = [];
    for (;;) {
      const j = /^\s*\.join\(/.exec(text.slice(at));
      if (!j) break;
      const start = at + j[0].length;
      let depth = 1;
      let end = start;
      for (; depth > 0; end++) depth += { "(": 1, ")": -1 }[text[end]] ?? 0;
      const p = part(text.slice(start, end - 1).trim());
      if (p === undefined) break;
      parts.push(p);
      at = end;
    }
    found.push(parts.join("/"));
  }
  return found;
}

const NOT_THE_APPS = [
  "Library/Application Support/com.heybaoboo.install",
  "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist",
  "Library/Application Support/fnm/",
];

describe("the list against the app's code", () => {
  const list = listed("/H", "/T");
  const covers = (p) => list.some((e) => p === e.at || p.startsWith(`${e.at}/`));

  it("every ~/Library place the app's code names is on the list, and every mention could be read", () => {
    const own = [];
    for (const [file, text] of Object.entries(src)) {
      const paths = libraryPaths(text);
      const mentions = [...text.matchAll(/"[^"\n]*\bLibrary\b[^"\n]*"/g)]
        .map((m) => m[0])
        .filter((s) => !NOT_THE_APPS.some((n) => s.includes(n)));
      const ours = paths.filter((p) => !NOT_THE_APPS.some((n) => `${p}/`.startsWith(n)));
      expect(ours.length, `${file}: ${mentions.join(" ")}`).toBe(mentions.length);
      own.push(...ours);
    }
    expect(own.length).toBeGreaterThanOrEqual(5);
    for (const p of own) {
      expect(p.split("/").length, `only part of the path could be read: ${p}`).toBeGreaterThan(2);
      expect(covers(`/H/${p}`), `the app writes ~/${p}, which the removal does not know`).toBe(
        true,
      );
    }
  });

  it("the Keychain items on the list are exactly the ones the app can make", () => {
    const service = constant("keychain.rs", "SERVICE");
    const made = new Set();
    for (const [file, text] of Object.entries(src)) {
      for (const m of text.matchAll(/(fn )?\bwith_service\(((?:[^()]|\([^()]*\))*)\)/g)) {
        if (m[1]) continue;
        const arg = m[2].trim();
        const suffix =
          arg === "&service"
            ? /let service = format!\("\{\}([^"{}]*)", host\.keychain_service\(smoke\)\)/.exec(
                text,
              )?.[1]
            : ["SERVICE", "&host.keychain_service(smoke)"].includes(arg)
              ? ""
              : undefined;
        expect(suffix, `${file}: a Keychain item this test cannot name: ${arg}`).toBeDefined();
        made.add(service + suffix);
      }
      if (file !== "keychain.rs")
        expect(text, `${file}: Keychain items are made in keychain.rs only`).not.toMatch(
          /set_generic_password|SecItemAdd|keyring::Entry/,
        );
    }
    expect([...made].sort()).toEqual([ID, DEVICE]);
    expect(
      list
        .filter((e) => e.kind === "key")
        .map((e) => e.at)
        .sort(),
    ).toEqual([...made].sort());
    expect(src["keychain.rs"]).toContain('"session-token"');
  });

  it("the names agree with the app's build settings", () => {
    const conf = JSON.parse(fs.readFileSync(path.join(DESKTOP, "tauri.conf.json"), "utf8"));
    expect(conf.identifier).toBe(ID);
    expect(/^BUNDLE_ID="?([\w.]+)/m.exec(SCRIPT)?.[1]).toBe(ID);
    expect(conf.productName).toBe(constant("home.rs", "LAUNCH_AGENT_NAME"));
  });

  it("nothing else in the app chooses a folder: no Tauri or `dirs` folder calls, and no plugin nobody looked at", () => {
    for (const [file, text] of Object.entries(src))
      expect(text, file).not.toMatch(
        /\b(app|home|local)_(data|config|cache|log|local_data)_dir\(|\bdirs::/,
      );
    const cargo = fs.readFileSync(path.join(DESKTOP, "Cargo.toml"), "utf8");
    expect([...cargo.matchAll(/^tauri-plugin-([\w-]+)/gm)].map((m) => m[1]).sort()).toEqual([
      "autostart",
      "deep-link",
      "dialog",
      "log",
      "notification",
      "single-instance",
      "updater",
    ]);
  });

  it("the places macOS makes for the app's web view and settings are on the list", () => {
    for (const p of [
      `/H/Library/WebKit/${ID}`,
      `/H/Library/Caches/${ID}`,
      `/H/Library/HTTPStorages/${ID}`,
      `/H/Library/HTTPStorages/${ID}.binarycookies`,
      `/H/Library/Preferences/${ID}.plist`,
      `/H/Library/Saved Application State/${ID}.savedState`,
      `/T/${ID}`,
    ])
      expect(covers(p), p).toBe(true);
  });

  it("every place on the list carries the app's own name, so a removal can never reach a shared folder", () => {
    expect(list.length).toBeGreaterThan(0);
    for (const e of list)
      expect(path.basename(e.at)).toMatch(
        e.kind === "login" ? /^Baoboo\.plist$/ : /^com\.heybaoboo\.desktop(\.|$)/,
      );
  });
});

describe.runIf(process.platform === "darwin")("the removal", () => {
  let rig;
  beforeAll(async () => {
    rig = await startReleases();
  }, 60_000);
  afterAll(() => rig?.stop());

  const FILES = [
    `Library/Application Support/${ID}/session-token`,
    `Library/Application Support/${ID}/owner-device-key`,
    `Library/Preferences/${ID}.plist`,
    `Library/Saved Application State/${ID}.savedState/window_1.data`,
    `Library/Logs/${ID}/baoboo.log`,
    `Library/WebKit/${ID}/WebsiteData/Default/salt`,
    `Library/Caches/${ID}/WebKit/NetworkCache/Version 17/record`,
    `Library/HTTPStorages/${ID}/httpstorages.sqlite`,
    `Library/HTTPStorages/${ID}.binarycookies`,
    `tmp/${ID}/WebKit/MediaCache/part`,
  ];
  const NEIGHBOURS = [
    `Library/Logs/${ID}.other/x.log`,
    `Library/WebKit/com.heybaoboo.other/x`,
    `Library/Preferences/com.apple.finder.plist`,
    `Library/Caches/com.apple.Safari/x`,
    `tmp/other/x`,
  ];
  const put = (home, files) => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(home, f)), { recursive: true });
      fs.writeFileSync(path.join(home, f), "stand-in\n");
    }
  };
  const present = (home, files) => files.filter((f) => fs.existsSync(path.join(home, f)));
  const keys = (home) => fs.readdirSync(path.join(home, "keychain")).sort();

  function used({ yes = true } = {}) {
    const home = rig.newHome();
    const bin = path.join(home, "stand-ins");
    for (const d of [bin, path.join(home, "keychain"), path.join(home, "kc-set")])
      fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(bin, "security"),
      `#!/bin/sh
if [ "$*" = list-keychains ]; then printf '    "%s"\\n' "$HOME/kc-set/login.keychain-db" "$HOME/kc-set/gone.keychain-db"; exit 0; fi
[ "$2 $4 $5" = "-s -a session-token" ] || exit 99
[ ! -e "$HOME/kc-set/find-fails" ] || [ "$1" != find-generic-password ] || exit "$(cat "$HOME/kc-set/find-fails")"
[ -r "$HOME/kc-set/login.keychain-db" ] && [ -s "$HOME/kc-set/login.keychain-db" ] && [ -e "$HOME/keychain/$3" ] || { echo "${NOT_FOUND}" >&2; exit 44; }
case "$1" in
  find-generic-password) exit 0 ;;
  delete-generic-password) [ ! -e "$HOME/kc-set/$3.keep" ] || exit 1; rm "$HOME/keychain/$3" ;;
  *) exit 99 ;;
esac
`,
      { mode: 0o755 },
    );
    for (const k of [ID, DEVICE, "com.example.other"])
      fs.writeFileSync(path.join(home, "keychain", k), "stand-in, not a key\n");
    const keychainFile = path.join(home, "kc-set/login.keychain-db");
    fs.writeFileSync(keychainFile, "stand-in, not a Keychain\n");
    put(home, [...FILES, ...NEIGHBOURS]);
    if (yes) fs.writeFileSync(path.join(home, "answer-yes"), "");
    const go = (args = []) =>
      rig.run(home, args, {
        env: { BAOBOO_SECURITY: path.join(bin, "security"), TMPDIR: path.join(home, "tmp") },
      });
    const first = go();
    expect(fs.existsSync(appAt(home, "own")), first.out).toBe(true);
    const set = (name) => fs.writeFileSync(path.join(home, "kc-set", name), "");
    const unset = (name) => fs.rmSync(path.join(home, "kc-set", name));
    return { home, go, set, unset, keychainFile };
  }
  const WIPE = ["--uninstall", "--delete-keys"];

  it("--delete-keys removes both Keychain items, the settings, the logs and the web data, says so, and touches nothing beside them", () => {
    const { home, go } = used();
    const r = go(WIPE);
    expect(r.out).toContain("Removed the app's sign-in, device key, settings, logs, web data.");
    expect(keys(home)).toEqual(["com.example.other"]);
    expect(present(home, FILES)).toEqual([]);
    expect(present(home, NEIGHBOURS)).toEqual(NEIGHBOURS);
    expect(fs.existsSync(appAt(home, "own"))).toBe(false);
    expect(fs.existsSync(record(home))).toBe(false);
    expect(r.code).toBe(0);
  });

  it("a device key that stays: the removal says which item and where, is not finished, and the same command finishes it later", () => {
    const { home, go, set, unset } = used();
    set(`${DEVICE}.keep`);
    const r = go(WIPE);
    expect(r.out).toContain(
      `Baoboo couldn't remove the app's device key from your Keychain. In Keychain Access, search for ${DEVICE} and delete the item there.`,
    );
    expect(r.out).toContain("Removed the app's sign-in, settings, logs, web data.");
    expect(r.out).toContain("Check the Keychain device key, then run the removal command again.");
    expect(r.code).toBe(1);
    expect(fs.existsSync(appAt(home, "own"))).toBe(true);
    expect(fs.existsSync(record(home))).toBe(true);
    unset(`${DEVICE}.keep`);
    const again = go(WIPE);
    expect(again.out).toContain("Removed the app's device key.");
    expect(again.code).toBe(0);
    expect(keys(home)).toEqual(["com.example.other"]);
    expect(fs.existsSync(record(home))).toBe(false);
  });

  it("a Keychain file that cannot be read, or is empty: nothing in it is called removed, and the same command finishes later", () => {
    for (const spoil of [(f) => fs.chmodSync(f, 0), (f) => fs.truncateSync(f)]) {
      const { home, go, keychainFile } = used();
      spoil(keychainFile);
      const r = go(WIPE);
      for (const what of ["sign-in", "device key"])
        expect(r.out).toContain(
          `Baoboo couldn't confirm whether its ${what} was removed from your Keychain.`,
        );
      expect(r.out).toContain("Removed the app's settings, logs, web data.");
      expect(r.code).toBe(1);
      expect(keys(home)).toEqual(["com.example.other", ID, DEVICE]);
      expect(fs.existsSync(record(home))).toBe(true);
      fs.chmodSync(keychainFile, 0o600);
      fs.writeFileSync(keychainFile, "stand-in, not a Keychain\n");
      const again = go(WIPE);
      expect(again.out).toContain("Removed the app's sign-in, device key.");
      expect(again.code).toBe(0);
      expect(keys(home)).toEqual(["com.example.other"]);
    }
  });

  it.each([1, 36, 51, 128])(
    "a Keychain search that ends with %i (not 44) is never read as gone",
    (code) => {
      const { home, go, set, unset } = used();
      set("find-fails");
      fs.writeFileSync(path.join(home, "kc-set/find-fails"), `${code}`);
      const r = go(WIPE);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(
        "Baoboo couldn't confirm whether its sign-in was removed from your Keychain.",
      );
      expect(fs.existsSync(record(home))).toBe(true);
      unset("find-fails");
      const again = go(WIPE);
      expect(again.code, again.out).toBe(0);
      expect(keys(home)).toEqual(["com.example.other"]);
    },
  );

  it("a search that misses an item that is there: the item is still asked to go, and is gone", () => {
    const { home, go, set } = used();
    set("find-fails");
    fs.writeFileSync(path.join(home, "kc-set/find-fails"), "44");
    const r = go(WIPE);
    expect(r.code, r.out).toBe(0);
    expect(keys(home)).toEqual(["com.example.other"]);
    expect(fs.existsSync(record(home))).toBe(false);
  });

  it("a search that misses an item that will not go: never called removed, and the same command finishes later", () => {
    const { home, go, set, unset } = used();
    set("find-fails");
    fs.writeFileSync(path.join(home, "kc-set/find-fails"), "44");
    set(`${ID}.keep`);
    const r = go(WIPE);
    expect(r.code, r.out).toBe(1);
    expect(r.out).not.toContain("sign-in, device key");
    expect(r.out).toContain(
      "Baoboo couldn't confirm whether its sign-in was removed from your Keychain.",
    );
    expect(keys(home)).toEqual(["com.example.other", ID]);
    expect(fs.existsSync(record(home))).toBe(true);
    unset(`${ID}.keep`);
    unset("find-fails");
    const again = go(WIPE);
    expect(again.code, again.out).toBe(0);
    expect(keys(home)).toEqual(["com.example.other"]);
  });

  it("an item that was already gone is not reported as removed by this run", () => {
    const { home, go } = used();
    fs.rmSync(path.join(home, "keychain", ID));
    const r = go(WIPE);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Removed the app's device key, settings, logs, web data.");
  });

  it("a plain uninstall with a Keychain file that cannot be read says it could not check, and keeps the way back", () => {
    const { home, go, keychainFile } = used();
    fs.chmodSync(keychainFile, 0);
    const r = go(["--uninstall"]);
    expect(r.out).toContain(
      "Baoboo couldn't check whether its Keychain sign-in or device key is still here.",
    );
    expect(r.code).toBe(0);
    expect(fs.existsSync(record(home))).toBe(true);
  });

  it("a folder that cannot be opened: what may be in it is named as not checked, never as removed", () => {
    const { home, go } = used();
    const parent = path.join(home, "Library/WebKit");
    fs.chmodSync(parent, 0);
    try {
      const r = go(WIPE);
      expect(r.out).toContain(
        `Baoboo couldn't check whether ${path.join(parent, ID)} is still here. Check that you can open the folder it is in.`,
      );
      expect(r.out).toContain("Removal is incomplete.");
      expect(r.code).toBe(1);
      expect(fs.existsSync(record(home))).toBe(true);
      const plain = go(["--uninstall"]);
      expect(plain.out).toContain(
        `the app's web data (Baoboo couldn't look at ${path.join(parent, ID)})`,
      );
      expect(plain.code).toBe(0);
      expect(fs.existsSync(record(home))).toBe(true);
    } finally {
      fs.chmodSync(parent, 0o755);
    }
    expect(go().code).toBe(0);
    expect(go(WIPE).code).toBe(0);
    expect(present(home, FILES)).toEqual([]);
  });

  it("web data that cannot be removed is named with its path, and the removal is not finished", () => {
    const { home, go } = used();
    const parent = path.join(home, "Library/WebKit");
    fs.chmodSync(parent, 0o555);
    try {
      const r = go(WIPE);
      expect(r.out).toContain(
        `Baoboo couldn't remove ${path.join(parent, ID)}. Check that you can write to that folder.`,
      );
      expect(r.out).toContain("Removal is incomplete.");
      expect(r.code).toBe(1);
      expect(fs.existsSync(record(home))).toBe(true);
    } finally {
      fs.chmodSync(parent, 0o755);
    }
    expect(go(WIPE).code).toBe(0);
    expect(present(home, FILES)).toEqual([]);
  });

  it("a plain uninstall keeps all of it and names all of it", () => {
    const { home, go } = used();
    const r = go(["--uninstall"]);
    expect(r.out).toContain(
      `Baoboo kept your data in ${path.join(home, ".baoboo")}, its sign-in in your Keychain, its device key in your Keychain, the app's settings, the app's logs, the app's web data. To delete it later`,
    );
    expect(keys(home)).toEqual(["com.example.other", ID, DEVICE]);
    expect(present(home, FILES)).toEqual(FILES);
    expect(fs.existsSync(record(home))).toBe(true);
    expect(r.code).toBe(0);
  });

  it("a plain uninstall that finds only a device key keeps the way to delete it", () => {
    const { home, go } = used();
    fs.rmSync(path.join(home, "keychain", ID));
    const r = go(["--uninstall"]);
    expect(r.out).toContain("its device key in your Keychain");
    expect(r.out).not.toContain("its sign-in in your Keychain");
    expect(read(record(home))).not.toBe("");
  });

  const UNSURE =
    "Baoboo couldn't confirm that the app's Launch at login is gone. Open System Settings > General > Login Items. If Baoboo is listed there, remove it.";
  const REMOVED = "Removed the app's Launch at login.";
  const agent = (home) => path.join(home, "Library/LaunchAgents/Baoboo.plist");
  const plant = (home, starts = path.join(appAt(home, "own"), "Contents/MacOS/baoboo-desktop")) => {
    fs.mkdirSync(path.dirname(agent(home)), { recursive: true });
    fs.writeFileSync(agent(home), `<string>${starts}</string>\n`);
  };
  const launchd = (home, line) => fs.writeFileSync(path.join(home, "launchctl-print"), line);

  it("Launch at login that is really gone is called removed, and the record goes too", () => {
    const { home, go } = used();
    plant(home);
    const r = go(WIPE);
    expect(r.out).toContain(REMOVED);
    expect(r.out).not.toContain(UNSURE);
    expect(fs.existsSync(agent(home))).toBe(false);
    expect(fs.existsSync(record(home))).toBe(false);
    expect(r.code).toBe(0);
  });

  for (const [what, line, planted] of [
    ["launchd still has the job", "echo 'state = running'; exit 0\n", true],
    [
      "launchd gives no answer about it",
      "echo 'Could not print domain: 125: Domain does not support specified action' >&2; exit 125\n",
      false,
    ],
  ])
    it(`${what}: Launch at login is not called gone, and the removal record stays`, () => {
      for (const args of [WIPE, ["--uninstall"]]) {
        const { home, go } = used();
        if (planted) plant(home);
        launchd(home, line);
        const r = go(args);
        expect(r.out).toContain(UNSURE);
        expect(r.out).not.toContain(REMOVED);
        expect(fs.existsSync(appAt(home, "own"))).toBe(false);
        expect(fs.existsSync(record(home))).toBe(true);
        expect(r.code, r.out).toBe(1);
      }
    });

  const DAEMON_GONE = "Removed its login item.";
  const DAEMON_LEFT =
    "Baoboo couldn't confirm that its login item is gone. Its file is not there, but macOS may still have it loaded. Restart this Mac, then run the removal command again.";
  const daemon = (home) =>
    path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist");
  const appGone = (starts) => {
    const u = used();
    const app = appAt(u.home, "own");
    fs.mkdirSync(path.dirname(daemon(u.home)), { recursive: true });
    fs.writeFileSync(
      daemon(u.home),
      `<string>${starts ?? path.join(app, "Contents/MacOS/baoboo-node")}</string>\n`,
    );
    fs.rmSync(app, { recursive: true });
    fs.rmSync(path.join(u.home, "keychain"), { recursive: true });
    fs.mkdirSync(path.join(u.home, "keychain"));
    return u;
  };
  const aboutLogin = (out) => out.split("\n").filter((l) => l.includes("its login item"));
  const onlyDaemon = (answer) => `case "$2" in *baoboo-daemon) ${answer} ;; esac\n`;

  for (const [what, line] of [
    ["launchd still has the background program", onlyDaemon("echo 'state = running'; exit 0")],
    [
      "launchd gives no answer about the background program",
      onlyDaemon("echo 'Could not print domain: 125' >&2; exit 125"),
    ],
  ])
    it(`the app is gone and ${what}: its login item is not called removed, and the record stays until it is`, () => {
      const { home, go } = appGone();
      launchd(home, line);
      for (const run of ["the file was here", "the file is gone already"]) {
        const r = go(["--uninstall"]);
        expect(aboutLogin(r.out), run).toEqual([DAEMON_LEFT]);
        expect(fs.existsSync(daemon(home)), run).toBe(false);
        expect(fs.existsSync(record(home)), run).toBe(true);
        expect(r.code, r.out).toBe(1);
      }
      fs.rmSync(path.join(home, "launchctl-print"));
      const r = go(["--uninstall"]);
      expect(aboutLogin(r.out)).toEqual([]);
      expect(r.code, r.out).toBe(0);
    }, 30_000);

  it("the app is gone and launchd lets go of the background program a moment later: its login item is removed", () => {
    const { home, go } = appGone();
    launchd(
      home,
      onlyDaemon(`[ -e "$HOME/asked" ] || { : > "$HOME/asked"; echo 'state = exiting'; exit 0; }`),
    );
    const r = go(["--uninstall"]);
    expect(aboutLogin(r.out)).toEqual([DAEMON_GONE]);
    expect(fs.existsSync(daemon(home))).toBe(false);
  });

  it("the app is gone and its login item cannot be deleted: it is not called removed", () => {
    const { home, go } = appGone();
    const dir = path.dirname(daemon(home));
    fs.chmodSync(dir, 0o555);
    try {
      const r = go(["--uninstall"]);
      expect(aboutLogin(r.out)).toEqual([
        `Baoboo couldn't confirm that its login item is gone. Check that you can open and change ${daemon(home)}, then run the removal command again.`,
      ]);
      expect(fs.existsSync(record(home))).toBe(true);
      expect(r.code, r.out).toBe(1);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it("the app is gone and the login item belongs to another copy of Baoboo: it stays, without a word", () => {
    const { home, go } = appGone("/opt/other/baoboo-node");
    launchd(home, onlyDaemon("echo 'state = running'; exit 0"));
    const r = go(["--uninstall"]);
    expect(aboutLogin(r.out)).toEqual([]);
    expect(fs.existsSync(daemon(home))).toBe(true);
    expect(r.code, r.out).toBe(0);
  });

  it("a LaunchAgents folder that cannot be opened: Launch at login is not called gone, and the record stays", () => {
    const { home, go } = used();
    plant(home);
    const dir = path.dirname(agent(home));
    fs.chmodSync(dir, 0);
    try {
      const r = go(WIPE);
      expect(r.out).toContain(UNSURE);
      expect(r.out).not.toContain(REMOVED);
      expect(fs.existsSync(record(home))).toBe(true);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it("a Baoboo.plist that starts something else is not the app's: it stays, without a word", () => {
    const { home, go } = used();
    plant(home, "/opt/other/program");
    const r = go(WIPE);
    expect(r.out).not.toContain("Launch at login");
    expect(fs.existsSync(agent(home))).toBe(true);
    expect(fs.existsSync(record(home))).toBe(false);
    expect(r.code).toBe(0);
  });

  it("an Applications folder that cannot be opened: the app is not called missing, the record stays, and the same command works later", () => {
    for (const args of [WIPE, ["--uninstall"]]) {
      const { home, go } = used();
      plant(home);
      const app = appAt(home, "own");
      fs.chmodSync(path.dirname(app), 0);
      try {
        const r = go(args);
        expect(r.out).toContain(
          `Baoboo couldn't check whether ${app} is still here. Check that you can open the folder it is in.`,
        );
        expect(r.out).toMatch(/run the removal command again/);
        expect(r.out).not.toMatch(/missing, or not the app|install Baoboo again/);
        expect(fs.existsSync(agent(home)), "the login item stays with its app").toBe(true);
        expect(fs.existsSync(record(home))).toBe(true);
        expect(r.code).toBe(1);
      } finally {
        fs.chmodSync(path.dirname(app), 0o755);
      }
      const again = go(WIPE);
      expect(again.code, again.out).toBe(0);
      expect(fs.existsSync(app)).toBe(false);
      expect(fs.existsSync(record(home))).toBe(false);
    }
  });

  it("a no to the question removes nothing", () => {
    const { home, go } = used({ yes: false });
    const r = go(WIPE);
    expect(r.code).toBe(1);
    expect(keys(home)).toEqual(["com.example.other", ID, DEVICE]);
    expect(present(home, FILES)).toEqual(FILES);
    expect(fs.existsSync(appAt(home, "own"))).toBe(true);
  });
});
