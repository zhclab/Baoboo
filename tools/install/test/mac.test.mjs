// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { make } from "../make-install-files.mjs";
import { NOT_FOUND, stubRemaining, safePath, signStandIn, bakeSigned } from "./host-safe.mjs";
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-mac-"));
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const SYS = "/usr/bin:/bin:/usr/sbin:/sbin";
const LINE = 'export PATH="$HOME/.local/bin:$PATH" # added by the Baoboo installer';
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const RUNNER =
  'case "$*" in *" run") sleep "$(cat "$HOME/ready-delay" 2>/dev/null || echo 0)"; [ -f "$HOME/never-ready" ] || : > "$HOME/ready.$$"; sleep 6; rm -f "$HOME/ready.$$"; exit 0 ;; *" status --ready --expect "*) for f in "$HOME"/ready.*; do [ -f "$f" ] && kill -0 "${f##*.}" 2>/dev/null && { printf "%s\\n" "baoboo-readiness-v1 0 ready $fixture_version -"; exit 0; }; done; printf "%s\\n" "baoboo-readiness-v1 1 no_reply - -"; exit 1 ;; esac\n';
const STARTS =
  'case "$*" in *" service install"*) ( "$0" "$1" run </dev/null >/dev/null 2>&1 & ); case "$*" in *" --report") printf "%s\\n" "baoboo-service-v1 0 installed - -" ;; esac ;; esac\n';
const FAILED_SERVICE =
  'case "$*" in *" service install --report") printf "%s\\n" "baoboo-service-v1 1 failed - -"; printf "%s\\n" "Details: launchctl: Input/output error" >&2; exit 1 ;; esac';
function standInApp(dir, version, body) {
  const app = path.join(dir, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents/Resources/sidecar"), { recursive: true });
  fs.writeFileSync(
    path.join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.heybaoboo.desktop</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`,
  );
  fs.writeFileSync(path.join(app, "Contents/MacOS/baoboo-desktop"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(app, "Contents/MacOS/baoboo-node"),
    `#!/bin/sh\nprintf '%s|%s\\n' "${version}" "$*" >> "$HOME/app-node.log"\nfixture_version="${version}"\n${RUNNER}${body}\n${STARTS}exit 0\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}
const STOPS = 'case "$*" in *" run --stop") pkill -f -- "$0 $1 run\\$" || true ;; esac';
const DELETES = `case "$*" in *" uninstall"*)
  H="\${BAOBOO_HOME:-$HOME/.baoboo}"; V=kept
  case "$*" in *--delete-keys*)
    if [ -f "$HOME/answer-yes" ]; then rm -rf "$H"; V=deleted
    elif [ -e "$H" ]; then V=declined; echo "Baoboo kept $H."; else V=deleted; fi ;;
  *) [ -e "$H" ] || V=deleted ;; esac
  for w in deleted kept declined refused incomplete weird; do [ ! -f "$HOME/verdict-$w" ] || V=$w; done
  [ -f "$HOME/verdict-none" ] || printf 'home=%s\\nverdict=%s\\nleft=\\n' "$H" "$V" > "$BAOBOO_UNINSTALL_RESULT" ;; esac`;
function release(version, body = `${STOPS}\n${DELETES}`) {
  const out = path.join(root, `rel-${crypto.randomUUID().slice(0, 8)}`);
  make({
    out,
    version,
    base: "http://127.0.0.1:1",
    mode: "rehearsal",
    app: standInApp(fs.mkdtempSync(path.join(root, `src-${version}-`)), version, body),
    arch: "universal",
    signingKey: key,
    keys: KEYS,
  });
  return out;
}

const STOPPED_HINT =
  "Baoboo was stopped for this update. Paste the verified install command from the Baoboo Add page to try again.";
const docroot = path.join(root, "docroot.txt");
const publish = (dir) => fs.writeFileSync(docroot, dir);
let server, base, r1;
beforeAll(async () => {
  r1 = release("1.2.3");
  publish(r1);
  server = spawn(process.execPath, [path.join(here, "../static-server.mjs"), docroot], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  base = await new Promise((ok) =>
    server.stdout.once("data", (b) => ok(`http://127.0.0.1:${/port (\d+)/.exec(String(b))[1]}`)),
  );
});
afterAll(() => {
  server?.kill();
  fs.rmSync(root, { recursive: true, force: true });
});

function newHome() {
  const home = path.join(fs.realpathSync(fs.mkdtempSync(path.join(root, "h-"))), "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, "fake-launchctl"),
    `#!/bin/sh\necho "$*" >> "$HOME/launchctl.log"\nexit 0\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(home, "kc-item"), "");
  fs.writeFileSync(
    path.join(home, "fake-security"),
    `#!/bin/sh
echo "$*" >> "$HOME/security.log"
item="$HOME/kc-item"; case "$3" in *.owner-device) item="$HOME/kc-device" ;; esac
case "$1" in
  find-generic-password) [ ! -f "$HOME/kc-rc" ] || exit "$(cat "$HOME/kc-rc")"; [ -e "$item" ] && exit 0; echo "${NOT_FOUND}" >&2; exit 44 ;;
  delete-generic-password) [ -e "$HOME/kc-keep" ] && exit 1; [ -e "$item" ] || { echo "${NOT_FOUND}" >&2; exit 44; }; rm -f "$item"; exit 0 ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  return home;
}
function install(home, o = {}) {
  const script = path.join(path.dirname(home), "install-macos.sh");
  const stub = path.join(path.dirname(home), "stub-launchctl");
  fs.writeFileSync(
    stub,
    `#!/bin/sh\necho "$@" >> '${path.join(home, "launchctl.log")}'\nexit 0\n`,
    { mode: 0o755 },
  );
  const baked = bakeSigned(SCRIPT, { base, keys: KEYS });
  if (!baked.includes("/bin/launchctl bootout"))
    throw new Error("the installer no longer calls /bin/launchctl bootout");
  fs.writeFileSync(
    script,
    stubRemaining(baked.replaceAll("/bin/launchctl bootout", `'${stub}' bootout`)),
  );
  const runsBefore = runCalls(home);
  const r = spawnSync("/bin/sh", [script, ...(o.args ?? [])], {
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
    input: "",
    env: {
      PATH: safePath(o.path ?? SYS),
      HOME: home,
      SHELL: o.shell ?? "/bin/zsh",
      TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
      BAOBOO_SHARED_APPS: path.join(home, "shared-apps"),
      BAOBOO_LAUNCHCTL: path.join(home, "fake-launchctl"),
      BAOBOO_SECURITY: path.join(home, "fake-security"),
      ...(o.env ?? {}),
    },
  });
  if ((o.args ?? []).includes("--uninstall"))
    expect(runCalls(home), "an uninstall starts no background program").toEqual(runsBefore);
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
const rawNodeLog = (home) => read(path.join(home, "app-node.log"));
const isVersionProbe = (l) => /\/\.baoboo-install\.[^/]+\/Baoboo\.app\/.* --version(\||$)/.test(l);
const isReadyProbe = (l) => / status --ready --expect [^|]*(\||$)/.test(l);
const nodeLog = (home) => {
  const raw = rawNodeLog(home).split("\n");
  for (const l of raw.filter(isReadyProbe)) {
    const m = /^([^|]+)\|.* status --ready --expect ([^\s|]+) --report(\||$)/.exec(l);
    expect(m, "readiness probe requested the typed protocol").not.toBeNull();
    expect(m && m[2], `readiness asks for the version that runs it: ${l}`).toBe(m && m[1]);
  }
  return raw.filter((l) => !isVersionProbe(l) && !isReadyProbe(l)).join("\n");
};
const runCalls = (home) =>
  rawNodeLog(home)
    .split("\n")
    .filter((l) => / run(\||$)/.test(l));
const app = (home) => path.join(home, "Applications/Baoboo.app");
const node = (home) => path.join(app(home), "Contents/MacOS/baoboo-node");
const main = (home) => path.join(app(home), "Contents/Resources/sidecar/main.mjs");
const launcher = (home) => path.join(home, ".local/bin/baoboo");
const ITEM = "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist";
function runner(home, o = {}) {
  const hold = o.lock
    ? `mkdir -p "$HOME/.baoboo"; printf '{"pid":%s}' $$ > "$HOME/.baoboo/runner.lock"; /usr/bin/sqlite3 "$HOME/.baoboo/runner.lock.db" "BEGIN EXCLUSIVE" "CREATE TABLE IF NOT EXISTS p(x)" ".system sleep 90" >/dev/null 2>&1 & `
    : "";
  const c = spawn("/bin/sh", ["-c", `${hold}sleep 90; :`, node(home), main(home), "run"], {
    stdio: "ignore",
    detached: true,
    env: { HOME: home, PATH: SYS },
  });
  return {
    alive: () => {
      const r = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(c.pid)], { encoding: "utf8" });
      return r.status === 0 && !r.stdout.trim().startsWith("Z");
    },
    stop: () => {
      try {
        process.kill(-c.pid, "SIGKILL");
      } catch {
      }
    },
  };
}
function loginItem(home) {
  fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ITEM),
    `<plist><dict><key>ProgramArguments</key><array>\n    <string>${node(home)}</string>\n    <string>${main(home)}</string>\n    <string>run</string>\n  </array></dict></plist>\n`,
  );
}

