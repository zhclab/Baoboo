// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { make } from "../make-install-files.mjs";
import {
  safeBake,
  safeEnv,
  safePath,
  stubRemaining,
  signStandIn,
  bakeSigned,
} from "./host-safe.mjs";
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-"));
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const other = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const LIMIT_MS = 45_000;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const RUNNER =
  'case "$*" in *" run") sleep "$(cat "$HOME/ready-delay" 2>/dev/null || echo 0)"; [ -f "$HOME/never-ready" ] || : > "$HOME/ready.$$"; sleep 6; rm -f "$HOME/ready.$$"; exit 0 ;; *" status --ready --expect "*) for f in "$HOME"/ready.*; do [ -f "$f" ] && kill -0 "${f##*.}" 2>/dev/null && { printf "%s\\n" "baoboo-readiness-v1 0 ready $fixture_version -"; exit 0; }; done; printf "%s\\n" "baoboo-readiness-v1 1 no_reply - -"; exit 1 ;; esac\n';
const STARTS =
  'case "$*" in *" service install"*) ( "$0" "$1" run </dev/null >/dev/null 2>&1 & ); case "$*" in *" --report") printf "%s\\n" "baoboo-service-v1 0 installed - -" ;; esac ;; esac\n';
function standInApp(dir, version, nodeBody = "") {
  const app = path.join(dir, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents/Resources/sidecar"), { recursive: true });
  fs.writeFileSync(
    path.join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.heybaoboo.desktop</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`,
  );
  fs.writeFileSync(path.join(app, "Contents/MacOS/baoboo-desktop"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(app, "Contents/MacOS/baoboo-node"),
    `#!/bin/sh\nprintf '%s|%s|entry=%s|bin=%s|opts=%s\\n' "${version}" "$*" "$BAOBOO_ENTRY" "\${BAOBOO_BIN:-}" "\${NODE_OPTIONS:-}" >> "$HOME/app-node.log"\nfixture_version="${version}"\n${RUNNER}${nodeBody}\n# like the real program, "uninstall" tells the installer what it did (deleted only with --delete-keys, else kept)\ncase "$*" in *" uninstall --delete-keys"*) v=deleted ;; *" uninstall"*) if [ -d "$HOME/.baoboo" ]; then v=kept; else v=deleted; fi ;; *) v= ;; esac\n[ -z "$v" ] || [ -z "\${BAOBOO_UNINSTALL_RESULT:-}" ] || printf 'home=%s\\nverdict=%s\\n' "$HOME/.baoboo" "$v" > "$BAOBOO_UNINSTALL_RESULT"\ncase "$*" in *" run --stop") pkill -f -- "$0 $1 run\\$" || true ;; esac\n${STARTS}exit 0\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}

function release(version, nodeBody) {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const out = path.join(root, `rel-${crypto.randomUUID().slice(0, 8)}`);
  make({
    out,
    version,
    base: "http://127.0.0.1:1",
    mode: "rehearsal",
    app: standInApp(dir, version, nodeBody),
    arch: "universal",
    signingKey: key,
    keys: KEYS,
  });
  return out;
}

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

function newHome(name = "home") {
  const home = path.join(fs.mkdtempSync(path.join(root, "h-")), name);
  fs.mkdirSync(home, { recursive: true });
  return home;
}
function trapBin(home, names = ["node", "npm", "baoboo"], version = "v22.11.0") {
  const bin = path.join(home, "trap-bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const n of names)
    fs.writeFileSync(
      path.join(bin, n),
      `#!/bin/sh\necho "${n} $*" >> "$HOME/trap.log"\n[ "$1" = "-p" ] && echo 22\necho ${version}\n`,
      { mode: 0o755 },
    );
  return bin;
}
const SYS = "/usr/bin:/bin:/usr/sbin:/sbin";

const WITH_TERMINAL = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    try:
        d = os.read(fd, 65536)
    except OSError:
        break
    if not d:
        break
    os.write(1, d)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

function install(home, o = {}) {
  const script = path.join(path.dirname(home), "install-macos.sh");
  fs.writeFileSync(
    script,
    o.script ?? safeBake(SCRIPT, { base, keys: o.keys ?? KEYS, minVersion: o.minVersion }),
  );
  const args = o.args ?? [];
  const sh = o.piped
    ? ["/bin/sh", "-c", `cat '${script}' | /bin/sh -s -- "$@"`, "sh", ...args]
    : ["/bin/sh", script, ...args];
  const cmd = o.tty ? ["/usr/bin/python3", "-I", "-c", WITH_TERMINAL, ...sh] : sh;
  const runsBefore = runCalls(home);
  const r = spawnSync(cmd[0], cmd.slice(1), {
    encoding: "utf8",
    timeout: LIMIT_MS,
    killSignal: "SIGKILL",
    input: "",
    env: {
      PATH: safePath(o.path ?? SYS),
      HOME: home,
      SHELL: o.shell ?? "/bin/zsh",
      TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
      ...safeEnv(),
      ...(o.env ?? {}),
    },
  });
  if ((o.args ?? []).includes("--uninstall"))
    expect(runCalls(home), "an uninstall starts no background program").toEqual(runsBefore);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, timedOut: r.error?.code === "ETIMEDOUT" };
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
const launcher = (home) => path.join(home, ".local/bin/baoboo");
const appMain = (home) =>
  path.join(home, "Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs");

describe.skipIf(process.platform !== "darwin")("the one-step install command", () => {
  it("no Node.js, no terminal: installs, starts nothing, ends by itself and prints the one next command", () => {
    const home = newHome();
    const r = install(home);
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(launcher(home))).toBe(true);
    expect(nodeLog(home)).toBe("");
    expect(runCalls(home), "an unattended fresh install starts no background program").toEqual([]);
    const last = r.out.trim().split("\n").at(-1);
    expect(last).toBe(`Next, run this in a terminal: '${launcher(home)}' setup`);
  });

  it("with a terminal: goes straight on to pairing, through the app's own program", () => {
    const home = newHome();
    const r = install(home, { tty: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Checking Baoboo setup on this Mac");
    expect(r.out).not.toContain("Next, run this in a terminal");
    expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|entry=${appMain(home)}|bin=|opts=\n`);
  });

  it("`curl … | sh` at a terminal goes straight on to pairing too (the script comes in on stdin, setup reads the terminal)", () => {
    const home = newHome();
    const r = install(home, { tty: true, piped: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Checking Baoboo setup on this Mac");
    expect(r.out).not.toContain("Next, run this in a terminal");
    expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|entry=${appMain(home)}|bin=|opts=\n`);
  });

  it("a setup that does not finish says the one command to try again, and the install reports it", () => {
    publish(release("1.2.4", `case "$*" in *" --version"*) ;; *) exit 7 ;; esac`));
    const home = newHome();
    const r = install(home, { tty: true });
    publish(r1);
    expect(r.code, r.out).toBe(7);
    expect(r.out).toContain(`Setup did not finish. To try again, run: '${launcher(home)}' setup`);
  });

  for (const [name, version] of [
    ["an old Node.js", "v18.20.0"],
    ["Node.js 22", "v22.11.0"],
  ])
    it(`${name} on PATH changes nothing: the same result, and neither node, npm nor baoboo from PATH is run`, () => {
      const home = newHome();
      const bin = trapBin(home, ["node", "npm", "baoboo"], version);
      const r = install(home, { tty: true, path: `${bin}:${SYS}` });
      expect(r.code, r.out).toBe(0);
      expect(read(path.join(home, "trap.log"))).toBe("");
      expect(nodeLog(home)).toBe(
        `1.2.3|${appMain(home)} setup|entry=${appMain(home)}|bin=|opts=\n`,
      );
      const run = spawnSync(launcher(home), ["status"], {
        encoding: "utf8",
        env: { PATH: `${bin}:${SYS}`, HOME: home },
      });
      expect(run.status, run.stderr).toBe(0);
      expect(read(path.join(home, "trap.log"))).toBe("");
      expect(nodeLog(home).trim().split("\n").at(-1)).toContain(`${appMain(home)} status`);
    });

  it("a bad signature stops everything before anything is installed or run", () => {
    const home = newHome();
    const r = install(home, { tty: true, keys: [rawPublicKey(other)] });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(
      "Baoboo couldn't verify the file list's signature. Nothing was installed.",
    );
    expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(false);
    expect(fs.existsSync(launcher(home))).toBe(false);
    expect(rawNodeLog(home)).toBe("");
  });

  it("a folder name with spaces and quotes in HOME works from start to end", () => {
    const home = newHome(`it's a "home" $HOME`);
    const r = install(home, { tty: true });
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).toContain(`${appMain(home)} setup`);
    const run = spawnSync(launcher(home), ["share"], {
      encoding: "utf8",
      env: { PATH: SYS, HOME: home },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(nodeLog(home).trim().split("\n").at(-1)).toContain(`${appMain(home)} share`);
    const piped = install(home);
    const next = piped.out.trim().split("\n").at(-1).replace("Next, run this in a terminal: ", "");
    const pasted = spawnSync("/bin/sh", ["-c", next], {
      encoding: "utf8",
      env: { PATH: SYS, HOME: home },
    });
    expect(pasted.status, pasted.stderr).toBe(0);
    expect(nodeLog(home).trim().split("\n").at(-1)).toContain(`${appMain(home)} setup`);
  });

  it("the launcher drops what could redirect the app's Node.js or the tool entries", () => {
    const home = newHome();
    install(home);
    const run = spawnSync(launcher(home), ["status"], {
      encoding: "utf8",
      env: {
        PATH: SYS,
        HOME: home,
        NODE_OPTIONS: "--require /tmp/evil.js",
        BAOBOO_BIN: "/tmp/evil",
        BAOBOO_ENTRY: "/tmp/evil.mjs",
      },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} status|entry=${appMain(home)}|bin=|opts=\n`);
  });

  it("the command keeps working after an app update, from the same place", () => {
    const home = newHome();
    install(home);
    publish(release("1.3.0"));
    const r = install(home);
    publish(r1);
    expect(r.code, r.out).toBe(0);
    spawnSync(launcher(home), ["mcp"], { env: { PATH: SYS, HOME: home } });
    expect(nodeLog(home).trim().split("\n").at(-1)).toMatch(/^1\.3\.0\|/);
  });

  it("run again at the same version: the launcher and the shell profile stay as they were", () => {
    const home = newHome();
    install(home);
    const profile = path.join(home, ".zprofile");
    const before = [read(launcher(home)), read(profile)];
    const r = install(home);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("already installed");
    expect([read(launcher(home)), read(profile)]).toEqual(before);
    expect(read(profile).match(/added by the Baoboo installer/g)).toHaveLength(1);
  });

  it("PATH: adds one line for a new shell, none when the folder is already on PATH", () => {
    const home = newHome();
    fs.writeFileSync(path.join(home, ".zshenv"), "export KEEP=1\n");
    install(home);
    expect(read(path.join(home, ".zshenv"))).toBe("export KEEP=1\n");
    expect(read(path.join(home, ".zprofile"))).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(read(path.join(home, ".zshrc"))).toContain('export PATH="$HOME/.local/bin:$PATH"');
    const home2 = newHome();
    const r = install(home2, { path: `${path.join(home2, ".local/bin")}:${SYS}` });
    expect(read(path.join(home2, ".zprofile")) + read(path.join(home2, ".zshrc"))).toBe("");
    expect(r.out.trim().split("\n").at(-1)).toBe("Next, run this in a terminal: baoboo setup");
  });

  it("a profile that is a link is not written through", () => {
    const home = newHome();
    const real = path.join(home, "dotfile");
    fs.writeFileSync(real, "# mine\n");
    fs.symlinkSync(real, path.join(home, ".zprofile"));
    const r = install(home);
    expect(r.code, r.out).toBe(0);
    expect(read(real)).toBe("# mine\n");
  });

  it("a baoboo that is not ours is left alone, is never offered, and the command goes in a spare place", () => {
    const home = newHome();
    fs.mkdirSync(path.dirname(launcher(home)), { recursive: true });
    fs.writeFileSync(launcher(home), '#!/bin/sh\necho mine >> "$HOME/foreign.log"\n', {
      mode: 0o755,
    });
    const before = read(launcher(home));
    const r = install(home, { tty: true });
    expect(r.code, r.out).toBe(0);
    expect(read(launcher(home))).toBe(before);
    expect(r.out).toContain("is not Baoboo's");
    const spare = path.join(home, ".baoboo/bin/baoboo");
    const run = spawnSync(spare, ["share"], { encoding: "utf8", env: { PATH: SYS, HOME: home } });
    expect(run.status, run.stderr).toBe(0);
    expect(nodeLog(home).trim().split("\n").at(-1)).toContain(`${appMain(home)} share`);
    expect(read(spare)).toContain(`LAUNCHER='${spare}'`);
    expect(read(path.join(home, "foreign.log"))).toBe("");
    expect(read(path.join(home, ".zprofile"))).toBe("");
    const piped = install(home);
    expect(piped.out.trim().split("\n").at(-1)).toBe(
      `Next, run this in a terminal: '${spare}' setup`,
    );
    const gone = install(home, { args: ["--uninstall"] });
    expect(gone.code, gone.out).toBe(0);
    expect(fs.existsSync(spare)).toBe(false);
    expect(read(launcher(home))).toBe(before);
  });

  it("when the command cannot be written it says so, claims nothing, and the install still finishes", () => {
    const home = newHome();
    fs.writeFileSync(path.join(home, ".local"), "a file where a folder would go\n");
    const r = install(home, { tty: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Couldn't add the Terminal command");
    expect(r.out).not.toContain("Added the baoboo command");
    expect(r.out).toContain("Open Baoboo from");
    expect(nodeLog(home).split("\n").filter(Boolean)).toEqual([
      expect.stringMatching(/^1\.2\.3\|[^|]*\/Contents\/Resources\/sidecar\/main\.mjs setup\|/),
    ]);
  });

  it("reports a failed removal record write and still runs setup", () => {
    const home = newHome();
    const installer = safeBake(SCRIPT, { base, keys: KEYS });
    const blockedRecord =
      'mkdir -p "$HOME/Library/Application Support/com.heybaoboo.install/Baoboo.installed.new.$$"';
    const r = install(home, {
      tty: true,
      script: installer.replace("set -eu", () => `set -eu\n${blockedRecord}`),
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(
      "Baoboo is installed, but its removal record couldn't be saved. Email info@heybaoboo.com before removing it, so nothing is left behind.",
    );
    expect(r.out).not.toContain("Done.");
    expect(r.out).not.toContain("To remove what this command added");
    expect(nodeLog(home)).toMatch(/setup/);
  });

  function holding(home, program, ...args) {
    const exe = path.join(home, "Applications/Baoboo.app/Contents", program);
    const c = spawn("/bin/sh", ["-c", "sleep 90; :", exe, ...args], {
      stdio: "ignore",
      detached: true,
    });
    return {
      stop: () => {
        try {
          process.kill(-c.pid, "SIGKILL");
        } catch {
        }
      },
    };
  }
  const keptOnline = (home) => holding(home, "MacOS/baoboo-node", appMain(home), "run");
  const xml = (t) =>
    t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  function loginItem(home) {
    const dir = path.join(home, "Library/LaunchAgents");
    fs.mkdirSync(dir, { recursive: true });
    const node = path.join(home, "Applications/Baoboo.app/Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      path.join(dir, "com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array>\n    <string>${xml(node)}</string>\n    <string>${xml(appMain(home))}</string>\n    <string>run</string>\n  </array></dict></plist>\n`,
    );
  }

  it("an update goes through while the login item runs, and the new version takes over", () => {
    const home = newHome();
    install(home);
    loginItem(home);
    const bg = keptOnline(home);
    try {
      publish(release("1.3.1"));
      const r = install(home);
      publish(r1);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("Installed the Baoboo app in ");
      expect(r.out).toContain("(updated).");
      expect(nodeLog(home)).toContain(`1.3.1|${appMain(home)} service install --report|`);
      expect(r.out).toContain("Baoboo loaded its background job.");
    } finally {
      bg.stop();
    }
  });

  it("if the new version cannot take over, the install shows why and the exact command", () => {
    const home = newHome();
    install(home);
    loginItem(home);
    const bg = keptOnline(home);
    try {
      publish(
        release(
          "1.3.2",
          'case "$*" in *"service install"*) printf "%s\\n" "baoboo-service-v1 1 failed - -"; printf "%s\\n" "Details: launchctl said no" >&2; exit 1 ;; esac',
        ),
      );
      const r = install(home);
      publish(r1);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("launchctl said no");
      expect(r.out).toContain(
        `Baoboo couldn't load its background job. To try again, run:\n  '${launcher(home)}' service install`,
      );
      expect(r.out).not.toContain("Baoboo loaded its background job.");
    } finally {
      bg.stop();
    }
  });

  it("a hand-started `baoboo run` (or the app's background copy) is not a login item: none is turned on", () => {
    const home = newHome();
    install(home);
    const bg = keptOnline(home);
    try {
      publish(release("1.3.6"));
      const r = install(home);
      publish(r1);
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).not.toContain("service install");
      expect(r.out).not.toContain("runs the new version");
    } finally {
      bg.stop();
    }
  });

  it("a login item of another copy of Baoboo is not ours: none is touched", () => {
    const home = newHome();
    install(home);
    const dir = path.join(home, "Library/LaunchAgents");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "com.heybaoboo.baoboo-daemon.plist"),
      "<plist><array><string>/opt/homebrew/bin/node</string><string>/x/baoboo.mjs</string><string>run</string></array></plist>\n",
    );
    publish(release("1.3.7"));
    const r = install(home);
    publish(r1);
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).not.toContain("service install");
  });

  it("our login item is found in a home whose name needs XML escaping", () => {
    const home = newHome(`it's "a" & <b>`);
    install(home);
    loginItem(home);
    publish(release("1.3.8"));
    const r = install(home);
    publish(r1);
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).toContain(`1.3.8|${appMain(home)} service install --report|`);
  });

  it("an update with no login item running starts none (an owner who turned it off stays off)", () => {
    const home = newHome();
    install(home);
    publish(release("1.3.3"));
    const r = install(home);
    publish(r1);
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).not.toContain("service install");
  });

  it("a tool session of the app does not count as the login item, and blocks nothing", () => {
    const home = newHome();
    install(home);
    const mcp = holding(home, "MacOS/baoboo-node", appMain(home), "mcp");
    try {
      publish(release("1.3.4"));
      const r = install(home);
      publish(r1);
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).not.toContain("service install");
    } finally {
      mcp.stop();
    }
  });

  it("the open app window still stops an update and an uninstall, and nothing changes", () => {
    const home = newHome();
    install(home);
    const win = holding(home, "MacOS/baoboo-desktop");
    try {
      publish(release("1.3.5"));
      const up = install(home);
      publish(r1);
      expect(up.code, up.out).toBe(1);
      expect(up.out).toContain("Quit it first");
      const un = install(home, { args: ["--uninstall"] });
      expect(un.code, un.out).toBe(1);
      expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(true);
      expect(nodeLog(home)).toBe("");
    } finally {
      win.stop();
    }
  });

  it("--uninstall works while the login item runs, and the app removes its login item and tools first", () => {
    const home = newHome();
    install(home);
    const bg = keptOnline(home);
    try {
      const r = install(home, { args: ["--uninstall"] });
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).toBe(
        `1.2.3|${appMain(home)} uninstall|entry=${appMain(home)}|bin=|opts=\n`,
      );
      expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(false);
    } finally {
      bg.stop();
    }
  });

  it("when the app cannot clean up, nothing is removed and the install record stays", () => {
    publish(release("1.2.9", 'case "$*" in *" uninstall"*) exit 4 ;; esac'));
    const home = newHome();
    install(home);
    publish(r1);
    const r = install(home, { args: ["--uninstall"] });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("Baoboo couldn't finish removal");
    expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(true);
    expect(fs.existsSync(launcher(home))).toBe(true);
  });

  it("with the app already gone, --uninstall says what it could not remove", () => {
    const home = newHome();
    install(home);
    fs.rmSync(path.join(home, "Applications/Baoboo.app"), { recursive: true });
    const r = install(home, { args: ["--uninstall"] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(
      "The installer couldn't find a working Baoboo copy in Applications or the Trash",
    );
    expect(r.out).toContain("  claude mcp remove --scope user baoboo\n  codex mcp remove baoboo");
  });

  const stubbed = (stub) => {
    const baked = bakeSigned(SCRIPT, { base, keys: KEYS });
    expect(baked).toContain("/bin/launchctl bootout");
    return stubRemaining(baked.replaceAll("/bin/launchctl bootout", `'${stub}' bootout`));
  };
  it("with the app gone, both login items it made are unloaded and deleted; another program's are kept", () => {
    const home = newHome();
    install(home);
    const app = path.join(home, "Applications/Baoboo.app");
    const agents = path.join(home, "Library/LaunchAgents");
    fs.mkdirSync(agents, { recursive: true });
    const daemonItem = path.join(agents, "com.heybaoboo.baoboo-daemon.plist");
    const appItem = path.join(agents, "Baoboo.plist");
    fs.writeFileSync(
      daemonItem,
      `<plist><dict><key>ProgramArguments</key><array><string>${app}/Contents/MacOS/baoboo-node</string></array></dict></plist>\n`,
    );
    fs.writeFileSync(
      appItem,
      `<plist><dict><key>ProgramArguments</key><array><string>${app}/Contents/MacOS/baoboo-desktop</string><string>--hidden</string></array></dict></plist>\n`,
    );
    const stub = path.join(home, "launchctl-stub");
    fs.writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$HOME/launchctl.log"\n`, {
      mode: 0o755,
    });
    fs.rmSync(app, { recursive: true });
    const r = install(home, { args: ["--uninstall"], script: stubbed(stub) });
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(daemonItem)).toBe(false);
    expect(fs.existsSync(appItem)).toBe(false);
    const uid = String(process.getuid());
    expect(read(path.join(home, "launchctl.log")).trim().split("\n")).toEqual([
      `bootout gui/${uid}/com.heybaoboo.baoboo-daemon`,
      `bootout gui/${uid}/Baoboo`,
    ]);
    const home2 = newHome("home2");
    install(home2);
    const other = path.join(home2, "Library/LaunchAgents/Baoboo.plist");
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(
      other,
      "<plist><dict><key>ProgramArguments</key><array><string>/Applications/Other.app/Contents/MacOS/x</string></array></dict></plist>\n",
    );
    const r2 = install(home2, { args: ["--uninstall"], script: stubbed(stub) });
    expect(r2.code, r2.out).toBe(0);
    expect(fs.existsSync(other)).toBe(true);
  });

  it("another baoboo first on PATH is never the next command", () => {
    const home = newHome();
    const bin = trapBin(home, ["baoboo"]);
    const r = install(home, { path: `${bin}:${path.join(home, ".local/bin")}:${SYS}` });
    expect(r.code, r.out).toBe(0);
    expect(r.out.trim().split("\n").at(-1)).toBe(
      `Next, run this in a terminal: '${launcher(home)}' setup`,
    );
    expect(r.out).toContain(
      `type '${launcher(home)}' in place of baoboo (another program here is called baoboo, or Terminal can't find it)`,
    );
    expect(read(path.join(home, "trap.log"))).toBe("");
  });

  it("a bash user's own ~/.profile keeps working: the line goes there", () => {
    const home = newHome();
    fs.writeFileSync(path.join(home, ".profile"), "export MINE=1\n");
    const r = install(home, { shell: "/bin/bash" });
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(path.join(home, ".bash_profile"))).toBe(false);
    expect(read(path.join(home, ".profile"))).toContain('export PATH="$HOME/.local/bin:$PATH"');
    install(home, { shell: "/bin/bash", args: ["--uninstall"] });
    expect(read(path.join(home, ".profile"))).toContain("export MINE=1");
    expect(read(path.join(home, ".profile"))).not.toContain("Baoboo");
  });

  it.each([
    [".bash_profile", [".bash_profile", ".bash_login", ".profile"]],
    [".bash_login", [".bash_login", ".profile"]],
  ])("bash reads %s first, so the line goes there", (want, have) => {
    const home = newHome();
    for (const f of have) fs.writeFileSync(path.join(home, f), "# mine\n");
    install(home, { shell: "/bin/bash" });
    for (const f of have)
      expect(read(path.join(home, f)).includes("Baoboo installer"), f).toBe(f === want);
  });

  it("a bash user with none of those files gets ~/.bash_profile", () => {
    const home = newHome();
    install(home, { shell: "/bin/bash" });
    expect(read(path.join(home, ".bash_profile"))).toContain("Baoboo installer");
  });

  it.each([
    ["a linked .zprofile", "/bin/zsh", true],
    ["fish", "/opt/homebrew/bin/fish", false],
  ])("with %s the PATH cannot be updated, and the install says so", (_n, shell, link) => {
    const home = newHome();
    if (link) {
      fs.writeFileSync(path.join(home, "dot"), "# mine\n");
      fs.symlinkSync(path.join(home, "dot"), path.join(home, ".zprofile"));
    }
    const r = install(home, { shell });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(
      `To use the baoboo command in new terminals, add this line to your shell's settings file:\n  export PATH="${path.join(home, ".local/bin")}:$PATH"`,
    );
  });

  it("the installer's own setup call drops what could redirect the app's Node.js", () => {
    const home = newHome();
    const r = install(home, {
      tty: true,
      env: {
        NODE_OPTIONS: "--require /tmp/evil.js",
        NODE_PATH: "/tmp/evil",
        BAOBOO_BIN: "/tmp/evil",
      },
    });
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|entry=${appMain(home)}|bin=|opts=\n`);
  });

  it("--no-cli adds no command and starts nothing", () => {
    const home = newHome();
    const r = install(home, { tty: true, args: ["--no-cli"] });
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(launcher(home))).toBe(false);
    expect(nodeLog(home)).toBe("");
    expect(r.out).toContain("Open Baoboo from");
  });

  it("--uninstall removes the command and its PATH line, and keeps the owner's own lines", () => {
    const home = newHome();
    fs.writeFileSync(path.join(home, ".zshenv"), "export KEEP=1\n");
    install(home);
    const r = install(home, { args: ["--uninstall"] });
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(launcher(home))).toBe(false);
    expect(read(path.join(home, ".zshenv"))).toContain("export KEEP=1");
    expect(read(path.join(home, ".zshenv"))).not.toContain("Baoboo");
  });
});
