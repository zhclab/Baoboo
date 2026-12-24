// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { installerEnv } from "../src/core/install-recovery.js";
import { makeTestReleaseKey } from "./release-test-key.js";
import { notOn } from "./platform-skip.js";

const SCRIPT = path.resolve(__dirname, "../packaging/install.sh");
const key = makeTestReleaseKey();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-folders-"));
const files = new Map<string, Buffer>();
let server: http.Server;
let origin = "";

function publish(version: string): void {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const p = path.join(dir, "package");
  fs.mkdirSync(path.join(p, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(p, "package.json"),
    JSON.stringify({ name: "baoboo-cli", version, bin: { baoboo: "bin/baoboo.mjs" } }),
  );
  fs.writeFileSync(
    path.join(p, "bin/baoboo.mjs"),
    `#!/usr/bin/env node
if (process.argv[2] === "status") {
  console.log("baoboo-readiness-v1 1 no_reply - -");
  process.exit(1);
}
console.log("baoboo ${version} (commit test)");
`,
    { mode: 0o755 },
  );
  const name = `baoboo-cli-${version}.tgz`;
  execFileSync("tar", ["-czf", path.join(dir, name), "-C", dir, "package"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const tgz = fs.readFileSync(path.join(dir, name));
  const sha = crypto.createHash("sha256").update(tgz).digest("hex");
  files.clear();
  for (const [n, b] of [
    [name, tgz],
    [`${name}.sha256`, Buffer.from(`${sha}  ${name}\n`)],
    ["latest.json", Buffer.from(JSON.stringify({ version, file: name, sha256: sha }))],
  ] as const) {
    files.set(n, b);
    files.set(`${n}.sig`, Buffer.from(key.sign(n, b)));
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const b = files.get(String(req.url).split("/").pop() ?? "");
    res.writeHead(b ? 200 : 404);
    res.end(b ?? "{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

interface Machine {
  home: string;
  prefix: string;
  script: string;
  tmp: string;
}
function machine(prefixName = "npm-global"): Machine {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const script = path.join(home, "install.sh");
  fs.writeFileSync(
    script,
    fs.readFileSync(SCRIPT, "utf8").replace("@@BAOBOO_RELEASE_KEYS@@", key.pub),
  );
  const tmp = path.join(home, "tmp");
  fs.mkdirSync(tmp);
  return { home, prefix: path.join(home, prefixName), script, tmp };
}

function install(
  m: Machine,
  o: { env?: Record<string, string>; before?: string; args?: string[] } = {},
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const run = `umask 0002\n${o.before ?? ""}\nexec /bin/sh "$0"`;
    const c = spawn("/bin/sh", ["-c", run, m.script, ...(o.args ?? [])], {
      env: {
        PATH: process.env.PATH,
        HOME: m.home,
        TMPDIR: m.tmp,
        BAOBOO_DL_BASE: `${origin}/dl`,
        BAOBOO_HOME: path.join(m.home, ".baoboo"),
        BAOBOO_RESTARTS_AFTER: "1",
        npm_config_prefix: m.prefix,
        npm_config_cache: path.join(m.home, "npm-cache"),
        npm_config_registry: `${origin}/registry/`,
        BAOBOO_NO_UPDATE_CHECK: "1",
        ...o.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => c.kill("SIGKILL"), 90_000);
    c.on("exit", (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
  });
}

const lib = (m: Machine): string => path.join(m.prefix, "lib/node_modules");
const version = (m: Machine): string =>
  execFileSync(path.join(m.prefix, "bin/baoboo"), ["--version"], { encoding: "utf8" }).trim();
const tempLeft = (m: Machine): string[] =>
  fs.readdirSync(m.tmp).filter((n) => /^(tmp\.|baoboo)/.test(n));
const halfDone = (m: Machine): string[] => [
  ...fs.readdirSync(lib(m)).filter((n) => n.startsWith(".baoboo")),
  ...fs.readdirSync(path.join(m.prefix, "bin")).filter((n) => n.startsWith(".baoboo")),
];
function folders(top: string, dir: string, mode: number): void {
  fs.mkdirSync(dir, { recursive: true });
  for (let d = dir; d !== top; d = path.dirname(d)) fs.chmodSync(d, mode);
}
function shim(m: Machine, name: string, body: string): Record<string, string> {
  const dir = path.join(m.home, "shim");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { PATH: `${dir}:${process.env.PATH}` };
}
async function installAndUpdate(m: Machine): Promise<void> {
  for (const v of ["1.0.0", "2.0.0"]) {
    publish(v);
    const r = await install(m);
    expect(r.code, r.out).toBe(0);
    expect(version(m)).toContain(v);
    expect(tempLeft(m)).toEqual([]);
    expect(halfDone(m)).toEqual([]);
  }
}

const posix = !notOn(["win32"], "install.sh is a POSIX shell script");

describe.skipIf(!posix)("ordinary computers install", () => {
  it("umask 0002, a prefix that does not exist yet: first run and update, nothing new is group-writable", async () => {
    const m = machine();
    fs.chmodSync(m.home, 0o775);
    await installAndUpdate(m);
    for (const d of [m.prefix, path.join(m.prefix, "bin"), lib(m), path.join(lib(m), "baoboo-cli")])
      expect(fs.statSync(d).mode & 0o022, d).toBe(0);
  }, 240_000);

  it("nvm under umask 0002: every folder down to the Node version is 0775", async () => {
    const m = machine(".nvm/versions/node/v22.0.0");
    folders(m.home, path.join(m.prefix, "bin"), 0o775);
    folders(m.home, lib(m), 0o775);
    await installAndUpdate(m);
  }, 240_000);

  it("Homebrew: bin and lib are 0775 and belong to a group", async () => {
    const m = machine("homebrew");
    const group =
      process.getgroups?.().find((g) => g !== process.getgid?.()) ?? process.getgid?.() ?? -1;
    for (const d of [path.join(m.prefix, "bin"), lib(m)]) folders(m.home, d, 0o775);
    for (const d of [m.prefix, path.join(m.prefix, "bin"), path.join(m.prefix, "lib"), lib(m)]) {
      fs.chownSync(d, -1, group);
      fs.chmodSync(d, 0o775);
    }
    await installAndUpdate(m);
  }, 240_000);

  it("a folder everyone may write WITH the sticky bit on the way is fine", async () => {
    const m = machine("shared/me");
    fs.mkdirSync(path.join(m.home, "shared"));
    fs.chmodSync(path.join(m.home, "shared"), 0o1777);
    fs.chmodSync(m.tmp, 0o1777);
    await installAndUpdate(m);
  }, 240_000);
});

const CLEAN_PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
const OTHER_USER = 4242;
const own = (m: Machine): string => path.join(m.home, ".npm-global");
const typed = (): Record<string, string> => ({
  npm_config_prefix: "",
  BAOBOO_RESTARTS_AFTER: "",
  SHELL: "/bin/bash",
  PATH: CLEAN_PATH,
});
const npmPrefix = (m: Machine): string =>
  execFileSync("/bin/sh", ["-c", "npm prefix -g"], {
    env: { PATH: CLEAN_PATH, HOME: m.home, npm_config_cache: path.join(m.home, "npm-cache") },
    encoding: "utf8",
  }).trim();
function computer(prefixName: string, mode: number): Machine {
  const m = machine(prefixName);
  for (const d of [path.join(m.prefix, "bin"), lib(m)]) folders(m.home, d, mode);
  fs.writeFileSync(path.join(m.home, ".npmrc"), `prefix=${m.prefix}\n`);
  expect(npmPrefix(m)).toBe(m.prefix);
  return m;
}
function ownedByAnother(m: Machine, top: string): Record<string, string> {
  const preload = path.join(m.home, "other-owner.cjs");
  fs.writeFileSync(
    preload,
    `const fs = require("fs");
for (const name of ["statSync", "lstatSync"]) {
  const real = fs[name];
  fs[name] = function (p, ...rest) {
    const s = real.call(this, p, ...rest);
    if (s && (String(p) + "/").startsWith(${JSON.stringify(top + "/")})) s.uid = ${OTHER_USER};
    return s;
  };
}
`,
  );
  return { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
}
function afterThePrintedLine(m: Machine, out: string): string {
  const line = /^ {2}(export PATH=.*)$/m.exec(out)?.[1] ?? "";
  expect(line, out).toContain(path.join(own(m), "bin"));
  const said = /line to the files? (~\/[\w./]+?)(?: and (~\/[\w./]+?))?, /.exec(out);
  for (const f of [said?.[1], said?.[2]])
    if (f) fs.appendFileSync(path.join(m.home, f.slice(2)), `\n${line}\n`);
  const seen = execFileSync("/bin/bash", ["-lic", "command -v baoboo"], {
    env: { HOME: m.home, PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return seen.trim().split("\n").at(-1) ?? "";
}
const sentences = (out: string): string[] =>
  out.split("\n").filter((l) => l.startsWith("Baoboo goes into a folder of your own"));

describe.skipIf(!posix)("a folder of another user or of everyone is not the end", () => {
  it("a WSL mount shown as 0777: installed into the person's own folder, and updates follow", async () => {
    const m = computer("mnt-c", 0o777);
    fs.chmodSync(m.prefix, 0o777);
    publish("1.0.0");
    const r = await install(m, { env: typed() });
    expect(r.code, r.out).toBe(0);
    expect(sentences(r.out)).toHaveLength(1);
    expect(sentences(r.out)[0]).toMatch(/because everyone on this computer can change the folder /);
    expect(fs.readdirSync(lib(m))).toEqual([]);
    expect(fs.readdirSync(path.join(m.prefix, "bin"))).toEqual([]);
    expect(fs.readFileSync(path.join(m.home, ".npmrc"), "utf8")).toBe(`prefix=${m.prefix}\n`);
    expect(npmPrefix(m)).toBe(m.prefix);
    expect(afterThePrintedLine(m, r.out)).toBe(path.join(own(m), "bin/baoboo"));
    const live = path.join(own(m), "lib/node_modules/baoboo-cli");
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { BAOBOO_UPDATE_REPORT: _report, ...viaUpdate } = installerEnv(
      { ...typed(), BAOBOO_RESTARTS_AFTER: "1", HOME: m.home },
      live,
    );
    publish("2.0.0");
    const update = await install(m, { env: viaUpdate as Record<string, string> });
    expect(update.code, update.out).toBe(0);
    expect(version({ ...m, prefix: own(m) })).toContain("2.0.0");
    expect(fs.readdirSync(lib(m))).toEqual([]);
    expect(tempLeft(m)).toEqual([]);
    const said: string[] = [];
    await uninstallCommand({
      home: path.join(m.home, ".baoboo"),
      env: { HOME: m.home },
      out: (l) => said.push(l),
      deps: {
        service: async () => "none",
        stopBackground: async () => "none",
        stopPid: () => false,
        appLoginItem: async () => "none",
        userHome: m.home,
        isTty: false,
        programDir: live,
      },
    });
    const line = /^ {2}(npm uninstall -g .*)$/m.exec(said.join("\n"))?.[1] ?? "";
    expect(line).toContain(own(m));
    execFileSync("/bin/sh", ["-c", line], {
      env: { PATH: CLEAN_PATH, HOME: m.home, npm_config_cache: path.join(m.home, "npm-cache") },
      stdio: "ignore",
    });
    expect(fs.existsSync(live)).toBe(false);
    expect(npmPrefix(m)).toBe(m.prefix);
  }, 240_000);

  it("a second admin, Homebrew belongs to the first: installed into their own folder", async () => {
    const m = computer("homebrew", 0o775);
    const theirs = path.join(m.prefix, "bin/baoboo");
    fs.writeFileSync(theirs, '#!/bin/sh\necho "baoboo 0.9.0 (first admin)"\n', { mode: 0o755 });
    publish("1.0.0");
    const r = await install(m, {
      env: {
        ...typed(),
        ...ownedByAnother(m, m.prefix),
        PATH: `${path.join(m.prefix, "bin")}:${CLEAN_PATH}`,
      },
    });
    expect(r.code, r.out).toBe(0);
    expect(sentences(r.out)).toHaveLength(1);
    expect(sentences(r.out)[0]).toMatch(/because the folder .* belongs to another user\.$/);
    expect(fs.readdirSync(lib(m))).toEqual([]);
    expect(fs.readdirSync(path.join(m.prefix, "bin"))).toEqual(["baoboo"]);
    expect(execFileSync(theirs, { encoding: "utf8" })).toContain("0.9.0");
    expect(version({ ...m, prefix: own(m) })).toContain("1.0.0");
    expect(afterThePrintedLine(m, r.out)).toBe(path.join(own(m), "bin/baoboo"));
  }, 180_000);

  it("root is still not let into another person's folder", async () => {
    const m = computer("homebrew", 0o755);
    publish("1.0.0");
    const asRoot = shim(m, "id", "echo 0");
    const r = await install(m, {
      env: { ...typed(), ...ownedByAnother(m, m.prefix), PATH: `${m.home}/shim:${CLEAN_PATH}` },
    });
    expect(asRoot.PATH).toContain("shim");
    expect(r.code).toBe(1);
    expect(r.out).toContain("belongs to another user, so Baoboo won't write there as root.");
    expect(r.out).toContain("without sudo");
    expect(fs.readdirSync(lib(m))).toEqual([]);
    expect(fs.existsSync(own(m))).toBe(false);
    expect(npmPrefix(m)).toBe(m.prefix);
  }, 120_000);

  for (const which of ["bin", "lib", "lib/node_modules"])
    it(`only ${which} is 0777: the person's own folder`, async () => {
      const m = computer("npm-global-old", 0o755);
      fs.chmodSync(path.join(m.prefix, which), 0o777);
      publish("1.0.0");
      const r = await install(m, { env: typed() });
      expect(r.code, r.out).toBe(0);
      expect(version({ ...m, prefix: own(m) })).toContain("1.0.0");
      expect(fs.readdirSync(lib(m))).toEqual([]);
    }, 120_000);

  it("an update stays where the running copy is, even there", async () => {
    const m = machine();
    for (const d of [path.join(m.prefix, "bin"), lib(m)]) folders(m.home, d, 0o777);
    await installAndUpdate(m);
    expect(fs.existsSync(path.join(m.home, ".npmrc"))).toBe(false);
  }, 240_000);

  it.skipIf(notOn(["darwin"], "macOS mktemp does not follow TMPDIR"))(
    "a temporary folder like that is not used: the home folder is, and nothing stays",
    async () => {
      const m = machine();
      publish("1.0.0");
      fs.chmodSync(m.tmp, 0o777);
      const log = path.join(m.home, "curl.log");
      const r = await install(m, {
        env: shim(m, "curl", `echo "$@" >> '${log}'; exec /usr/bin/curl "$@"`),
      });
      expect(r.code, r.out).toBe(0);
      expect(fs.readFileSync(log, "utf8")).toContain(`-o ${m.home}/.baoboo-tmp.`);
      expect(fs.readFileSync(log, "utf8")).not.toContain(`-o ${m.tmp}/`);
      expect(fs.readdirSync(m.home).filter((n) => n.startsWith(".baoboo-tmp."))).toEqual([]);
      expect(tempLeft(m)).toEqual([]);
    },
    120_000,
  );
});

describe.skipIf(!posix)("refuse only root in another person's folder", () => {
  it("every state of npm's folder and the own one, by hand or update, root or not", () => {
    const sh = fs.readFileSync(SCRIPT, "utf8");
    const block = sh.slice(
      sh.indexOf("# sets found, and why in words"),
      sh.indexOf("\nfinish_swap ||"),
    );
    expect(block).toContain("look() {");
    const kinds = ["", "open", "owner"];
    const cases: string[] = [];
    const want: string[] = [];
    for (const lib of kinds)
      for (const bin of kinds)
        for (const ownLib of kinds)
          for (const ownBin of kinds)
            for (const flag of ["", "1"])
              for (const uid of [0, 1000])
                for (const mineHome of [true, false])
                  for (const already of [true, false]) {
                    const home = mineHome ? root : "/";
                    const prefix = already ? `${home}/.npm-global` : "/npm";
                    const there = already ? [ownLib, ownBin] : [lib, bin];
                    cases.push(
                      `HOME='${home}' PREFIX='${prefix}' UIDN=${uid} BAOBOO_RESTARTS_AFTER='${flag}' L='${lib}' B='${bin}' OL='${ownLib}' OB='${ownBin}' one`,
                    );
                    const rootIn = uid === 0 && there.includes("owner");
                    const moves =
                      !already &&
                      flag !== "1" &&
                      there.some((k) => k !== "") &&
                      (uid !== 0 || mineHome);
                    const refused =
                      rootIn || (moves && uid === 0 && [ownLib, ownBin].includes("owner"));
                    want.push(refused ? "refused" : moves ? "own" : "stays");
                  }
    expect(cases).toHaveLength(1296);
    const script = `set -eu
DIE_HAS_ADVICE=0
say() { :; }
die() { exit 7; }
id() { echo "$UIDN"; }
stranger_dir() {
  case "$1" in
    "$HOME/.npm-global/lib/node_modules") k="$OL" ;; "$HOME/.npm-global/bin") k="$OB" ;;
    /npm/lib/node_modules) k="$L" ;; /npm/bin) k="$B" ;; *) exit 9 ;;
  esac
  [ -z "$k" ] || printf '%s %s' "$k" "$1"
}
one() {
  r=0
  ( ROOT="$PREFIX/lib/node_modules"; BIN_DIR="$PREFIX/bin"; export BAOBOO_RESTARTS_AFTER
${block}
    [ "$OWN_MOVE" = yes ] && echo own || echo stays ) || r=$?
  case "$r" in 0) ;; 7) echo refused ;; *) echo "broke $r" ;; esac
}
${cases.join("\n")}
`;
    const out = execFileSync("/bin/sh", [], { input: script, encoding: "utf8" }).trim().split("\n");
    expect(out).toEqual(want);
    for (const w of ["refused", "own", "stays"])
      expect(want.filter((x) => x === w).length).toBeGreaterThan(50);
  }, 120_000);
});

describe.skipIf(!posix)("nothing is left behind", () => {
  it("a killed first run, then a second: no half-made copy, link or temporary folder stays", async () => {
    const m = machine();
    publish("1.0.0");
    const cut = await install(m, { env: shim(m, "mv", "kill -9 $PPID; sleep 5") });
    expect(cut.code).not.toBe(0);
    expect(tempLeft(m), "the download folder was cleared before the swap").toEqual([]);
    expect(halfDone(m).some((n) => n.startsWith(".baoboo-cli-new."))).toBe(true);
    fs.mkdirSync(path.join(m.prefix, "bin"), { recursive: true });
    fs.symlinkSync("/nowhere", path.join(m.prefix, "bin/.baoboo.999999999"));
    const running = `.baoboo-cli-new.${process.pid}`;
    fs.mkdirSync(path.join(lib(m), running));
    const r = await install(m);
    expect(r.code, r.out).toBe(0);
    expect(version(m)).toContain("1.0.0");
    expect(halfDone(m)).toEqual([running]);
    expect(tempLeft(m)).toEqual([]);
  }, 240_000);

  it("a killed run's half-made copy with the SAME process number (containers) does not stop the next run", async () => {
    const m = machine();
    publish("1.0.0");
    fs.mkdirSync(lib(m), { recursive: true });
    const r = await install(m, {
      before: 'mkdir "$1/.baoboo-cli-new.$$"; touch "$1/.baoboo-cli-new.$$/x"',
      args: [lib(m)],
    });
    expect(r.code, r.out).toBe(0);
    expect(halfDone(m)).toEqual([]);
  }, 120_000);

  for (const [signal, code] of [
    ["HUP", 129],
    ["INT", 130],
    ["TERM", 143],
  ] as const)
    it(`${signal} during the download ends the run and removes the temporary folder`, async () => {
      const m = machine();
      publish("1.0.0");
      const r = await install(m, { env: shim(m, "curl", `kill -${signal} $PPID; exit 0`) });
      expect(r.code, r.out).toBe(code);
      expect(tempLeft(m)).toEqual([]);
    }, 120_000);

  it("a download that cannot be reached leaves no temporary folder", async () => {
    const m = machine();
    const r = await install(m, { env: { BAOBOO_DL_BASE: "http://127.0.0.1:9/dl" } });
    expect(r.code).toBe(1);
    expect(tempLeft(m)).toEqual([]);
  }, 120_000);
});

const RULE = /stranger_dir\(\) \{\n {2}node -e '\n([\s\S]*?)\n' "\$1"\n\}/.exec(
  fs.readFileSync(SCRIPT, "utf8"),
)?.[1];
const check = new Function("require", "process", RULE ?? "") as (r: unknown, p: unknown) => void;
const STRANGER = 4242;
interface Entry {
  mode: number;
  uid: number;
}
interface Tree {
  nodes: Map<string, Entry>;
  links: Map<string, { to: string; uid: number }>;
}

function follow(t: Tree, at: string): string | null {
  let cur = "/";
  for (const part of at.split("/").filter(Boolean)) {
    const next = path.posix.join(cur, part);
    cur = t.links.get(next)?.to ?? next;
    if (!t.nodes.has(cur)) return null;
  }
  return cur;
}
function lstat(t: Tree, at: string): Entry {
  const parent = follow(t, path.posix.dirname(at)) as string;
  const link = t.links.get(path.posix.join(parent, path.posix.basename(at)));
  return link ? { mode: 0o777, uid: link.uid } : (t.nodes.get(follow(t, at) as string) as Entry);
}
function ask(t: Tree, target: string, uid: number, sudo: number | undefined): string {
  let said = "";
  const exit = new Error("exit");
  const fakeFs = {
    existsSync: (p: string) => follow(t, p) !== null,
    realpathSync: (p: string) => follow(t, p) as string,
    statSync: (p: string) => t.nodes.get(follow(t, p) as string) as Entry,
    lstatSync: (p: string) => lstat(t, p),
  };
  try {
    check((n: string) => (n === "fs" ? fakeFs : path.posix), {
      argv: ["node", target],
      getuid: () => uid,
      env: sudo === undefined ? {} : { SUDO_UID: String(sudo) },
      stdout: { write: (text: string) => (said += text) },
      exit: () => {
        throw exit;
      },
    });
  } catch (error) {
    if (error !== exit) throw error;
  }
  return said;
}
const up = (p: string): string[] => (p === "/" ? ["/"] : [p, ...up(path.posix.dirname(p))]);
const open = (e: Entry): boolean => (e.mode & 0o002) !== 0 && (e.mode & 0o1000) === 0;

describe.skipIf(!posix)("the folder rule", () => {
  it("every mode, every kind of owner", () => {
    expect(RULE).toBeDefined();
    for (const [owner, mine] of [
      [0, true],
      [1000, true],
      [1001, true],
      [STRANGER, false],
    ] as const)
      for (let mode = 0; mode <= 0o7777; mode++) {
        const t: Tree = {
          nodes: new Map([
            ["/", { mode: 0o755, uid: 0 }],
            ["/d", { mode, uid: owner }],
          ]),
          links: new Map(),
        };
        const want = !mine ? "owner /d" : open({ mode, uid: owner }) ? "open /d" : "";
        expect(ask(t, "/d/not/yet", 1000, 1001), `${owner} ${mode.toString(8)}`).toBe(want);
      }
  });

  it("20000 made-up trees, with links and folders not there yet (seed 32)", () => {
    let seed = 32;
    const rnd = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
      return ((x ^ (x >>> 14)) >>> 0) % n;
    };
    const seen = { fine: 0, open: 0, owner: 0, linkOnly: 0 };
    for (let i = 0; i < 20_000; i++) {
      const uid = [0, 1000][rnd(2)] as number;
      const sudo = rnd(2) ? 1001 : undefined;
      const mine = [0, uid, sudo ?? 0];
      const owner = (): number =>
        rnd(12) ? (mine[rnd(mine.length)] as number) : rnd(2) ? STRANGER : 1001;
      const entry = (): Entry => ({
        mode: rnd(12) ? [0o755, 0o775, 0o700, 0o2775, 0o1777][rnd(5)]! : rnd(0o10000),
        uid: owner(),
      });
      const t: Tree = { nodes: new Map([["/", entry()]]), links: new Map() };
      const grow = (from: string, name: string, n: number): string => {
        let d = from;
        for (let k = 0; k < n; k++) t.nodes.set((d = path.posix.join(d, `${name}${k}`)), entry());
        return d;
      };
      let at = grow("/", "a", 1 + rnd(3));
      let link: string | undefined;
      if (!rnd(3)) {
        const to = grow("/", "b", 1 + rnd(3));
        const below = grow(to, "c", rnd(3));
        link = path.posix.join(at, "link");
        t.links.set(link, { to, uid: owner() });
        at = link + below.slice(to.length);
      }
      const folders = [
        ...up(at).map((p) => follow(t, p) as string),
        ...up(follow(t, at) as string),
      ].map((p) => t.nodes.get(p) as Entry);
      const badLink = link !== undefined && !mine.includes(t.links.get(link)!.uid);
      const refused = badLink || folders.some((e) => open(e) || !mine.includes(e.uid));
      const said = ask(t, at + (rnd(2) ? "/new/dir" : ""), uid, sudo);
      expect(said !== "", `case ${i}: ${at} ${said}`).toBe(refused);
      const strangers = badLink || folders.some((e) => !mine.includes(e.uid));
      expect(said.startsWith("owner "), `case ${i}: ${at} ${said}`).toBe(strangers);
      if (!refused) seen.fine++;
      else if (said.startsWith("open ")) {
        seen.open++;
        expect(open(t.nodes.get(follow(t, said.slice(5)) as string) as Entry)).toBe(true);
      } else {
        seen.owner++;
        const p = said.slice("owner ".length);
        const target = t.nodes.get(follow(t, p) as string) as Entry;
        expect(!mine.includes(target.uid) || !mine.includes(lstat(t, p).uid)).toBe(true);
        if (mine.includes(target.uid)) seen.linkOnly++;
      }
    }
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(50);
  });
});