describe.skipIf(process.platform !== "darwin")(
  "an update stops Baoboo before it replaces the app",
  () => {
    it("Baoboo running from the app is stopped (by the old version) before the files change, and the command to start it is said", () => {
      const home = newHome();
      install(home);
      const bg = runner(home);
      try {
        publish(release("1.3.0"));
        const r = install(home);
        publish(r1);
        expect(r.code, r.out).toBe(0);
        const log = nodeLog(home).trim().split("\n");
        expect(log).toContain(`1.2.3|${main(home)} run --stop`);
        expect(bg.alive()).toBe(false);
        expect(r.out).toContain(
          `Your AIs paused for the update. Open Baoboo from ${path.dirname(app(home))} (or Spotlight) to wake them up.`,
        );
      } finally {
        bg.stop();
      }
    });

    it("an app that can't be replaced after Baoboo was stopped still says the command that starts the old version", () => {
      const home = newHome();
      install(home);
      const bg = runner(home);
      try {
        publish(release("1.3.0"));
        spawnSync("/usr/bin/chflags", ["uchg", app(home)]);
        const r = install(home);
        spawnSync("/usr/bin/chflags", ["nouchg", app(home)]);
        publish(r1);
        expect(r.code, r.out).toBe(1);
        expect(bg.alive()).toBe(false);
        expect(r.out).toContain(STOPPED_HINT);
        expect(r.out).not.toContain(node(home));
        expect(read(path.join(app(home), "Contents/Info.plist"))).toContain(
          "<string>1.2.3</string>",
        );
      } finally {
        spawnSync("/usr/bin/chflags", ["nouchg", app(home)]);
        bg.stop();
      }
    });

    it("residual: closing the window (a signal) while Baoboo is being stopped still says the command that starts the old version", async () => {
      const home = newHome();
      const mark = path.join(home, "stopping");
      publish(
        release("1.2.3", `case "$*" in *" run --stop") : > '${mark}'; sleep 4; exit 1 ;; esac`),
      );
      install(home);
      const bg = runner(home);
      try {
        publish(release("1.3.2"));
        const script = path.join(path.dirname(home), "install-macos.sh");
        let out = "";
        const c = spawn("/bin/sh", [script], {
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: safePath(SYS),
            HOME: home,
            SHELL: "/bin/zsh",
            TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
            BAOBOO_SHARED_APPS: path.join(home, "shared-apps"),
            BAOBOO_LAUNCHCTL: path.join(home, "fake-launchctl"),
            BAOBOO_SECURITY: path.join(home, "fake-security"),
          },
        });
        c.stdout.on("data", (d) => (out += d));
        c.stderr.on("data", (d) => (out += d));
        const end = new Promise((res) => c.on("close", res));
        for (let i = 0; i < 300 && !fs.existsSync(mark); i++) await sleep(100);
        expect(fs.existsSync(mark), out).toBe(true);
        c.kill("SIGTERM");
        await end;
        expect(out).toContain(STOPPED_HINT);
        expect(out).not.toContain(node(home));
      } finally {
        publish(r1);
        bg.stop();
      }
    });

    it("a signal while the first download is stalled ends the run with 143 and no shell error", async () => {
      const home = newHome();
      const stall = net.createServer(() => {});
      await new Promise((ok) => stall.listen(0, "127.0.0.1", ok));
      try {
        const script = path.join(path.dirname(home), "install-stalled.sh");
        fs.writeFileSync(
          script,
          stubRemaining(
            bakeSigned(SCRIPT, { base: `http://127.0.0.1:${stall.address().port}`, keys: KEYS }),
          ),
        );
        let out = "";
        const c = spawn("/bin/sh", [script], {
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: safePath(SYS),
            HOME: home,
            SHELL: "/bin/zsh",
            TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
            BAOBOO_SHARED_APPS: path.join(home, "shared-apps"),
            BAOBOO_LAUNCHCTL: path.join(home, "fake-launchctl"),
            BAOBOO_SECURITY: path.join(home, "fake-security"),
            BAOBOO_FETCH_MAX_SECONDS: "5",
          },
        });
        c.stdout.on("data", (d) => (out += d));
        c.stderr.on("data", (d) => (out += d));
        const end = new Promise((res) => c.on("close", (code) => res(code)));
        await sleep(1500);
        c.kill("SIGTERM");
        const code = await end;
        expect(out).not.toMatch(/unbound variable|line \d+:/);
        expect(code, out).toBe(143);
      } finally {
        stall.close();
      }
    });

    it("the swap itself is not interrupted by a signal (a half-replaced app is never announced as the old one)", () => {
      const i = SCRIPT.indexOf("trap '' INT TERM HUP");
      const j = SCRIPT.indexOf("SWAPPED=yes;");
      expect(i).toBeGreaterThan(0);
      expect(j).toBeGreaterThan(i);
      const between = SCRIPT.slice(i, j);
      expect(between).toContain('mv "$SRC" "$AT"');
      expect(between).toContain('mv "$AT" "$BACKUP"');
    });

    it("when it can't be stopped, nothing changes: the old app stays and keeps running, and it says why", () => {
      publish(
        release("1.2.3", 'case "$*" in *" run --stop") echo "it is still busy"; exit 1 ;; esac'),
      );
      const home = newHome();
      install(home);
      const bg = runner(home);
      try {
        publish(release("1.3.1"));
        const r = install(home);
        publish(r1);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain("it is still busy");
        expect(r.out).toContain("Baoboo couldn't confirm that the old copy stopped.");
        expect(r.out).toContain(
          "After it stops, paste the verified install command from the Baoboo Add page again.",
        );
        expect(r.out).not.toContain(node(home));
        expect(read(path.join(app(home), "Contents/Info.plist"))).toContain(
          "<string>1.2.3</string>",
        );
        expect(bg.alive()).toBe(true);
      } finally {
        bg.stop();
      }
    });

    it("a login item that does not start again shows what went wrong and the exact command", () => {
      const home = newHome();
      install(home);
      loginItem(home);
      publish(release("1.3.2", `${STOPS}\n${FAILED_SERVICE}`));
      const r = install(home);
      publish(r1);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("launchctl: Input/output error");
      expect(r.out).toContain(
        `Baoboo couldn't load its background job. To try again, run:\n  '${launcher(home)}' service install`,
      );
    });
  },
);

