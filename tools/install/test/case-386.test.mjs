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
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";
import { safeBake, safeEnv, standInDir, signStandIn } from "./host-safe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(here, "../install-macos.sh"), "utf8");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "installer-rerun-"));
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const REPORT = `ready() { printf 'baoboo-readiness-v1 %s %s %s -\\n' "$1" "$2" "\${3:--}"; exit "$1"; }
installed() { printf '%s\\n' 'baoboo-service-v1 0 installed - -'; exit 0; }
failed() { printf '%s\\n' 'baoboo-service-v1 1 failed - -'; exit 1; }`;
const LIVE_NODE = (version) => `#!/bin/sh
${REPORT}
case "$*" in
 *" status --ready --expect "*)
  echo "$(date +%s) $*" >> "$HOME/ready-calls"
  if [ -f "$HOME/run.pid" ] && kill -0 "$(cat "$HOME/run.pid")" 2>/dev/null; then
    [ ! -f "$HOME/hang" ] || sleep 40
    [ -f "$HOME/ready.flag" ] || ready 4 holder
    running=$(cat "$HOME/run.ver" 2>/dev/null || echo ${version})
    [ "$running" = "${version}" ] || ready 2 other_version "$running"
    ready 0 ready ${version}
  fi
  ready 1 no_reply ;;
 *" status") echo "an old plain status is never the readiness check" >&2; exit 0 ;;
 *" run") echo $$ > "$HOME/run.pid"; [ ! -f "$HOME/old-version" ] || cp "$HOME/old-version" "$HOME/run.ver"; rm -f "$HOME/ready.flag"; sleep "$(cat "$HOME/ready-delay" 2>/dev/null || echo 0)"
   if [ -f "$HOME/never-ready" ]; then sleep 36; else : > "$HOME/ready.flag"; if [ -f "$HOME/hang" ]; then sleep 36; else sleep 12; fi; fi; exit 0 ;;
 *"service install --report") ( "$0" "$1" run </dev/null >/dev/null 2>&1 & ); if [ -f "$HOME/hang" ]; then for i in 1 2 3 4 5; do [ -f "$HOME/run.pid" ] && break; sleep 0.1; done; fi; installed ;;
esac
echo "baoboo ${version}"
`;
const NODE_STUB = (version) =>
  `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready 1 no_reply ;; *"service install --report") installed ;; esac\necho "baoboo ${version}"\nexit 0\n`;
