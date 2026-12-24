// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { make } from "../make-install-files.mjs";
import { safeBake, safeEnv, safePath, signStandIn } from "./host-safe.mjs";
import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(
  process.env.MAC_INSTALL_SCRIPT || path.join(here, "../install-macos.sh"),
  "utf8",
);
const mac = process.platform === "darwin";
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rollback-copy-")));
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const MARKER = "previous-marker";
vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

const tools = path.join(root, "tools");
const tool = (name, body) =>
  fs.writeFileSync(path.join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
fs.mkdirSync(tools);
tool("getconf", `printf '%s\\n' "$BAOBOO_TEST_DARWIN_TMP"`);
const GNU_STAT = `case "$2" in %i) f=%i ;; %d) f=%d ;; %u) f=%u ;; %Lp) f=%a ;; *) exit 2 ;; esac`;
if (!mac) {
  tool("uname", `case "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac`);
  tool("sw_vers", "echo 14.0");
  tool("stat", `[ "$1" = -f ] || exit 2\n${GNU_STAT}\nexec /usr/bin/stat -c "$f" "$3"`);
  tool("base64", `[ "$1" != -D ] || set -- -d\nexec /usr/bin/base64 "$@"`);
  tool(
    "PlistBuddy",
    `k="\${2#Print :}"; sed -n "s|.*<key>$k</key><string>\\([^<]*\\)</string>.*|\\1|p" "$3"`,
  );
}

const RUNNER = `case "$*" in *" status --ready --expect "*) printf '%s\\n' "baoboo-readiness-v1 1 no_reply - -"; exit 1 ;; esac`;
const FAILS_TO_START = `case "$*" in *" service install --report") printf '%s\\n' "baoboo-service-v1 1 failed - -"; exit 1 ;; esac`;
const HANGS = `case "$*" in *" service install"*) : > "$HOME/at-start"; sleep 20 ;; esac`;

const STARTS = `case "$*" in *" status --ready --expect "*) printf '%s\\n' "baoboo-readiness-v1 0 ready 1.3.0 -"; exit 0 ;; esac`;

function standInApp(dir, version, body = "") {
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
    `#!/bin/sh\n${body}\n${RUNNER}\nexit 0\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app);
}

function release(version, body) {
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

const docroot = path.join(root, "docroot.txt");
const publish = (dir) => fs.writeFileSync(docroot, dir);
let server, base, rOld, rFails, rHangs, rFine, rLater;
afterAll(() => {
  server?.kill();
  fs.rmSync(root, { recursive: true, force: true });
});

function newMac() {
  const dir = fs.mkdtempSync(path.join(root, "m-"));
  const m = {
    dir,
    home: path.join(dir, "home"),
    temp: path.join(dir, "temp"),
    shared: path.join(dir, "shared-apps"),
    bin: path.join(dir, "bin"),
  };
  for (const d of [m.home, m.temp, m.shared, m.bin]) fs.mkdirSync(d);
  return m;
}
function background(m) {
  const agents = path.join(m.home, "Library/LaunchAgents");
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(
    path.join(agents, "com.heybaoboo.baoboo-daemon.plist"),
    `<string>com.heybaoboo.baoboo-daemon</string>\n<string>${m.app}/Contents/MacOS/baoboo-node</string>\n`,
  );
}
function inPlace() {
  const m = newMac();
  m.app = path.join(m.shared, "Baoboo.app");
  standInApp(m.shared, "1.2.3");
  fs.writeFileSync(path.join(m.app, "Contents", MARKER), "old\n");
  background(m);
  return m;
}

function start(m, release) {
  publish(release);
  let script = safeBake(SCRIPT, { base, keys: KEYS });
  if (!mac) script = script.replaceAll("/usr/libexec/PlistBuddy", `'${tools}/PlistBuddy'`);
  const file = path.join(m.dir, "install-macos.sh");
  fs.writeFileSync(file, script);
  const child = spawn("/bin/sh", [file], {
    detached: true,
    cwd: m.home,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: `${m.bin}:${tools}:${safePath("/usr/bin:/bin:/usr/sbin:/sbin")}`,
      HOME: m.home,
      SHELL: "/bin/zsh",
      TMPDIR: m.temp,
      BAOBOO_TEST_DARWIN_TMP: m.temp,
      BAOBOO_SHARED_APPS: m.shared,
      ...safeEnv(),
    },
  });
  let out = "";
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => (out += b));
  const done = new Promise((ok) => child.on("close", (code) => ok({ code, out })));
  return { child, done };
}
const install = (m, release) => start(m, release).done;

async function interrupt(m, release, signal) {
  const { child, done } = start(m, release);
  let over = false;
  void done.then(() => (over = true));
  for (let i = 0; i < 600 && !over && !fs.existsSync(path.join(m.home, "at-start")); i += 1)
    await sleep(100);
  const reached = fs.existsSync(path.join(m.home, "at-start"));
  if (!over) process.kill(-child.pid, reached ? signal : "SIGKILL");
  const r = await done;
  expect(reached, `the new app was being started: ${r.out}`).toBe(true);
  return r;
}

function markers(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...markers(p));
    else if (e.name === MARKER) out.push(p);
  }
  return out;
}
function previous(dir) {
  const found = markers(dir);
  expect(found.length, `exactly one previous app: ${found.join(", ")}`).toBe(1);
  return path.dirname(found[0]).replace(/\/Contents$/, "");
}
const trashed = (m, where) => where.startsWith(path.join(m.home, ".Trash") + path.sep);
function survivesCleanup(m) {
  fs.rmSync(m.temp, { recursive: true, force: true });
  return previous(m.dir);
}
function heldAndNamed(m, where, out) {
  expect(path.dirname(path.dirname(where)), `${where}\n${out}`).toBe(stagedIn(m));
  expect(out).toContain(`Baoboo kept the previous app files at ${where}. Keep them until`);
  expect(fs.readFileSync(plan(m), "utf8")).toContain(`stage=${path.dirname(where)}\n`);
}
const plan = (m) =>
  path.join(m.home, "Library/Application Support/com.heybaoboo.install/Baoboo.swap");
const stagedIn = (m) => path.dirname(m.app);
const stages = (m) =>
  [m.home, m.shared].flatMap((d) =>
    fs.readdirSync(d).flatMap((n) => (n.startsWith(".baoboo-install.") ? [path.join(d, n)] : [])),
  );

describe("the whole installer: an in-place update keeps the previous app", () => {
  beforeAll(async () => {
    rOld = release("1.2.3");
    rFails = release("1.3.0", FAILS_TO_START);
    rHangs = release("1.3.0", HANGS);
    rFine = release("1.3.0", STARTS);
    rLater = release("1.4.0", STARTS.replace("1.3.0", "1.4.0"));
    publish(rOld);
    server = spawn(process.execPath, [path.join(here, "../static-server.mjs"), docroot], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    base = await new Promise((ok) =>
      server.stdout.once("data", (b) => ok(`http://127.0.0.1:${/port (\d+)/.exec(String(b))[1]}`)),
    );
  });
  it("control: an update that works puts it in the Trash and names it", async () => {
    const m = inPlace();
    const r = await install(m, rFine);
    expect(r.code, r.out).toBe(0);
    const where = survivesCleanup(m);
    expect(trashed(m, where), where).toBe(true);
    expect(r.out).toContain(`Your previous app: ${where}`);
    expect(stages(m)).toEqual([]);
  });

  it("the new app does not start: kept and named; the same command with a good release then puts it in the Trash", async () => {
    const m = inPlace();
    const r = await install(m, rFails);
    expect(r.out, "the run did not call the update done").not.toContain("Done. The Baoboo app");
    heldAndNamed(m, survivesCleanup(m), r.out);
    fs.mkdirSync(m.temp);
    const again = await install(m, rLater);
    expect(again.code, again.out).toBe(0);
    const where = survivesCleanup(m);
    expect(trashed(m, where), `${where}\n${again.out}`).toBe(true);
    expect(again.out).toContain(`Your previous app: ${where}`);
    expect(fs.existsSync(plan(m))).toBe(false);
    expect(stages(m)).toEqual([]);
  });

  it("the new app fails its signature check after the swap: kept, named", async () => {
    const m = inPlace();
    fs.writeFileSync(
      path.join(m.bin, "mv"),
      `#!/bin/sh\n/bin/mv "$@" || exit 1\ncase "$1" in */Baoboo.app/Contents) case "$2" in '${m.app}/Contents') rm -rf "$2/_CodeSignature" ;; esac ;; esac\n`,
      { mode: 0o755 },
    );
    const r = await install(m, rFine);
    expect(r.code, r.out).not.toBe(0);
    heldAndNamed(m, survivesCleanup(m), r.out);
  });

  it("the Trash can't be used: it stays in its own folder beside the app, named", async () => {
    const m = inPlace();
    fs.writeFileSync(path.join(m.home, ".Trash"), "not a folder\n");
    const r = await install(m, rFine);
    const where = survivesCleanup(m);
    expect(path.dirname(path.dirname(where)), where).toBe(stagedIn(m));
    expect(r.out).toContain(`kept your previous app files at ${where}.`);
  });

  const failingMv = (m, cases) =>
    fs.writeFileSync(path.join(m.bin, "mv"), `#!/bin/sh\n${cases}\nexec /bin/mv "$@"\n`, {
      mode: 0o755,
    });
  const NEW_WONT_GO_IN = `case "$1" in */.baoboo-install.*/Baoboo.app/Contents) exit 1 ;; esac`;

  it("a failed move, old one put back: it is at its own place again", async () => {
    const m = inPlace();
    failingMv(m, NEW_WONT_GO_IN);
    const r = await install(m, rFine);
    expect(r.code, r.out).not.toBe(0);
    expect(survivesCleanup(m), r.out).toBe(m.app);
    expect(r.out).toContain(`Your previous app is back at ${m.app}.`);
    expect(stages(m).flatMap((s) => markers(s))).toEqual([]);
  });

  it("a failed move, and the old one can't be put back: kept outside the temporary folder, named", async () => {
    const m = inPlace();
    failingMv(m, `${NEW_WONT_GO_IN}\ncase "$1" in */.baoboo-install.*/previous) exit 1 ;; esac`);
    const r = await install(m, rFine);
    expect(r.code, r.out).not.toBe(0);
    const where = survivesCleanup(m);
    expect(path.dirname(path.dirname(where)), where).toBe(stagedIn(m));
    expect(r.out).toContain(`Keep ${where} and contact info@heybaoboo.com.`);
  });

  it("the old files can't be moved away: they stay, and no folder is left behind", async () => {
    const m = inPlace();
    failingMv(m, `case "$2" in */previous) exit 1 ;; esac`);
    const r = await install(m, rFine);
    expect(r.code, r.out).not.toBe(0);
    expect(survivesCleanup(m), r.out).toBe(m.app);
    expect(stages(m)).toEqual([]);
  });

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ])("%s while the new app starts (Ctrl-C and its like): kept, named", async (signal, code) => {
    const m = inPlace();
    const r = await interrupt(m, rHangs, signal);
    expect(r.code, r.out).toBe(code);
    heldAndNamed(m, survivesCleanup(m), r.out);
  });

  it("killed outright: nothing can be said, and it is still outside the temporary folder", async () => {
    const m = inPlace();
    await interrupt(m, rHangs, "SIGKILL");
    const where = survivesCleanup(m);
    expect(path.dirname(path.dirname(where)), where).toBe(stagedIn(m));
    expect(fs.readFileSync(plan(m), "utf8")).toContain(`stage=${path.dirname(where)}\n`);
  });

  it("Ctrl-C in an update of the person's own Applications folder: kept, named", async () => {
    const m = newMac();
    const first = await install(m, rOld);
    expect(first.code, first.out).toBe(0);
    m.app = path.join(m.home, "Applications/Baoboo.app");
    fs.writeFileSync(path.join(m.app, "Contents", MARKER), "old\n");
    background(m);
    const r = await interrupt(m, rHangs, "SIGINT");
    heldAndNamed(m, survivesCleanup(m), r.out);
  });
});