describe.skipIf(process.platform !== "darwin")(
  "uninstall without the app, and --delete-keys",
  () => {
    it("the app already in the Trash: its own program still takes back the login item and tools", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".Trash"));
      fs.renameSync(app(home), path.join(home, ".Trash/Baoboo.app"));
      const r = install(home, { args: ["--uninstall"] });
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).toBe(
        `1.2.3|${path.join(home, ".Trash/Baoboo.app/Contents/Resources/sidecar/main.mjs")} uninstall\n`,
      );
    });

    it("the app gone for good: the login item is unloaded and removed, Baoboo is stopped, and the tool commands are said", () => {
      const home = newHome();
      install(home);
      loginItem(home);
      const bg = runner(home, { lock: true });
      try {
        fs.rmSync(app(home), { recursive: true });
        spawnSync("/bin/sleep", ["1"]);
        const r = install(home, { args: ["--uninstall"] });
        expect(r.code, r.out).toBe(0);
        expect(fs.existsSync(path.join(home, ITEM))).toBe(false);
        expect(read(path.join(home, "launchctl.log"))).toContain("bootout");
        expect(bg.alive()).toBe(false);
        expect(r.out).toContain(
          "To remove Baoboo from the usual user settings of Claude Code and Codex, run:\n  claude mcp remove --scope user baoboo\n  codex mcp remove baoboo",
        );
      } finally {
        bg.stop();
      }
    });

    it("a program that only looks like Baoboo (same words on its command line, no lock) is never stopped; it is named instead", () => {
      const home = newHome();
      install(home);
      const fake = runner(home);
      try {
        fs.rmSync(app(home), { recursive: true });
        const r = install(home, { args: ["--uninstall"] });
        expect(r.code, r.out).toBe(0);
        expect(fake.alive()).toBe(true);
        expect(r.out).toContain(
          "Baoboo may still run from the removed app. Open Activity Monitor and check which Baoboo process is still running before quitting it.",
        );
      } finally {
        fake.stop();
      }
    });

    it("--delete-keys: the program deletes the keys (it asks), then the app's sign-in goes from the Keychain", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo"));
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).toBe(`1.2.3|${main(home)} uninstall --delete-keys\n`);
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
      expect(read(path.join(home, "security.log"))).toBe(
        "delete-generic-password -s com.heybaoboo.desktop -a session-token\nfind-generic-password -s com.heybaoboo.desktop -a session-token\nlist-keychains\ndelete-generic-password -s com.heybaoboo.desktop.owner-device -a session-token\nfind-generic-password -s com.heybaoboo.desktop.owner-device -a session-token\nlist-keychains\n",
      );
    });

    it("--delete-keys answered no: the keys stay, so the sign-in stays too", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo"));
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.code, r.out).toBe(1);
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(true);
      expect(fs.existsSync(path.join(home, "security.log"))).toBe(false);
    });

    const rec = (home) => path.join(home, "Library/Application Support/com.heybaoboo.install");
    const kept = (home) =>
      fs.existsSync(path.join(rec(home), "Baoboo.installed")) &&
      fs.existsSync(path.join(rec(home), "install-macos.sh"));
    it("--delete-keys answered no: the data is still there, the record and helper stay, and it does not say it failed to remove", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo"));
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain(`Baoboo kept ${path.join(home, ".baoboo")}.`);
      expect(r.out).not.toContain("couldn't remove ~/.baoboo");
      expect(r.out).not.toContain("reinstall");
      expect(kept(home)).toBe(true);
      expect(fs.existsSync(app(home))).toBe(true);
    });
    it("--delete-keys with a Keychain item that stays: says so, and keeps the record", () => {
      const home = newHome();
      install(home);
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      fs.writeFileSync(path.join(home, "kc-keep"), "");
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain("couldn't remove the app's sign-in from your Keychain");
      expect(r.out).not.toContain("Removed the app's sign-in");
      expect(r.out).toContain("Removal is incomplete.");
      expect(kept(home)).toBe(true);
    });
    it("--delete-keys with a Keychain that cannot be asked: never 'gone', the record stays", () => {
      const home = newHome();
      install(home);
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      fs.writeFileSync(path.join(home, "kc-rc"), "51");
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain(
        "couldn't confirm whether its sign-in was removed from your Keychain",
      );
      expect(r.out).toContain("Removal is incomplete.");
      expect(kept(home)).toBe(true);
    });
    it("a plain uninstall with a Keychain that cannot be asked says it could not check, not that the sign-in is here or gone", () => {
      const home = newHome();
      install(home);
      fs.writeFileSync(path.join(home, "kc-rc"), "51");
      const r = install(home, { args: ["--uninstall"] });
      expect(r.out).toContain(
        "Baoboo couldn't check whether its Keychain sign-in or device key is still here.",
      );
      expect(r.out).toContain("Open Keychain Access and check for Baoboo's session-token item.");
      expect(r.out).not.toContain("still in your Keychain");
      expect(r.out).not.toContain("Removed the app's sign-in");
      expect(kept(home)).toBe(true);
    });
    it("the program says it could not delete everything (exit 3): the record stays, its sentence is the message", () => {
      const home = newHome();
      install(home);
      fs.writeFileSync(
        node(home),
        `#!/bin/sh\ncase "$*" in *--delete-keys*) echo "Baoboo couldn't delete all of the folder."; printf 'home=%s\\nverdict=incomplete\\nleft=x\\n' "$HOME/.baoboo" > "$BAOBOO_UNINSTALL_RESULT"; exit 3;; esac\nexit 0\n`,
        { mode: 0o755 },
      );
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain("Baoboo couldn't delete all of the folder.");
      expect(r.out).not.toMatch(/Removed .*\.baoboo/);
      expect(kept(home)).toBe(true);
      expect(fs.existsSync(app(home))).toBe(true);
    });
    it("no result file, or a verdict that is not one of the five, counts as incomplete (exit 3 or 0 alike)", () => {
      for (const body of [
        'case "$*" in *--delete-keys*) exit 0;; esac\nexit 0\n',
        'case "$*" in *--delete-keys*) exit 3;; esac\nexit 0\n',
        `case "$*" in *--delete-keys*) printf 'home=%s\\nverdict=deleted; rm -rf x\\n' "$HOME/.baoboo" > "$BAOBOO_UNINSTALL_RESULT";; esac\nexit 0\n`,
      ]) {
        const home = newHome();
        install(home);
        fs.writeFileSync(node(home), `#!/bin/sh\n${body}`, { mode: 0o755 });
        const r = install(home, { args: ["--uninstall", "--delete-keys"] });
        expect(kept(home), r.out).toBe(true);
        expect(fs.existsSync(app(home))).toBe(true);
        expect(fs.existsSync(path.join(home, "security.log"))).toBe(false);
      }
    });
    it("--delete-keys with no removal program: says so and keeps the record", () => {
      const home = newHome();
      install(home);
      fs.rmSync(app(home), { recursive: true });
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain(
        "couldn't find its removal program, so it did not remove its data or its Keychain sign-in",
      );
      expect(r.out).toContain(
        "To delete them, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys.",
      );
      expect(r.code).toBe(1);
      expect(kept(home)).toBe(true);
      expect(fs.existsSync(launcher(home))).toBe(true);
    });

    it("a refused folder (empty, or a link) is never offered again and never called kept; with --delete-keys everything stays", () => {
      for (const kind of ["empty", "link"]) {
        const home = newHome();
        install(home);
        if (kind === "empty") fs.mkdirSync(path.join(home, ".baoboo"));
        else {
          fs.mkdirSync(path.join(home, "elsewhere"));
          fs.symlinkSync(path.join(home, "elsewhere"), path.join(home, ".baoboo"));
        }
        fs.writeFileSync(path.join(home, "verdict-refused"), "");
        const r = install(home, { args: ["--uninstall"] });
        expect(r.out).not.toContain(path.join(home, ".baoboo"));
        const d = install(home, { args: ["--uninstall", "--delete-keys"] });
        expect(d.code).toBe(1);
        expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(true);
      }
      const home = newHome();
      install(home);
      fs.writeFileSync(path.join(home, "verdict-refused"), "");
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.code, r.out).toBe(1);
      expect(kept(home)).toBe(true);
      expect(fs.existsSync(app(home))).toBe(true);
      expect(fs.existsSync(path.join(home, "security.log"))).toBe(false);
    });

    it("a different BAOBOO_HOME is the folder the removal looks at and names", () => {
      const home = newHome();
      install(home);
      const other = path.join(home, "other-baoboo");
      fs.mkdirSync(path.join(other, "agents"), { recursive: true });
      fs.writeFileSync(path.join(other, "config.yaml"), "x: 1\n");
      fs.mkdirSync(path.join(home, ".baoboo"));
      const r = install(home, { args: ["--uninstall"], env: { BAOBOO_HOME: other } });
      expect(r.out).toContain(`Baoboo kept your data in ${other}`);
      expect(r.out).not.toContain(path.join(home, ".baoboo"));
    });

    it("a plain uninstall says the exact way to delete what it kept", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo", "agents"), { recursive: true });
      fs.writeFileSync(path.join(home, ".baoboo", "config.yaml"), "x: 1\n");
      const r = install(home, { args: ["--uninstall"] });
      expect(r.out).toContain(
        `Baoboo kept your data in ${path.join(home, ".baoboo")}, its sign-in in your Keychain. To delete it later, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys.`,
      );
      expect(r.out.match(/To delete it later/g)).toHaveLength(1);
      expect(kept(home)).toBe(true);
      expect(r.out).not.toContain("Removal is incomplete");
      expect(read(path.join(home, "security.log"))).toBe(
        "find-generic-password -s com.heybaoboo.desktop -a session-token\nfind-generic-password -s com.heybaoboo.desktop.owner-device -a session-token\nlist-keychains\n",
      );
    });

    const ALL = path.join(root, "unused");
    void ALL;
    it("each verdict: only 'deleted' goes on; the others stop with everything in place and the same command then succeeds", () => {
      for (const v of ["deleted", "kept", "declined", "refused", "incomplete", "none"]) {
        const home = newHome();
        install(home);
        fs.mkdirSync(path.join(home, ".baoboo"));
        fs.writeFileSync(path.join(home, "answer-yes"), "");
        fs.writeFileSync(path.join(home, `verdict-${v}`), "");
        const r = install(home, { args: ["--uninstall", "--delete-keys"] });
        if (v === "deleted") {
          expect(fs.existsSync(app(home)), v).toBe(false);
          expect(kept(home), v).toBe(false);
          continue;
        }
        expect(fs.existsSync(app(home)), v).toBe(true);
        expect(kept(home), v).toBe(true);
        expect(fs.existsSync(path.join(home, "security.log")), v).toBe(false);
        expect(r.out, v).not.toMatch(/reinstall/i);
        fs.rmSync(path.join(home, `verdict-${v}`));
        fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
        const again = install(home, { args: ["--uninstall", "--delete-keys"] });
        expect(again.code, again.out).toBe(0);
        expect(fs.existsSync(app(home)), v).toBe(false);
        expect(kept(home), v).toBe(false);
        expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
      }
    });

    it("declined: the question was answered no, so the app stays and a second run that says yes finishes", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo"));
      const r = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(r.out).toContain("Baoboo kept");
      expect(fs.existsSync(app(home))).toBe(true);
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      const again = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(again.code, again.out).toBe(0);
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
      expect(fs.existsSync(app(home))).toBe(false);
    });

    it("a plain uninstall, then reinstall, then --uninstall --delete-keys: the later command really deletes what was kept", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo", "agents"), { recursive: true });
      fs.writeFileSync(path.join(home, ".baoboo", "config.yaml"), "x: 1\n");
      const plain = install(home, { args: ["--uninstall"] });
      expect(plain.out).toContain(
        "To delete it later, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys.",
      );
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(true);
      expect(kept(home)).toBe(true);
      publish(r1);
      const re = install(home);
      expect(re.code, re.out).toBe(0);
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      const gone = install(home, { args: ["--uninstall", "--delete-keys"] });
      expect(gone.code, gone.out).toBe(0);
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
      expect(read(path.join(home, "security.log"))).toContain("delete-generic-password");
    });

    it("a BAOBOO_HOME with .. in it is named as the program gave it; the script never works it out itself", () => {
      const home = newHome();
      install(home);
      const real = path.join(home, "real");
      fs.mkdirSync(path.join(real, "agents"), { recursive: true });
      fs.symlinkSync(real, path.join(home, "alias"));
      const odd = `${path.join(home, "alias")}/../real`;
      const r = install(home, { args: ["--uninstall"], env: { BAOBOO_HOME: odd } });
      expect(r.out).toContain(`Baoboo kept your data in ${odd}`);
      expect(fs.existsSync(real)).toBe(true);
    });

    it("the new app is checked at its live path before the old one is dropped: a folder that appears at the destination keeps the recovery files", () => {
      const home = newHome();
      install(home);
      const bin = path.join(home, "wrapbin");
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, "mv"),
        `#!/bin/sh\nfor a; do last=$a; done\ncase "$1" in */Baoboo.app) case "$last" in "${app(home)}") [ -e "$HOME/mv-done" ] || { touch "$HOME/mv-done"; mkdir "$last"; } ;; esac ;; esac\nexec /bin/mv "$@"\n`,
        { mode: 0o755 },
      );
      publish(release("1.3.0"));
      const r = install(home, { path: `${bin}:${SYS}` });
      publish(r1);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(/couldn't (restore|confirm)/);
      expect(r.out).not.toContain("Baoboo is now version");
      const found = spawnSync(
        "/usr/bin/find",
        [path.dirname(home), "-name", "previous.app", "-maxdepth", "6"],
        { encoding: "utf8" },
      );
      expect(found.stdout).toContain("previous.app");
    });

    const NO_REPORT =
      "This copy of Baoboo couldn't report what was removed. Install the current version with the Terminal command from the Baoboo page, then run the removal command again.";
    it("a program that exits 0 and writes no result changes nothing, plain or --delete-keys, and says so", () => {
      for (const word of ["none", "weird"]) {
        for (const args of [["--uninstall"], ["--uninstall", "--delete-keys"]]) {
          const home = newHome();
          install(home);
          fs.mkdirSync(path.join(home, ".baoboo"));
          fs.writeFileSync(path.join(home, `verdict-${word}`), "");
          const r = install(home, { args });
          const why = `${word} ${args.join(" ")}: ${r.out}`;
          expect(r.code, why).not.toBe(0);
          expect(r.out, why).toContain(NO_REPORT);
          expect(fs.existsSync(app(home)), why).toBe(true);
          expect(fs.existsSync(launcher(home)), why).toBe(true);
          expect(kept(home), why).toBe(true);
          expect(fs.existsSync(path.join(home, ".baoboo")), why).toBe(true);
        }
      }
    });

    it("the app goes last: after a failed step the program is still there and the same command then finishes", () => {
      const home = newHome();
      install(home);
      fs.writeFileSync(path.join(home, "record-cli"), "");
      const rec2 = path.join(rec(home), "Baoboo.installed");
      fs.writeFileSync(rec2, fs.readFileSync(rec2, "utf8").replace(/^cli=.*$/m, "cli=yes"));
      const bin = path.join(home, "npmbin");
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, "npm"),
        '#!/bin/sh\n[ -f "$HOME/npm-ok" ] || exit 1\nexit 0\n',
        {
          mode: 0o755,
        },
      );
      const first = install(home, { args: ["--uninstall"], path: `${bin}:${SYS}` });
      expect(first.code, first.out).toBe(1);
      expect(first.out).toContain("npm uninstall -g baoboo-cli");
      expect(fs.existsSync(app(home)), "the app is still there").toBe(true);
      expect(fs.existsSync(node(home))).toBe(true);
      expect(kept(home)).toBe(true);
      fs.writeFileSync(path.join(home, "npm-ok"), "");
      fs.writeFileSync(path.join(home, "kc-rc"), "44");
      const again = install(home, { args: ["--uninstall"], path: `${bin}:${SYS}` });
      expect(again.code, again.out).toBe(0);
      expect(fs.existsSync(app(home))).toBe(false);
      expect(kept(home)).toBe(false);
    });

    it("a launcher that is not executable is not passed to the program as the baoboo command", () => {
      const home = newHome();
      install(home);
      fs.chmodSync(launcher(home), 0o644);
      fs.writeFileSync(
        path.join(app(home), "Contents/MacOS/baoboo-node"),
        `#!/bin/sh\nprintf 'L=%s\\n' "$BAOBOO_LAUNCHER" >> "$HOME/launcher-seen.log"\n${STOPS}\n${DELETES}\nexit 0\n`,
        { mode: 0o755 },
      );
      install(home, { args: ["--uninstall"] });
      expect(read(path.join(home, "launcher-seen.log"))).toBe("L=\n");
    });

    it("a program that stopped the removal is a failure the shell can see (declined and refused too)", () => {
      for (const v of ["declined", "refused", "incomplete"]) {
        const home = newHome();
        install(home);
        fs.mkdirSync(path.join(home, ".baoboo"));
        fs.writeFileSync(path.join(home, `verdict-${v}`), "");
        const r = install(home, { args: ["--uninstall", "--delete-keys"] });
        expect(r.code, `${v}: ${r.out}`).toBe(1);
      }
    });

    it("a plain removal with nothing left removes the record and the helper too", () => {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, "empty-keychain-note"));
      fs.writeFileSync(path.join(home, "kc-rc"), "44");
      const r = install(home, { args: ["--uninstall"] });
      expect(r.code, r.out).toBe(0);
      expect(kept(home)).toBe(false);
    });

    it("in the shared Applications folder, a folder that appears where the new files go is noticed and nothing is deleted", () => {
      const home = newHome();
      const shared = path.join(home, "shared-apps");
      fs.mkdirSync(shared);
      standInApp(shared, "1.2.3", `${STOPS}\n${DELETES}`);
      const bin = path.join(home, "wrapbin");
      fs.mkdirSync(bin);
      const live = path.join(shared, "Baoboo.app/Contents");
      fs.writeFileSync(
        path.join(bin, "mv"),
        `#!/bin/sh\nfor a; do last=$a; done\ncase "$1" in */Baoboo.app/Contents) case "$last" in "${live}") [ -e "$HOME/mv-done" ] || { touch "$HOME/mv-done"; mkdir "$last"; } ;; esac ;; esac\nexec /bin/mv "$@"\n`,
        { mode: 0o755 },
      );
      publish(release("1.3.0"));
      const r = install(home, { path: `${bin}:${SYS}`, env: { BAOBOO_SHARED_APPS: shared } });
      publish(r1);
      expect(fs.existsSync(path.join(home, "mv-done")), `the wrapper ran: ${r.out}`).toBe(true);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).not.toContain("Baoboo is now version");
      const keep = /Keep (\S+) and contact/.exec(r.out)?.[1] ?? "";
      expect(keep, r.out).toContain("previous");
      expect(fs.existsSync(path.join(keep, "MacOS/baoboo-node"))).toBe(true);
    });

    it("New 6: the program is told the baoboo command's path only when this installer's own launcher is there", () => {
      expect(SCRIPT).toMatch(
        /own_launcher\(\) \{ \[ -f "\$LAUNCHER" \] && \[ -x "\$LAUNCHER" \] && \[ ! -L "\$LAUNCHER" \]/,
      );
      expect(SCRIPT).toContain('-u BAOBOO_LAUNCHER BAOBOO_ENTRY="$APP_MAIN"');
    });
  },
);