function fakeApp(dir, version, nodeBody) {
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
  fs.writeFileSync(path.join(app, "Contents/MacOS/baoboo-node"), nodeBody ?? NODE_STUB(version), {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}
function release(version, nodeBody) {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const out = path.join(root, `rel-${version}${nodeBody ? "-n" : ""}`);
  make({
    out,
    version,
    base: "http://127.0.0.1:1",
    mode: "rehearsal",
    app: fakeApp(dir, version, nodeBody),
    arch: "universal",
    signingKey: key,
    keys: KEYS,
  });
  return out;
}
const rootFile = path.join(root, "docroot.txt");
let server;
let base;
beforeAll(async () => {
  fs.writeFileSync(rootFile, root);
  server = spawn(process.execPath, [path.join(here, "../static-server.mjs"), rootFile], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const port = await new Promise((ok) =>
    server.stdout.once("data", (b) => ok(Number(/port (\d+)/.exec(String(b))[1]))),
  );
  base = `http://127.0.0.1:${port}`;
});
const pids = [];
afterAll(() => {
  server?.kill();
  for (const p of pids)
    try {
      process.kill(p, "SIGKILL");
    } catch {
    }
  fs.rmSync(root, { recursive: true, force: true });
});
const newHome = () => {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  fs.mkdirSync(path.join(home, "prefix/bin"), { recursive: true });
  return home;
};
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
function install(home, args = [], env = {}, tty = false) {
  const script = path.join(home, "install-macos.sh");
  fs.writeFileSync(script, safeBake(SCRIPT, { base, keys: KEYS }));
  const wrap = ["-c", 'sh "$@"; s=$?; date +%s > "$HOME/end-ts"; exit $s', "sh", script, ...args];
  const r = spawnSync(
    tty ? "/usr/bin/python3" : "sh",
    tty ? ["-I", "-c", WITH_TERMINAL, "/bin/sh", ...wrap] : wrap,
    {
      encoding: "utf8",
      cwd: home,
      env: {
        PATH: `${path.join(home, "prefix/bin")}:${standInDir()}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: home,
        BAOBOO_SHARED_APPS: path.join(home, "Shared"),
        TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
        npm_config_prefix: path.join(home, "prefix"),
        npm_config_cache: path.join(home, "npm-cache"),
        ...safeEnv(),
        ...env,
      },
    },
  );
  return { code: r.status, out: r.stdout + r.stderr };
}
const appPath = (home) => path.join(home, "Applications/Baoboo.app");
const launcher = (home) => "'" + path.join(home, ".local/bin/baoboo") + "'";
const recoveryLines = (home, out) =>
  out
    .replaceAll("\r", "")
    .split("\n")
    .filter((line) => line.trimStart().startsWith(launcher(home)));
const publish = (rel) => fs.writeFileSync(rootFile, rel);
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? [p, ...walk(p)] : [p];
  });

describe.skipIf(process.platform !== "darwin")("installer rerun and upgrade", () => {
  let r1;
  let r2;
  let r4;
  beforeAll(() => {
    r1 = release("1.2.3");
    r2 = release("1.3.0");
    r4 = release("1.4.0", LIVE_NODE("1.4.0"));
  });

  it("1. an update never deletes the previous app folder: it is in the Trash, with the owner's file, and the output says where", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.rmSync(path.join(appPath(home), "Contents/Resources/sidecar"), { recursive: true });
    fs.writeFileSync(path.join(appPath(home), "Contents/my-notes.txt"), "keep me");
    publish(r2);
    const up = install(home);
    expect(up.code, up.out).toBe(0);
    expect(up.out).toContain("(updated)");
    const kept = walk(path.join(home, ".Trash")).filter((p) => p.endsWith("my-notes.txt"));
    expect(kept.length, up.out).toBe(1);
    expect(fs.readFileSync(kept[0], "utf8")).toBe("keep me");
    expect(up.out).toContain(path.join(home, ".Trash"));
    expect(up.out).toMatch(/previous Baoboo app is in the Trash/);
  });

  it("1b. the same when Baoboo was dragged into the shared Applications folder (updated in place)", () => {
    publish(r1);
    const home = newHome();
    const shared = path.join(home, "Shared");
    fs.mkdirSync(shared);
    fakeApp(shared, "1.2.3");
    fs.mkdirSync(path.join(home, ".baoboo-install"), { recursive: true });
    fs.writeFileSync(path.join(shared, "Baoboo.app/Contents/my-notes.txt"), "keep me too");
    publish(r2);
    const up = install(home, [], { BAOBOO_SHARED_APPS: shared });
    expect(up.code, up.out).toBe(0);
    const kept = walk(path.join(home, ".Trash")).filter((p) => p.endsWith("my-notes.txt"));
    expect(kept.length, up.out).toBe(1);
    expect(fs.readFileSync(kept[0], "utf8")).toBe("keep me too");
  });

  it("2. after a failed restart, running the same version again does not say Done while Baoboo is stopped", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${path.join(appPath(home), "Contents/MacOS/baoboo-node")}</string></array></dict></plist>\n`,
    );
    const again = install(home);
    expect(again.out).not.toMatch(/^Done\./m);
    expect(again.out).toContain("service install");
    expect(again.out).toContain("Baoboo did not finish starting.");
  });

  it("2b. the same rerun, when the retried job does start: it says so and then Done", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    const node = path.join(appPath(home), "Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${node}</string></array></dict></plist>\n`,
    );
    const pidFile = path.join(home, "run.pid");
    const main = path.join(appPath(home), "Contents/Resources/sidecar/main.mjs");
    fs.writeFileSync(
      node,
      `#!/bin/sh\n${REPORT}\ncase "$*" in\n *" status --ready --expect "*) kill -0 "$(cat '${pidFile}' 2>/dev/null)" 2>/dev/null && ready 0 ready 1.2.3; ready 1 no_reply ;;\n *" run") echo $$ > '${pidFile}'; sleep 25; exit 0 ;;\n *"service install"*) ( '${node}' '${main}' run </dev/null >/dev/null 2>&1 & ) ; installed ;;\nesac\necho baoboo\n`,
      { mode: 0o755 },
    );
    const again = install(home);
    if (fs.existsSync(pidFile)) pids.push(Number(fs.readFileSync(pidFile, "utf8")));
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/^Done\./m);
  });

  it("2c. updates data before the one restart; no premature start or Done", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    const node = path.join(appPath(home), "Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${node}</string></array></dict></plist>\n`,
    );
    fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
    fs.writeFileSync(path.join(home, ".baoboo/data-version.json"), '{"format":2}');
    const pidFile = path.join(home, "run.pid");
    const main = path.join(appPath(home), "Contents/Resources/sidecar/main.mjs");
    const calls = path.join(home, "update-calls");
    fs.writeFileSync(
      node,
      `#!/bin/sh\n${REPORT}\ncase "$*" in\n *" status --ready --expect "*) kill -0 "$(cat '${pidFile}' 2>/dev/null)" 2>/dev/null && ready 0 ready 1.2.3; ready 1 no_reply ;;\n *" run") echo $$ > '${pidFile}'; sleep 25; exit 0 ;;\n *" migrate"*) printf 'migrate\\n' >> '${calls}'; : > '${home}/migrated'; exit 0 ;;\n *"service install"*) printf 'service install\\n' >> '${calls}'; [ -f '${home}/migrated' ] || exit 1; ( '${node}' '${main}' run </dev/null >/dev/null 2>&1 & ) ; installed ;;\nesac\necho baoboo\n`,
      { mode: 0o755 },
    );
    const again = install(home);
    if (fs.existsSync(pidFile)) pids.push(Number(fs.readFileSync(pidFile, "utf8")));
    expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "migrate",
      "service install",
    ]);
    expect(again.out).toContain("loaded its background job");
    expect(again.out).not.toContain("couldn't load");
    expect(again.out.match(/^Done\./gm)).toHaveLength(1);
    expect(again.out.indexOf("Done.")).toBeGreaterThan(
      again.out.indexOf("loaded its background job"),
    );
    expect(again.out.slice(0, again.out.indexOf("loaded its background job"))).not.toMatch(
      /^Done\./m,
    );
  });

  it("3. a rerun with no job file and nothing running does not say Done (the first restart failed before it wrote the file)", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.rmSync(path.join(home, "Library/LaunchAgents"), { recursive: true, force: true });
    const again = install(home);
    expect(again.out).not.toMatch(/^Done\./m);
    expect(recoveryLines(home, again.out)).toEqual(["  " + launcher(home) + " service install"]);
  });

  it("3b. the same for the app dragged into the shared Applications folder", () => {
    publish(r1);
    const home = newHome();
    const shared = path.join(home, "Shared");
    fs.mkdirSync(shared);
    fakeApp(shared, "1.2.3");
    fs.mkdirSync(path.join(home, ".baoboo-install"), { recursive: true });
    const again = install(home, [], { BAOBOO_SHARED_APPS: shared });
    expect(again.out).toContain("already installed");
    expect(again.out).not.toMatch(/^Done\./m);
    expect(recoveryLines(home, again.out)).toEqual(["  " + launcher(home) + " service install"]);
  });

  it("ordinary upgrade control: a loaded job is not a running daemon", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${path.join(appPath(home), "Contents/MacOS/baoboo-node")}</string></array></dict></plist>`,
    );
    publish(r2);
    const up = install(home);
    expect(up.out).toContain("(updated)");
    expect(up.out).not.toMatch(/^Done\./m);
    expect(up.out).toMatch(/not running|couldn't start|couldn't load|did not finish starting/);
    expect(up.out).toContain("service install");
  });

  const upgradeWithLiveJob = (home, extra = {}) => {
    publish(r1);
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${path.join(appPath(home), "Contents/MacOS/baoboo-node")}</string></array></dict></plist>`,
    );
    for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(home, k), v);
    fs.rmSync(path.join(home, "ready-calls"), { force: true });
    publish(r4);
    const up = install(home);
    const pf = path.join(home, "run.pid");
    if (fs.existsSync(pf)) pids.push(Number(fs.readFileSync(pf, "utf8")));
    return up;
  };

  it("5. a process that starts but never becomes ready: no Done, the previous app is named, the command is printed", () => {
    const home = newHome();
    const up = upgradeWithLiveJob(home, { "never-ready": "" });
    expect(up.out).not.toMatch(/^Done\./m);
    expect(up.out).toContain("Baoboo started but isn't answering.");
    expect(up.out).not.toContain("couldn't load");
    expect(recoveryLines(home, up.out)).toEqual([
      "  " + launcher(home) + " status --ready --expect 1.4.0",
    ]);
    expect(up.out).not.toMatch(/^ {2}.* service install$/m);
    expect(up.out).toMatch(/kept the previous app files at /);
  });

  it("5b. the same on a rerun of the same version: the retried job starts but is never ready, so no Done", () => {
    const home = newHome();
    upgradeWithLiveJob(home);
    fs.writeFileSync(path.join(home, "never-ready"), "");
    const flag = path.join(home, "ready.flag");
    fs.rmSync(flag, { force: true });
    const pid = Number(fs.readFileSync(path.join(home, "run.pid"), "utf8"));
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
    const again = install(home);
    const pf = path.join(home, "run.pid");
    pids.push(Number(fs.readFileSync(pf, "utf8")));
    expect(again.out).toContain("already installed");
    expect(again.out).not.toMatch(/^Done\./m);
    expect(again.out).toContain("Baoboo started but isn't answering.");
    expect(recoveryLines(home, again.out)).toEqual([
      "  " + launcher(home) + " status --ready --expect 1.4.0",
    ]);
  });

  it("5d. an older version of the same protocol still answers: it is not the new version, so no Done", () => {
    const home = newHome();
    const up = upgradeWithLiveJob(home, { "old-version": "1.3.0" });
    expect(up.out).not.toMatch(/^Done\./m);
    expect(up.out).toContain("Version 1.3.0 of Baoboo is still answering, not 1.4.0.");
    expect(up.out).toMatch(/kept the previous app files at /);
    expect(recoveryLines(home, up.out)).toEqual(["  " + launcher(home) + " run --stop"]);
    expect(up.out).not.toMatch(/^ {2}.* service install$/m);
  });

  it("5e. the readiness question names the installed version and a reply that never comes ends the wait at 30 s", () => {
    const home = newHome();
    const up = upgradeWithLiveJob(home, { hang: "" });
    const calls = fs.readFileSync(path.join(home, "ready-calls"), "utf8").trim().split("\n");
    expect(calls[0]).toMatch(/status --ready --expect 1\.4\.0 --report$/);
    const end = Number(fs.readFileSync(path.join(home, "end-ts"), "utf8"));
    const took = end - Number(calls[0].split(" ")[0]);
    expect(took).toBeLessThanOrEqual(33);
    expect(took).toBeGreaterThan(27);
    expect(Number(calls.at(-1).split(" ")[0]) - Number(calls[0].split(" ")[0])).toBeLessThanOrEqual(
      30,
    );
    expect(up.out).not.toMatch(/^Done\./m);
    expect(up.out).toContain("couldn't verify whether the background program is ready");
    expect(recoveryLines(home, up.out)).toEqual([
      "  " + launcher(home) + " status --ready --expect 1.4.0",
    ]);
  });

  it("5c. a process that becomes ready late, within the bound: Done", () => {
    const home = newHome();
    const up = upgradeWithLiveJob(home, { "ready-delay": "4" });
    expect(up.code, up.out).toBe(0);
    expect(up.out).toMatch(/^Done\./m);
    expect(up.out).not.toContain("did not finish starting");
  });

  it("4. the final Done line names where the previous app went", () => {
    const ok = (v) =>
      `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready 0 ready ${v} ;; esac\necho "baoboo ${v}"\nexit 0\n`;
    publish(release("1.2.4", ok("1.2.4")));
    const home = newHome();
    expect(install(home).code).toBe(0);
    publish(release("1.3.1", ok("1.3.1")));
    const up = install(home);
    expect(up.out).toMatch(/^Done\..*Your previous app: .*\.Trash/m);
  });
  const stoppedApp = (home) => {
    publish(r1);
    expect(install(home).code).toBe(0);
    fs.mkdirSync(path.join(home, "Library/LaunchAgents"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>${path.join(appPath(home), "Contents/MacOS/baoboo-node")}</string></array></dict></plist>\n`,
    );
  };
  it("7.1 after a failed restart, setup is not started and the output says why", () => {
    const home = newHome();
    stoppedApp(home);
    const node = path.join(appPath(home), "Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      node,
      `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready 1 no_reply ;; *"service install --report") failed ;; *" setup"*) echo SETUP-RAN-MARK; echo Done.; exit 0 ;; esac\necho "baoboo 1.2.3"\n`,
      { mode: 0o755 },
    );
    const again = install(home, [], {}, true);
    expect(again.out).not.toContain("SETUP-RAN-MARK");
    expect(again.out).not.toMatch(/^Done\./m);
    expect(again.out).toContain("service install");
    expect(again.out).toContain("Setup was not started");
  });

  it("7.1b a failed restart while adding an AI by token: it says to paste the page's command again, not a plain setup", () => {
    const home = newHome();
    stoppedApp(home);
    const node = path.join(appPath(home), "Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      node,
      `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready 1 no_reply ;; *"service install --report") failed ;; *" setup"*) echo SETUP-RAN-MARK; exit 0 ;; esac\necho "baoboo 1.2.3"\n`,
      { mode: 0o755 },
    );
    const again = install(
      home,
      [],
      { BAOBOO_PAIR_TOKEN: "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-RS" },
      true,
    );
    expect(again.out).not.toContain("SETUP-RAN-MARK");
    expect(again.out).toContain("Setup was not started");
    expect(again.out).toMatch(/paste the install command from the Baoboo page again/);
    expect(again.out).not.toMatch(/then run: .*setup/);
  });

  it("7.2 a fresh install whose app macOS will not start does not say Done", () => {
    publish(release("1.5.0", `#!/bin/sh\nexit 1\n`));
    const home = newHome();
    const fresh = install(home);
    expect(fresh.out).not.toMatch(/^Done\./m);
    expect(fresh.code).not.toBe(0);
    expect(fresh.out).toContain("couldn't start the new Baoboo");
    expect(fs.existsSync(appPath(home))).toBe(false);
  });

  it("7.3 an older runner that answers is not called 'not running'", () => {
    const home = newHome();
    stoppedApp(home);
    const node = path.join(appPath(home), "Contents/MacOS/baoboo-node");
    fs.writeFileSync(
      node,
      `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready 2 other_version 1.1.0 ;; esac\necho "baoboo 1.2.3"\n`,
      { mode: 0o755 },
    );
    const again = install(home);
    expect(again.out).not.toContain("Baoboo is not running");
    expect(again.out).toContain("Version 1.1.0 of Baoboo is still answering, not 1.2.3.");
    expect(recoveryLines(home, again.out)).toEqual(["  " + launcher(home) + " run --stop"]);
    expect(again.out).not.toMatch(/^Done\./m);
  });
});