const between = (from, to) => {
  const i = SCRIPT.indexOf(from);
  const j = SCRIPT.indexOf(to, i);
  if (i < 0 || j < 0) throw new Error(`the installer no longer holds: ${i < 0 ? from : to}`);
  return SCRIPT.slice(SCRIPT.lastIndexOf("\n", i) + 1, SCRIPT.indexOf("\n", j) + 1);
};
function swapScript() {
  const head = between('TMP=""; STAGE="";', "trap 'interrupted; exit 130' INT");
  const at = SCRIPT.indexOf('if [ "$RECOVER" = yes ]; then STAGE=');
  if (at < 0) throw new Error("the installer no longer makes its stage folder here");
  const from = SCRIPT.lastIndexOf("\n", at) + 1;
  const rule = between("is_it() {", "plan_swap() {");
  const makeStage = SCRIPT.slice(from).split("\n").slice(0, 2).join("\n");
  const swap = between(
    "  unchanged || { swaphint; refuse_app; }",
    '  say "Installed the Baoboo app in ',
  )
    .split("\n")
    .slice(1, -2)
    .join("\n");
  const finish = between("keep_previous() {", 'OLDCLI="$(command -v baoboo').replace(
    /[^\n]*\n$/,
    "",
  );
  return `set -eu
say() { printf '%s\\n' "$@"; step; }; tell() { say "$@"; }
die() { printf 'Baoboo install: %s\\n' "$*" >&2; exit 1; }
STEP=0; step() { STEP=$((STEP+1)); [ "$STEP" != "$KILL_AT" ] || kill -"$SIG" $$; }
${mac ? "" : `stat() { ${GNU_STAT}; /usr/bin/stat -c "$f" "$3"; }`}
APP="$APP_DIR/Baoboo.app"; RECOVER=no; STAGED=.made; SRC=""; BASE=""; RECORD="$HOME/record"; JOURNAL="$HOME/plan"; APP_NODE="$APP/Contents/MacOS/baoboo-node"; APP_MAIN="$APP/Contents/main.mjs"
OPEN=no; LOCKED=no; HAVE=1.2.3; MIG_RC=0; VERIFIED_NEW_CONTENTS=""; ONE=no
app_executable_here() { step; [ "$EXE" = ok ]; }
verified_app() { :; }
unverified_app() { die "couldn't confirm the signature of $1"; }
mkdir() { step; command mkdir "$@" || return 1; step; }
# the fault chosen for this kind of move: fail (nothing moves), late (moves, then says it failed), taken (something else is there first)
mv() {
  case "$1>$2" in
    *">$HOME/.Trash/"*) fault="$F_TRASH" ;;
    *"/Baoboo.app/Contents>$APP/Contents" | *"/Baoboo.app>$APP") case "$1" in "$STAGE"/*) fault="$F_IN" ;; *) fault="$F_OUT" ;; esac ;;
    *">$APP/Contents" | *">$APP") fault="$F_BACK" ;;
    *) fault="$F_OUT" ;;
  esac
  step
  case "$fault" in
    fail) return 1 ;;
    late) command mv "$@" || return 1; step; return 1 ;;
    taken) command mkdir "$2" ;;
  esac
  command mv "$@" || return 1
  step
}
${head}
${rule}
TMP="$(mktemp -d "$TEMP/baoboo-install.XXXXXX")"
${makeStage}
command mkdir -p "$STAGE/Baoboo.app/Contents/MacOS"; : > "$STAGE/Baoboo.app/Contents/MacOS/baoboo-node"
chmod +x "$STAGE/Baoboo.app/Contents/MacOS/baoboo-node"; : > "$STAGE/Baoboo.app/Contents/main.mjs"
STAGED_CONTENTS="$(ino "$STAGE/Baoboo.app/Contents")"
APP_ID="$(ino "$APP")"
${swap}
${finish}
exit 0
`;
}