function inShell(home, argv) {
  const r = spawnSync(
    argv[0],
    [...argv.slice(1), "-c", 'printf "%s\\n%s\\n" "$(command -v baoboo)" "$PATH"'],
    {
      encoding: "utf8",
      env: { HOME: home, PATH: SYS, TERM: "dumb", USER: os.userInfo().username },
      input: "",
    },
  );
  const [found, p] = r.stdout.trim().split("\n").slice(-2);
  return { found, first: (p ?? "").split(":")[0] };
}

describe.skipIf(process.platform !== "darwin")(
  "every new terminal finds the command, first",
  () => {
    it.each([
      ["zsh", "/bin/zsh", [["/bin/zsh", "-l"], ["/bin/zsh", "-i"], ["/bin/zsh"]]],
      [
        "bash",
        "/bin/bash",
        [
          ["/bin/bash", "-l"],
          ["/bin/bash", "-i"],
        ],
      ],
    ])(
      "%s, login and non-login shells (after macOS's path_helper, before Homebrew's folders)",
      (_n, shell, shells) => {
        const home = newHome();
        const r = install(home, { shell });
        expect(r.code, r.out).toBe(0);
        for (const argv of shells) {
          const s = inShell(home, argv);
          if (argv.length === 1) continue;
          expect(s.found, argv.join(" ")).toBe(launcher(home));
          expect(s.first, argv.join(" ")).toBe(path.join(home, ".local/bin"));
        }
        const gone = install(home, { shell, args: ["--uninstall"] });
        expect(gone.code, gone.out).toBe(0);
        for (const f of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".bashrc"])
          expect(read(path.join(home, f)), f).not.toContain(LINE);
      },
    );

    it("a line an older installer put in .zshenv moves (behind path_helper it came after /usr/local/bin); the owner's own lines stay", () => {
      const home = newHome();
      fs.writeFileSync(path.join(home, ".zshenv"), `export KEEP=1\n\n${LINE}\n`);
      const r = install(home, { path: `${path.join(home, ".local/bin")}:${SYS}` });
      expect(r.code, r.out).toBe(0);
      expect(read(path.join(home, ".zshenv"))).not.toContain(LINE);
      expect(read(path.join(home, ".zshenv"))).toContain("export KEEP=1");
      expect(inShell(home, ["/bin/zsh", "-l"]).first).toBe(path.join(home, ".local/bin"));
    });

    it("a shell it can't set up gets the exact line to add", () => {
      const home = newHome();
      const r = install(home, { shell: "/opt/homebrew/bin/fish" });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(
        `add this line to your shell's settings file:\n  export PATH="${path.join(home, ".local/bin")}:$PATH"`,
      );
    });
  },
);