describe.skipIf(process.platform !== "darwin")("Done only when ready", () => {
  const stub = (answer) =>
    `#!/bin/sh\n${REPORT}\ncase "$*" in *" status --ready"*) ready ${answer} ;; esac\necho "baoboo 1.6.0"\nexit 0\n`;
  it("10.1 a fresh install after which nothing answers does not say Done, and reports no answer", () => {
    publish(release("1.6.0", stub("1 no_reply")));
    const home = newHome();
    const r = install(home);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/^Done\./m);
    expect(r.out).not.toMatch(/\bdone\.$/m);
    expect(r.out).toContain("Baoboo is not answering yet.");
  });
  it("10.2 another version answers: no Done, and it is not called 'not running'", () => {
    publish(release("1.6.1", stub("2 other_version 1.5.9")));
    const home = newHome();
    const r = install(home);
    expect(r.out).not.toMatch(/^Done\./m);
    expect(r.out, "OUT").toContain("Version 1.5.9 of Baoboo is still answering, not 1.6.1.");
    expect(recoveryLines(home, r.out)).toEqual(["  " + launcher(home) + " run --stop"]);
    expect(r.out).not.toMatch(/not running yet/);
  });
  it("10.3 control: this version answers: Done", () => {
    publish(release("1.6.2", stub("0 ready 1.6.2")));
    const home = newHome();
    const r = install(home);
    expect(r.out).toMatch(/^Done\./m);
    expect(r.out).not.toMatch(/not running yet/);
  });
});