function runCase(file, c, n) {
  const dir = path.join(root, `case-${n}`);
  const home = path.join(dir, "home");
  const temp = path.join(dir, "temp");
  const appDir = path.join(dir, "apps");
  const app = path.join(appDir, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(home);
  fs.mkdirSync(temp);
  fs.writeFileSync(path.join(app, "Contents/MacOS/baoboo-node"), "", { mode: 0o755 });
  fs.writeFileSync(path.join(app, "Contents/main.mjs"), "");
  fs.writeFileSync(path.join(app, "Contents", MARKER), "old\n");
  const trash = path.join(home, ".Trash");
  if (c.trash === "file") fs.writeFileSync(trash, "");
  if (c.trash === "link") fs.symlinkSync(temp, trash);
  const child = spawn("/bin/sh", [file], {
    cwd: home,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: "/usr/bin:/bin",
      HOME: home,
      TEMP: temp,
      APP_DIR: appDir,
      INPLACE: c.inplace,
      EXE: c.exe,
      READY: c.ready,
      MODE: c.mode,
      STOPPED: c.stopped,
      KILL_AT: String(c.killAt),
      SIG: c.sig,
      F_OUT: c.out,
      F_IN: c.in,
      F_BACK: c.back,
      F_TRASH: c.trash === "fail" ? "fail" : "ok",
    },
  });
  let text = "";
  child.stdout.on("data", (b) => (text += b));
  child.stderr.on("data", (b) => (text += b));
  return new Promise((ok) =>
    child.on("close", (code, signal) => {
      const why = `case ${n} ${JSON.stringify(c)} -> ${code ?? signal}\n${text}`;
      const found = markers(dir);
      let problem = "";
      const leftTemp = fs.readdirSync(temp).filter((f) => f.startsWith("baoboo-install."));
      if (c.sig !== "KILL" && /parameter not set|unbound variable/.test(text))
        problem = "read a name it never set";
      else if (c.sig !== "KILL" && leftTemp.length) problem = `temporary folder left: ${leftTemp}`;
      else if (c.undisturbed && code !== 0)
        problem = `an undisturbed update ended with ${code ?? signal}`;
      else if (found.length !== 1) problem = `previous apps found: ${found.length}`;
      else {
        const where = path.dirname(found[0]).replace(/\/Contents$/, "");
        const back = where === app;
        const unsure = text.includes("couldn't confirm where your previous app is");
        if (where.startsWith(temp + path.sep)) problem = `left in the temporary folder: ${where}`;
        else if (
          !back &&
          c.sig !== "KILL" &&
          !text.includes(where) &&
          !(unsure && c.back === "taken")
        )
          problem = `not named: ${where}`;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      ok({ problem: problem && `${problem}\n${why}`, text });
    }),
  );
}

function cases(seed, count) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647);
  const pick = (...a) => a[next() % a.length];
  const plain = {
    exe: "ok",
    ready: "0",
    mode: "service",
    stopped: "no",
    out: "ok",
    in: "ok",
    back: "ok",
    trash: "ok",
  };
  const all = [];
  for (const inplace of ["yes", "no"])
    for (const sig of ["INT", "TERM", "HUP", "KILL"])
      for (let killAt = 0; killAt <= 16; killAt += 1)
        all.push({ ...plain, inplace, sig, killAt, undisturbed: killAt === 0 });
  while (all.length < count)
    all.push({
      inplace: pick("yes", "no"),
      sig: pick("INT", "INT", "TERM", "HUP", "KILL"),
      killAt: pick(0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14),
      exe: pick("ok", "ok", "ok", "no"),
      ready: pick("0", "1", "5", "7"),
      mode: pick("service", "pairing"),
      stopped: pick("yes", "no"),
      out: pick("ok", "ok", "ok", "ok", "fail", "late"),
      in: pick("ok", "ok", "ok", "fail", "late", "taken"),
      back: pick("ok", "ok", "fail", "late", "taken"),
      trash: pick("ok", "ok", "ok", "file", "link", "fail"),
    });
  return all;
}