describe.skipIf(process.platform !== "darwin")("removal that leaves data or a person stuck", () => {
  const recDir = (home) => path.join(home, "Library/Application Support/com.heybaoboo.install");
  const recKept = (home) =>
    fs.existsSync(path.join(recDir(home), "Baoboo.installed")) &&
    fs.existsSync(path.join(recDir(home), "install-macos.sh"));
  const APP_LOGIN = "Library/LaunchAgents/Baoboo.plist";
  const appLogin = (home, appPath = app(home)) => {
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    fs.writeFileSync(
      path.join(home, APP_LOGIN),
      `<plist><dict><key>ProgramArguments</key><array>\n    <string>${path.join(appPath, "Contents/MacOS/baoboo-desktop")}</string>\n  </array></dict></plist>\n`,
    );
  };
  const NEXT = "Check which folder Baoboo uses. Then run the removal command again.";

  it("2: after 'refused' the record and the helper stay, the only next step is the folder check, and install-again is never said", () => {
    for (const args of [["--uninstall"], ["--uninstall", "--delete-keys"]]) {
      const home = newHome();
      install(home);
      fs.mkdirSync(path.join(home, ".baoboo"));
      fs.writeFileSync(path.join(home, "verdict-refused"), "");
      const r = install(home, { args });
      expect(r.out, args.join(" ")).toContain(NEXT);
      expect(r.out).not.toMatch(/install Baoboo again/);
      expect(recKept(home), r.out).toBe(true);
      expect(r.code).toBe(args.length === 1 ? 0 : 1);
    }
  });

  it("4: an incomplete app is one sentence: move it to the Trash, install again, then the same command", () => {
    const SENTENCE =
      "The Baoboo app in Applications is incomplete. Move it to the Trash, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command again.";
    let home = newHome();
    install(home);
    fs.rmSync(main(home));
    let r = install(home, { args: ["--uninstall", "--delete-keys"] });
    expect(r.out).toContain(SENTENCE);
    expect(r.out).not.toContain("did not remove its data");
    expect(r.code).toBe(1);
    expect(recKept(home)).toBe(true);
    home = newHome();
    install(home);
    fs.writeFileSync(path.join(home, "answer-yes"), "");
    const bin = path.join(home, "wrapbin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "rm"),
      `#!/bin/sh\ncase "$*" in "-rf ${app(home)}") /bin/rm -f "${node(home)}"; exit 1 ;; esac\nexec /bin/rm "$@"\n`,
      { mode: 0o755 },
    );
    r = install(home, { args: ["--uninstall", "--delete-keys"], path: `${bin}:${SYS}` });
    expect(r.out).toContain(SENTENCE);
    expect(r.out).not.toContain("Check that you can write to");
    expect(r.code).toBe(1);
    expect(recKept(home)).toBe(true);
  });

  it("5: the Launch at login item stays when the record names another app that is still there, and goes when that app is gone", () => {
    for (const recordedGone of [false, true]) {
      const home = newHome();
      install(home);
      appLogin(home);
      const other = path.join(home, "Other/Baoboo.app");
      if (!recordedGone) fs.mkdirSync(other, { recursive: true });
      const f = path.join(recDir(home), "Baoboo.installed");
      fs.writeFileSync(
        f,
        fs
          .readFileSync(f, "utf8")
          .replace(/^app=.*$/m, `app=${recordedGone ? path.join(home, "Gone/Baoboo.app") : other}`),
      );
      const r = install(home, { args: ["--uninstall"] });
      expect(r.code, r.out).toBe(0);
      expect(fs.existsSync(app(home)), r.out).toBe(true);
      expect(fs.existsSync(path.join(home, APP_LOGIN)), `recordedGone=${recordedGone}`).toBe(
        recordedGone ? false : true,
      );
    }
    const home = newHome();
    install(home);
    appLogin(home);
    const r = install(home, { args: ["--uninstall"] });
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(app(home))).toBe(false);
    expect(fs.existsSync(path.join(home, APP_LOGIN))).toBe(false);
  });
});

