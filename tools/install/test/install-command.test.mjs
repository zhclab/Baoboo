// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, setTimeout */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { make } from "../make-install-files.mjs";
import { safeBake, safeEnv, safePath, signStandIn } from "./host-safe.mjs";
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "onbi-"));
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const other = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const LIMIT_MS = 45_000;
const PAIRING = "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-RS";
const ONE = "ONE-" + PAIRING.slice(5);
const PLANTED = "PAIR-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZ";
const E17 =
  "Baoboo couldn't start this install. If another install is running, wait for it to finish. Otherwise check that you can write to";
const CHECK_FAILED =
  "This download didn't pass Baoboo's safety check, so nothing was installed. Copy the command again from the Baoboo page.";
const NO_DOWNLOAD =
  "Baoboo couldn't download the installer files. Check your internet connection. If Terminal couldn't write the file, check free space and access to the temporary folder. Then paste a fresh install command.";
const CUT = "This command looks cut off or changed, so nothing was installed.";
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

function standInApp(dir, version) {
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
    [
      "#!/bin/sh",
      `printf '%s|%s|token=%s|env=%s\\n' "${version}" "$*" "\${BAOBOO_PAIR_TOKEN:-}" "$(env | grep -v '^BAOBOO_PAIR_TOKEN=' | grep -c 'PAIR-' || true)" >> "$HOME/app-node.log"`,
      `case "$*" in *" status --ready --expect ${version} --report") printf '%s\\n' 'baoboo-readiness-v1 0 ready ${version} -' ;; *setup*) while [ -f "$HOME/hold" ]; do sleep 0.1; done ;; esac`,
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}

function release(version) {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const out = path.join(root, `rel-${crypto.randomUUID().slice(0, 8)}`);
  make({
    out,
    version,
    base: "http://127.0.0.1:1",
    mode: "rehearsal",
    app: standInApp(dir, version),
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

function newHome() {
  const home = path.join(fs.mkdtempSync(path.join(root, "h-")), "home");
  fs.mkdirSync(home, { recursive: true });
  return home;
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

function command(home, o) {
  const script = path.join(path.dirname(home), "install-macos.sh");
  fs.writeFileSync(script, safeBake(SCRIPT, { base: o.base ?? base, keys: o.keys ?? KEYS }));
  const args = o.args ?? [];
  const token = o.token === undefined ? PAIRING : o.token;
  const sh = o.piped
    ? ["/bin/sh", "-c", `cat '${script}' | /bin/sh -s -- "$@"`, "sh", ...args]
    : ["/bin/sh", script, ...args];
  const cmd = o.tty === false ? sh : ["/usr/bin/python3", "-I", "-c", WITH_TERMINAL, ...sh];
  const env = {
    PATH: safePath(SYS),
    ...safeEnv(),
    HOME: home,
    SHELL: "/bin/zsh",
    PAIR_TOKEN: PLANTED,
    ...(token === null ? {} : { BAOBOO_PAIR_TOKEN: token }),
    ...(o.agent ? { BAOBOO_AGENT: "1" } : {}),
    ...o.hostHints,
    TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
  };
  return { cmd, env };
}
function install(home, o = {}) {
  const { cmd, env } = command(home, o);
  const r = spawnSync(cmd[0], cmd.slice(1), {
    encoding: "utf8",
    timeout: LIMIT_MS,
    killSignal: "SIGKILL",
    input: "",
    env,
  });
  return {
    code: r.status,
    out: `${r.stdout}${r.stderr}`.replace(/\r/g, ""),
    timedOut: r.error?.code === "ETIMEDOUT",
  };
}
function start(home, o = {}) {
  const { cmd, env } = command(home, o);
  const c = spawn(cmd[0], cmd.slice(1), { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  c.stdout.on("data", (b) => (out += b));
  c.stderr.on("data", (b) => (out += b));
  const done = new Promise((ok) => c.on("close", (code, sig) => ok({ code, sig, out })));
  return { child: c, done };
}
async function until(what, ms = LIMIT_MS) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((ok) => setTimeout(ok, 100));
  }
}
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
const rawNodeLog = (home) => read(path.join(home, "app-node.log"));
const isVersionProbe = (l) => /\/\.baoboo-install\.[^/]+\/Baoboo\.app\/.* --version(\||$)/.test(l);
const isReadyProbe = (l) => / status --ready --expect [^|]*\|/.test(l);
const readyCalls = (home) => {
  const calls = rawNodeLog(home).split("\n").filter(isReadyProbe);
  for (const l of calls) {
    const m = /^([^|]+)\|(.*) status --ready --expect ([^| ]+) --report\|token=\|env=0$/.exec(l);
    expect(m, `readiness line has the exact shape: ${l}`).not.toBeNull();
    expect(m[3], `readiness asks for this version: ${l}`).toBe(m[1]);
  }
  return calls;
};
const nodeLog = (home) => {
  const raw = rawNodeLog(home).split("\n").filter(Boolean);
  for (const l of raw.filter((x) => isVersionProbe(x) || isReadyProbe(x))) {
    expect(l, `probe line carries no pairing token: ${l}`).not.toContain("PAIR-");
    expect(l, `probe line has the token-free shape: ${l}`).toMatch(/\|token=\|env=0$/);
  }
  readyCalls(home);
  return raw
    .filter((l) => !isVersionProbe(l) && !isReadyProbe(l))
    .map((l) => `${l}\n`)
    .join("");
};
const appMain = (home) =>
  path.join(home, "Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs");
const lockDir = (home) =>
  path.join(home, "Library/Application Support/com.heybaoboo.install/install.lock");
const lines = (out) =>
  out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
function filesWith(home, text) {
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name !== "app-node.log" && fs.readFileSync(p).includes(text))
        hits.push(p);
    }
  };
  walk(home);
  return hits;
}
const ppid = (pid) => {
  const r = spawnSync("ps", ["-p", String(pid), "-o", "ppid="], { encoding: "utf8" });
  return Number(r.stdout.trim()) || 0;
};
const startTime = (pid) =>
  execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).replace(
    /\n+$/,
    "",
  );

describe.skipIf(process.platform !== "darwin")(
  "ONB-I: the install command from the Baoboo page",
  () => {
    for (const piped of [false, true])
      it(`a token${piped ? ", piped from curl," : ""} at a terminal: the short output, and the token goes only to setup, in its environment`, () => {
        const home = newHome();
        const r = install(home, { piped });
        expect(r.code, r.out).toBe(0);
        expect(lines(r.out)).toEqual([
          "Installing Baoboo (this can take a few minutes) ... done.",
          "When Baoboo asks you to type a baoboo command, do it in a new Terminal window (press Command-N): this window doesn't know the command yet.",
        ]);
        expect(nodeLog(home)).toBe(
          `1.2.3|${appMain(home)} setup --token-from-env|token=${PAIRING}|env=0\n`,
        );
        expect([...filesWith(home, PAIRING), ...filesWith(home, PLANTED)]).toEqual([]);
        expect(fs.existsSync(path.join(home, ".local/bin/baoboo"))).toBe(true);
        expect(fs.existsSync(lockDir(home))).toBe(false);
      });

    it("without BAOBOO_PAIR_TOKEN another token in the environment is ignored, and the output stays the detailed one", () => {
      const home = newHome();
      const r = install(home, { token: null });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("Signature ok.");
      expect(r.out).toContain("Checking Baoboo setup on this Mac");
      expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|token=|env=0\n`);
    });

    it("FIX 13: the readiness question is asked with this version, once per Done decision, and nothing else is started", () => {
      const home = newHome();
      const r = install(home, { token: null });
      expect(r.code, r.out).toBe(0);
      const ready = `1.2.3|${appMain(home)} status --ready --expect 1.2.3 --report|token=|env=0`;
      expect(readyCalls(home)).toEqual([ready]);
      expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|token=|env=0\n`);
      fs.rmSync(path.join(home, "app-node.log"));
      const r2 = install(home, { token: null });
      expect(r2.code, r2.out).toBe(0);
      expect(readyCalls(home)).toEqual([ready]);
      expect(nodeLog(home)).toBe(`1.2.3|${appMain(home)} setup|token=|env=0\n`);
    });

    it("a token in the arguments (an older page's line) is refused before anything is downloaded", () => {
      const home = newHome();
      const r = install(home, { token: null, args: ["--pair", PAIRING] });
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(
        "This command is from an older Baoboo page, so nothing was installed.",
      );
      expect(fs.readdirSync(home)).toEqual([]);
    });

    it("a token with --no-cli still connects, through the app's own program", () => {
      const home = newHome();
      const r = install(home, { args: ["--no-cli"] });
      expect(r.code, r.out).toBe(0);
      expect(fs.existsSync(path.join(home, ".local/bin/baoboo"))).toBe(false);
      expect(nodeLog(home)).toBe(
        `1.2.3|${appMain(home)} setup --token-from-env|token=${PAIRING}|env=0\n`,
      );
    });

    it("pasted again with the app installed: no download, straight on to setup with the new token", () => {
      const home = newHome();
      expect(install(home).code).toBe(0);
      fs.writeFileSync(path.join(home, "Applications/Baoboo.app/Contents/marker"), "kept");
      const again = PAIRING.replace("RS", "XY");
      const r = install(home, { token: again });
      expect(r.code, r.out).toBe(0);
      expect(read(path.join(home, "Applications/Baoboo.app/Contents/marker"))).toBe("kept");
      expect(nodeLog(home).trim().split("\n").at(-1)).toBe(
        `1.2.3|${appMain(home)} setup --token-from-env|token=${again}|env=0`,
      );
    });

    it("a token cut off or changed is refused before anything is downloaded, written or started", () => {
      for (const token of [
        "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-R",
        `${PAIRING}S`,
        PAIRING.toLowerCase(),
        PAIRING.replace("GHJK", "GHIK"),
        PAIRING.replace("MNPQ", "MNUQ"),
        PAIRING.replace(/-/g, ""),
        `${PAIRING};touch x`,
        `${PAIRING}\n${PAIRING}`,
        "--no-cli",
      ]) {
        const home = newHome();
        const r = install(home, { token });
        expect(r.code, `${token}: ${r.out}`).toBe(1);
        expect(r.out).toContain(CUT);
        expect(r.out).toContain("Copy it again from the Baoboo page");
        expect(fs.readdirSync(home), token).toEqual([]);
      }
    });

    it("a redirected PAIR line gives the Terminal next step, never starting unattended setup", () => {
      const home = newHome();
      const r = install(home, { tty: false });
      expect(r.timedOut).toBe(false);
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).toBe("");
      expect(lines(r.out)).toContain(
        "To connect, open Terminal, paste the command from the Baoboo page there and press Return.",
      );
      expect(r.out).not.toContain("BAOBOO_STEP");
      expect(r.out).not.toContain("PAIR-");
      expect([...filesWith(home, PAIRING), ...filesWith(home, PLANTED)]).toEqual([]);
    });

    it("BAOBOO_AGENT=1 on an ordinary PAIR does not change the verified Terminal handoff", () => {
      const home = newHome();
      const r = install(home, { agent: true });
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).toBe(
        `1.2.3|${appMain(home)} setup --token-from-env|token=${PAIRING}|env=0\n`,
      );
      expect(r.out).not.toContain("BAOBOO_STEP");
      expect(rawNodeLog(home)).not.toContain("BAOBOO_AGENT");
      expect([...filesWith(home, PAIRING), ...filesWith(home, PLANTED)]).toEqual([]);
    });

    it("no key and no terminal: nothing changes (no agent run, no setup)", () => {
      const home = newHome();
      const r = install(home, { tty: false, token: null });
      expect(r.code, r.out).toBe(0);
      expect(nodeLog(home)).not.toContain("--agent");
      expect(r.out).not.toContain("BAOBOO_STEP");
    });

    const CLAUDE = { CLAUDE_CODE_SESSION_ID: "fixture-session" };
    const NOT_FINISHED =
      "BAOBOO_STEP install fail not_finished Baoboo is not connected yet. The lines above say what is missing: do it if you can, otherwise read it to the owner. Then run the same line again.";
    const setups = (home) =>
      nodeLog(home)
        .split("\n")
        .filter((l) => l.includes(" setup "));

    it("ONECMD: the one line Claude runs installs Baoboo and starts setup for Claude, with no terminal; run again it goes on", () => {
      const home = newHome();
      for (const time of ["first", "again"]) {
        const r = install(home, { tty: false, token: ONE, hostHints: CLAUDE });
        expect(r.timedOut).toBe(false);
        expect(r.code, `${time}: ${r.out}`).toBe(0);
        expect(lines(r.out).filter((l) => l.startsWith("BAOBOO_STEP"))).toEqual([
          "BAOBOO_STEP install ok installed Baoboo is installed on this Mac.",
        ]);
        expect(r.out).not.toContain("Terminal");
        expect(r.out).not.toContain(ONE);
      }
      const started = `1.2.3|${appMain(home)} setup --agent --token-from-env|token=${ONE}|env=0`;
      expect(setups(home)).toEqual([started, started]);
      expect(filesWith(home, ONE.slice(4))).toEqual([]);
    });

    it("ONECMD: the one line pasted into Terminal installs nothing", () => {
      const home = newHome();
      const r = install(home, { token: ONE });
      expect(r.code, r.out).toBe(4);
      expect(r.out).toContain("This line is for Claude, so nothing was installed.");
      expect(r.out).not.toContain(ONE);
      expect(fs.readdirSync(home)).toEqual([]);
    });

    it("ONECMD: an install that stops tells Claude the next step in one machine line", () => {
      const home = newHome();
      const r = install(home, {
        tty: false,
        token: ONE,
        hostHints: CLAUDE,
        keys: [rawPublicKey(other)],
      });
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(CHECK_FAILED);
      expect(lines(r.out).at(-1)).toBe(NOT_FINISHED);
      expect(setups(home)).toEqual([]);
    });

    it("a download that fails says so plainly, with the next step; nothing is installed", () => {
      const home = newHome();
      const r = install(home, { base: "http://127.0.0.1:1" });
      expect(r.code, r.out).toBe(1);
      expect(lines(r.out).slice(0, 2)).toEqual([
        "Installing Baoboo (this can take a few minutes) ...",
        NO_DOWNLOAD,
      ]);
      expect(r.out).toContain("(For a helper: Baoboo couldn't download the file list.");
      expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(false);
      expect(fs.existsSync(lockDir(home))).toBe(false);
      const rel = release("1.2.5");
      fs.rmSync(path.join(rel, "1.2.5/Baoboo-1.2.5-mac-universal.app.tar.gz"));
      publish(rel);
      const home2 = newHome();
      const r2 = install(home2);
      publish(r1);
      expect(r2.code, r2.out).toBe(1);
      expect(r2.out).toContain(NO_DOWNLOAD);
      expect(fs.existsSync(path.join(home2, "Applications/Baoboo.app"))).toBe(false);
    });

    it("a list not signed by the release key, or an archive changed after signing, stops with the safety sentence", () => {
      const home = newHome();
      const r = install(home, { keys: [rawPublicKey(other)] });
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(CHECK_FAILED);
      expect(r.out).toContain("(For a helper: Baoboo couldn't verify the file list's signature.");
      expect(r.out).not.toContain("done.");
      expect(rawNodeLog(home)).toBe("");
      expect(fs.existsSync(path.join(home, "Applications/Baoboo.app"))).toBe(false);
      const rel = release("1.2.6");
      fs.appendFileSync(path.join(rel, "1.2.6/Baoboo-1.2.6-mac-universal.app.tar.gz"), "x");
      publish(rel);
      const home2 = newHome();
      const r2 = install(home2);
      publish(r1);
      expect(r2.code, r2.out).toBe(1);
      expect(r2.out).toContain(CHECK_FAILED);
      expect(r2.out).toContain("does not match the signed file list");
      expect(rawNodeLog(home2)).toBe("");
      expect(fs.existsSync(path.join(home2, "Applications/Baoboo.app"))).toBe(false);
      expect(fs.existsSync(lockDir(home2))).toBe(false);
    });

    it("a second paste while the first waits for Connect changes nothing; the lock goes when the first ends", async () => {
      const home = newHome();
      fs.writeFileSync(path.join(home, "hold"), "");
      const first = start(home);
      try {
        await until(() => nodeLog(home).includes("setup"));
        const holder = read(path.join(lockDir(home), "holder"));
        expect(holder).toMatch(/^\d+ \S/);
        for (const token of [PAIRING.replace("RS", "XY"), null]) {
          const second = install(home, { token });
          expect(second.code, second.out).toBe(1);
          expect(lines(second.out)).toEqual([expect.stringContaining(E17)]);
          expect(read(path.join(lockDir(home), "holder"))).toBe(holder);
        }
        expect(nodeLog(home).trim().split("\n")).toHaveLength(1);
      } finally {
        fs.rmSync(path.join(home, "hold"), { force: true });
      }
      const r = await first.done;
      expect(r.code, r.out).toBe(0);
      expect(fs.existsSync(lockDir(home))).toBe(false);
      expect(install(home).code).toBe(0);
    });

    it("Ctrl-C while setup waits ends the run and releases the lock (in the EXIT trap)", async () => {
      const home = newHome();
      fs.writeFileSync(path.join(home, "hold"), "");
      const first = start(home);
      await until(() => nodeLog(home).includes("setup"));
      const pid = Number(read(path.join(lockDir(home), "holder")).split(" ")[0]);
      const parent = Number.isInteger(pid) && pid > 1 ? ppid(pid) : 0;
      if (parent !== first.child.pid) {
        first.child.kill("SIGKILL");
        throw new Error(`the lock does not name this test's installer (holder pid ${pid})`);
      }
      process.kill(-pid, "SIGINT");
      const r = await first.done;
      fs.rmSync(path.join(home, "hold"), { force: true });
      expect(r.code).toBe(130);
      expect(fs.existsSync(lockDir(home))).toBe(false);
    });

    it("a lock whose holder has ended (or whose pid now belongs to another process) is taken over", () => {
      const dead = spawnSync("/usr/bin/true").pid;
      for (const holder of [
        `${dead} Mon Jan  1 00:00:00 2001`,
        `${process.pid} Mon Jan  1 00:00:00 2001`,
        "not a pid",
      ]) {
        const home = newHome();
        fs.mkdirSync(lockDir(home), { recursive: true });
        fs.writeFileSync(path.join(lockDir(home), "holder"), holder);
        const r = install(home);
        expect(r.code, `${holder}: ${r.out}`).toBe(0);
        expect(nodeLog(home)).toContain("setup --token-from-env");
        expect(fs.existsSync(lockDir(home))).toBe(false);
        expect(
          fs.readdirSync(path.dirname(lockDir(home))).filter((n) => n.includes("lock")),
        ).toEqual([]);
      }
      const home = newHome();
      fs.mkdirSync(lockDir(home), { recursive: true });
      const fresh = install(home);
      expect(fresh.code).toBe(1);
      expect(lines(fresh.out)).toEqual([expect.stringContaining(E17)]);
      const old = new Date(Date.now() - 5 * 60_000);
      fs.utimesSync(lockDir(home), old, old);
      expect(install(home).code).toBe(0);
    });

    it("a takeover in progress is left to its run; one left by a run that died is cleared", () => {
      const dead = spawnSync("/usr/bin/true").pid;
      const home = newHome();
      fs.mkdirSync(lockDir(home), { recursive: true });
      fs.writeFileSync(path.join(lockDir(home), "holder"), `${dead} Mon Jan  1 00:00:00 2001`);
      const takeover = `${lockDir(home)}.takeover`;
      fs.mkdirSync(takeover);
      const busy = install(home);
      expect(busy.code).toBe(1);
      expect(lines(busy.out)).toEqual([expect.stringContaining(E17)]);
      expect(fs.existsSync(takeover)).toBe(true);
      const old = new Date(Date.now() - 5 * 60_000);
      fs.utimesSync(takeover, old, old);
      const r = install(home);
      expect(r.code, r.out).toBe(0);
      expect(fs.readdirSync(path.dirname(lockDir(home))).filter((n) => n.includes("lock"))).toEqual(
        [],
      );
    });

    it("a live holder keeps its lock", () => {
      const home = newHome();
      fs.mkdirSync(lockDir(home), { recursive: true });
      const live = `${process.pid} ${startTime(process.pid)}`;
      fs.writeFileSync(path.join(lockDir(home), "holder"), live);
      const r = install(home);
      expect(r.code).toBe(1);
      expect(lines(r.out)).toEqual([expect.stringContaining(E17)]);
      expect(read(path.join(lockDir(home), "holder"))).toBe(live);
      expect(fs.existsSync(path.join(home, "Applications"))).toBe(false);
    });

    it("a failed run releases its lock too", () => {
      const home = newHome();
      const r = install(home, { keys: [rawPublicKey(other)] });
      expect(r.code).toBe(1);
      expect(fs.existsSync(lockDir(home))).toBe(false);
    });
  },
);