describe("the swap code: faults and signals at any step", () => {
  it("never leaves the previous app in the temporary folder or unnamed (seed 1222, 3000 cases)", async () => {
    const file = path.join(root, "swap.sh");
    fs.writeFileSync(file, swapScript());
    const all = cases(1222, 3000);
    const problems = [];
    const seen = { trash: 0, stage: 0, held: 0, back: 0, keep: 0 };
    let n = 0;
    const worker = async () => {
      while (n < all.length && problems.length < 5) {
        const i = n++;
        const r = await runCase(file, all[i], i);
        if (r.problem) problems.push(r.problem);
        if (r.text.includes("is in the Trash:")) seen.trash += 1;
        if (r.text.includes("kept your previous app files at")) seen.stage += 1;
        if (r.text.includes("kept the previous app files at")) seen.held += 1;
        if (r.text.includes("Your previous app is back at")) seen.back += 1;
        if (r.text.includes("and contact info@heybaoboo.com")) seen.keep += 1;
      }
    };
    await Promise.all([worker(), worker()]);
    expect(problems.join("\n---\n")).toBe("");
    expect(all.filter((c) => c.undisturbed)).toHaveLength(8);
    for (const [way, times] of Object.entries(seen)) expect(times, way).toBeGreaterThan(20);
  });
});