describe.skipIf(process.platform !== "darwin")("upgrade and reinstall", () => {
  const record = (home) =>
    path.join(home, "Library/Application Support/com.heybaoboo.install/Baoboo.installed");
  function previous(version = "0.3.0") {
    const home = newHome();
    standInApp(
      path.dirname(app(home)),
      version,
      'if [ "$2" = run ]; then touch "$HOME/stopped"; fi',
    );
    fs.mkdirSync(path.dirname(record(home)), { recursive: true });
    fs.writeFileSync(record(home), `app=${app(home)}\nversion=${version}\ncli=no\n`);
    fs.mkdirSync(path.join(home, ".baoboo"));
    return home;
  }
  function update(home, body = "", options = {}) {
    publish(release("0.3.1", body));
    try {
      return install(home, options);
    } finally {
      publish(r1);
    }
  }
  const gate = `case "$2" in
    migrate) touch "$HOME/updated" ;;
    service) [ -f "$HOME/updated" ] || { echo "migration required"; exit 3; } ;;
  esac`;
  for (const data of ["format 2", "unrecorded"]) {
    it(`migrates ${data} before the only reload and reports its final result`, () => {
      const home = previous();
      loginItem(home);
      if (data === "format 2")
        fs.writeFileSync(
          path.join(home, ".baoboo/data-version.json"),
          '{"format":2,"state":"complete"}',
        );
      else fs.writeFileSync(path.join(home, ".baoboo/config.yaml"), "version: 1");
      const r = update(home, gate);
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home).match(/migrate|service install/g)).toEqual([
        "migrate",
        "service install",
      ]);
      expect(r.out).toContain("Baoboo loaded its background job.");
      expect(r.out).not.toMatch(/couldn't load|migration required/);
      expect(fs.readdirSync(path.dirname(app(home)))).toEqual(["Baoboo.app"]);
    });
  }

  it("a failed format 2 migration gives recovery steps without trying to reload or claiming completion", () => {
    const home = previous();
    loginItem(home);
    fs.writeFileSync(path.join(home, ".baoboo/data-version.json"), '{"format":2}');
    const r = update(home, 'if [ "$2" = migrate ]; then exit 1; fi');
    expect(r.code, r.out).toBe(1);
    expect(nodeLog(home)).not.toContain("service install");
    expect(r.out).toContain(`'${launcher(home)}' migrate`);
    expect(r.out).not.toContain(`'${launcher(home)}' service install`);
    const trusted = `'${launcher(home)}'`;
    expect(
      r.out
        .split("\n")
        .filter((line) => line.includes(trusted))
        .map((line) => line.slice(line.indexOf(trusted))),
    ).toEqual([`${trusted} migrate`]);
    expect(r.out).not.toMatch(/Done\.|couldn't load|loaded its background job/);
  });

  it("preserves an unrelated folder that arrives while the archive is unpacked", () => {
    const home = previous();
    const bin = path.join(home, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "tar"),
      `#!/bin/sh
/usr/bin/tar "$@" || exit 1
if [ "$1" = -xzf ]; then
  mv "${app(home)}" "${app(home)}.saved"
  mkdir "${app(home)}"
  echo mine > "${app(home)}/notes.txt"
fi\n`,
      { mode: 0o755 },
    );
    const r = update(home, "", { path: `${bin}:${SYS}` });
    expect(r.code, r.out).toBe(1);
    expect(read(path.join(app(home), "notes.txt"))).toBe("mine\n");
  });

  it("passes on the manual npm stop and gives the new launcher's exact run command", () => {
    const home = newHome();
    fs.mkdirSync(path.join(home, ".baoboo"));
    fs.writeFileSync(path.join(home, ".baoboo/config.yaml"), "version: 1");
    const r = update(
      home,
      'if [ "$2" = migrate ]; then echo "Stopped the earlier version of Baoboo that was running."; fi',
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Your AIs paused for the update. Open Baoboo from ");
    expect(nodeLog(home)).not.toContain("service install");
  });

  for (const failure of ["exit 126", "exec sleep 45"]) {
    it(`keeps the active copy running if staged startup fails with ${failure}`, () => {
      const home = previous();
      const bin = path.join(home, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, "ps"),
        `#!/bin/sh
if [ "$1" = -axww ]; then
  [ -f "$HOME/stopped" ] || echo "${node(home)} ${main(home)} run"
else exec /bin/ps "$@"; fi\n`,
        { mode: 0o755 },
      );
      const r = update(home, `if [ "$2" = --version ]; then ${failure}; fi`, {
        path: `${bin}:${SYS}`,
      });
      expect(r.code, r.out).toBe(1);
      expect(rawNodeLog(home)).toContain(" --version");
      expect(fs.existsSync(path.join(home, "stopped"))).toBe(false);
      expect(read(node(home))).toContain("0.3.0");
    });
  }

  it("keeps the previous app and names it when the new login item fails", () => {
    const home = previous();
    loginItem(home);
    const r = update(home, FAILED_SERVICE);
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).toContain(" service install --report");
    expect(nodeLog(home)).not.toContain(" setup");
    expect(runCalls(home)).toEqual([]);
    expect(r.out).toContain(
      `Baoboo couldn't load its background job. To try again, run:\n  '${launcher(home)}' service install`,
    );
    expect(
      r.out.split("\n").filter((line) => line.trim() === `'${launcher(home)}' service install`),
    ).toHaveLength(1);
    const dir = fs
      .readdirSync(path.dirname(app(home)))
      .find((n) => n.startsWith(".baoboo-install."));
    expect(dir, r.out).toBeDefined();
    const backup = path.join(path.dirname(app(home)), dir, "previous.app");
    expect(read(path.join(backup, "Contents/MacOS/baoboo-node"))).toContain("0.3.0");
    expect(r.out).toContain(backup);
  });

  it("refuses the same version below the record without lowering it", () => {
    const home = previous("0.3.1");
    fs.writeFileSync(record(home), read(record(home)).replace("0.3.1", "0.3.2"));
    const r = update(home);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("older than this installer allows");
    expect(r.out).not.toContain("already installed");
    expect(read(record(home))).toContain("version=0.3.2");
  });

  for (const occupant of [
    "notes only",
    "different id",
    "different path",
    "link",
    "linked Contents",
    "dangling link",
  ]) {
    it(`refuses a retained record with ${occupant} and preserves the occupant`, () => {
      const home = previous();
      const target = occupant === "linked Contents" ? path.join(app(home), "Contents") : app(home);
      const plist = path.join(app(home), "Contents/Info.plist");
      if (occupant === "notes only") fs.rmSync(path.dirname(plist), { recursive: true });
      if (occupant === "different id")
        fs.writeFileSync(plist, read(plist).replace("com.heybaoboo.desktop", "example.other"));
      if (occupant === "different path")
        fs.writeFileSync(
          record(home),
          read(record(home)).replace(app(home), "/elsewhere/Baoboo.app"),
        );
      fs.writeFileSync(path.join(target, "notes.txt"), "mine");
      if (occupant.includes("link")) {
        fs.renameSync(target, target + ".saved");
        fs.symlinkSync(target + (occupant === "dangling link" ? ".missing" : ".saved"), target);
      }
      const r = update(home);
      expect(r.code, r.out).toBe(1);
      if (occupant.includes("link")) expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
      expect(
        read(path.join(occupant.includes("link") ? target + ".saved" : target, "notes.txt")),
      ).toBe("mine");
    });
  }
});