describe.skipIf(process.platform !== "darwin")(
  "a starting Baoboo, and a data update with nothing running",
  () => {
    const startingStub = (version, tail) =>
      `#!/bin/sh\n${REPORT}\nprintf '%s\\n' "$*" >> "$HOME/commands"\ncase "$*" in\n *" status --ready"*) n=$(cat "$HOME/n" 2>/dev/null || echo 0); echo $((n+1)) > "$HOME/n"; ${tail} ;;\n *" migrate"*) exit 0 ;;\nesac\necho "baoboo ${version}"\nexit 0\n`;
    it("13.1 starting for a few seconds, then answering: it waits, then says Done; never 'not running'", () => {
      publish(
        release(
          "1.7.0",
          startingStub("1.7.0", '[ "$n" -ge 4 ] && ready 0 ready 1.7.0; ready 3 starting'),
        ),
      );
      const home = newHome();
      const r = install(home, [], {}, true);
      const commands = fs.readFileSync(path.join(home, "commands"), "utf8");
      expect(r.out).toMatch(/^Done\./m);
      expect(commands).toMatch(/ setup$/m);
      expect(commands).not.toMatch(/service install/);
      expect(r.out).not.toMatch(/not running/i);
      expect(Number(fs.readFileSync(path.join(home, "n"), "utf8"))).toBeGreaterThanOrEqual(4);
    });
    it("13.2 still starting after the whole wait: no Done, it says it is starting, not 'not running', and does not restart the job", () => {
      publish(release("1.7.1", startingStub("1.7.1", "ready 3 starting")));
      const home = newHome();
      const r = install(
        home,
        [],
        { BAOBOO_PAIR_TOKEN: "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-RS" },
        true,
      );
      const commands = fs.readFileSync(path.join(home, "commands"), "utf8");
      expect(commands).not.toMatch(/ setup|service install| run(?:$| )/m);
      expect(r.out).not.toMatch(/^Done\./m);
      expect(r.out).toMatch(/still starting/i);
      expect(r.out).not.toMatch(/not running/i);
      expect(r.out).not.toContain("service install");
    });
    it("13.1 non-PTY without a token: waits for readiness, then prints the setup command", () => {
      publish(
        release(
          "1.7.5",
          startingStub("1.7.5", '[ "$n" -ge 4 ] && ready 0 ready 1.7.5; ready 3 starting'),
        ),
      );
      const home = newHome();
      const r = install(home);
      const commands = fs.readFileSync(path.join(home, "commands"), "utf8");
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/^Done\./m);
      expect(r.out).not.toMatch(/not running/i);
      expect(Number(fs.readFileSync(path.join(home, "n"), "utf8"))).toBeGreaterThanOrEqual(4);
      expect(commands).not.toMatch(/ setup|service install| run(?:$| )/m);
      expect(r.out).toContain("Next, run this in a terminal: " + launcher(home) + " setup\n");
    });
    it("13.2 non-PTY without a token: after the wait, only the readiness check is offered", () => {
      publish(release("1.7.6", startingStub("1.7.6", "ready 3 starting")));
      const home = newHome();
      const r = install(home);
      const commands = fs.readFileSync(path.join(home, "commands"), "utf8");
      expect(r.code, r.out).toBe(0);
      expect(commands).not.toMatch(/ setup|service install| run(?:$| )/m);
      expect(r.out).not.toMatch(/^Done\./m);
      expect(r.out).toMatch(/still starting/i);
      expect(r.out).not.toMatch(/not running/i);
      expect(r.out).not.toContain("service install");
      expect(recoveryLines(home, r.out)).toEqual([
        "  " + launcher(home) + " status --ready --expect 1.7.6",
      ]);
    });
    it("13.3 data of an earlier version updated, nothing running: the one command that starts Baoboo, not only 'doctor'", () => {
      publish(release("1.7.2", startingStub("1.7.2", "ready 1 no_reply")));
      const home = newHome();
      fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
      fs.writeFileSync(path.join(home, ".baoboo/config.yaml"), "agents: []\n");
      const r = install(home);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("To start Baoboo, run:\n  " + launcher(home) + " service install\n");
      expect(recoveryLines(home, r.out)).toEqual(["  " + launcher(home) + " service install"]);
      expect(r.out).not.toMatch(/^Done\./m);
    });
    it("a fresh install with no runner hands off to pairing, without exposing its token to the probe", () => {
      const home = newHome();
      publish(release("1.7.4", startingStub("1.7.4", "ready 1 no_reply")));
      const r = install(
        home,
        [],
        { BAOBOO_PAIR_TOKEN: "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-RS" },
        true,
      );
      const commands = fs.readFileSync(path.join(home, "commands"), "utf8");
      expect(r.code, r.out).toBe(0);
      expect(commands).toMatch(/ status --ready --expect 1\.7\.4 --report$/m);
      expect(commands).toMatch(/ setup --token-from-env$/m);
      expect(commands).not.toContain("PAIR-");
      expect(commands).not.toMatch(/service install| run(?:$| )/m);
    });
    it("13.3b control: data updated and Baoboo answering: the check command", () => {
      publish(release("1.7.3", startingStub("1.7.3", "ready 0 ready 1.7.3")));
      const home = newHome();
      fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
      fs.writeFileSync(path.join(home, ".baoboo/config.yaml"), "agents: []\n");
      const r = install(home);
      expect(r.out).toContain("To check that everything works, run:");
      expect(r.out).not.toContain("To start Baoboo, run:");
    });
  },
);
