// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global Buffer, process */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  NOT_NOTARIZED,
  SIGNED_NAME,
  bakeInstaller,
  checkDmg,
  installCommand,
  make,
  signedFromManifest,
} from "./make-install-files.mjs";
import { appFilesText } from "./app-files.mjs";
import { macChoices, releaseVerified } from "./site/download-choice.mjs";
import { asciiProblems, visibleText, wordingProblems } from "./wording.mjs";
import { rawPublicKey, signFile } from "../../apps/daemon/scripts/lib/release-sign.mjs";
import {
  safeBake,
  safeEnv,
  standInDir,
  stubRemaining,
  signStandIn,
  STAND_IN_TEAM,
} from "./test/host-safe.mjs";
import { assertVerifiedMacDownload } from "./test/mac-download-contract.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(here, "install-macos.sh"), "utf8");
const LAB = process.env.BAOBOO_TEST_TMP ?? "";
const root = fs.mkdtempSync(
  path.join(LAB && fs.existsSync(LAB) ? LAB : os.tmpdir(), "install-test-"),
);
const key = crypto.generateKeyPairSync("ed25519").privateKey;
const other = crypto.generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const mac = process.platform === "darwin";
vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

function fakeApp(dir, version, id = "com.heybaoboo.desktop") {
  const app = path.join(dir, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents/Resources/native"), { recursive: true });
  fs.writeFileSync(
    path.join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`,
  );
  fs.writeFileSync(path.join(app, "Contents/MacOS/baoboo-desktop"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(app, "Contents/Resources/native/baoboo-approve-helper"),
    `helper ${version}\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(app, "Contents/MacOS/baoboo-node"),
    `#!/bin/sh\ncase "$*" in *" status --ready --expect "*) printf "%s\\n" "baoboo-readiness-v1 1 no_reply - -"; exit 1 ;; esac\necho "baoboo ${version}"\ncase "$*" in *" uninstall --delete-keys"*) v=deleted ;; *" uninstall"*) if [ -d "$HOME/.baoboo" ]; then v=kept; else v=deleted; fi ;; *) v= ;; esac\n[ -z "$v" ] || [ -z "\${BAOBOO_UNINSTALL_RESULT:-}" ] || printf 'home=%s\\nverdict=%s\\n' "$HOME/.baoboo" "$v" > "$BAOBOO_UNINSTALL_RESULT"\n`,
    { mode: 0o755 },
  );
  fs.mkdirSync(path.join(app, "Contents/Resources/sidecar"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signStandIn(app, { identifier: id });
}

function fakeCli(dir, version, { shrinkwrap = true, fakeShrinkwrapName = false } = {}) {
  const pkg = path.join(dir, "package");
  fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "baoboo-cli", version, bin: { baoboo: "bin/baoboo.mjs" } }),
  );
  fs.writeFileSync(
    path.join(pkg, "bin/baoboo.mjs"),
    `#!/usr/bin/env node\nconsole.log("baoboo ${version}");\n`,
    { mode: 0o755 },
  );
  if (shrinkwrap)
    fs.writeFileSync(
      path.join(pkg, "npm-shrinkwrap.json"),
      JSON.stringify({
        name: "baoboo-cli",
        version,
        lockfileVersion: 3,
        packages: { "": { name: "baoboo-cli", version } },
      }),
    );
  if (fakeShrinkwrapName) {
    fs.mkdirSync(path.join(pkg, "x\npackage"));
    fs.writeFileSync(path.join(pkg, "x\npackage/npm-shrinkwrap.json"), "{}");
  }
  const tgz = path.join(dir, `baoboo-cli-${version}.tgz`);
  execFileSync("tar", ["-czf", tgz, "-C", dir, "package"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return tgz;
}

function release(version, o = {}) {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const out = path.join(root, `rel-${version}-${crypto.randomUUID().slice(0, 6)}`);
  make({
    out,
    version,
    base: "http://127.0.0.1:1",
    mode: o.dmg || o.manifestText ? "release" : "rehearsal",
    app: o.app ?? fakeApp(dir, version),
    arch: o.arch ?? "universal",
    cli: o.noCli
      ? undefined
      : fakeCli(dir, version, {
          shrinkwrap: o.shrinkwrap ?? true,
          fakeShrinkwrapName: o.fakeShrinkwrapName,
        }),
    dmg: o.dmg,
    manifestText: o.manifestText,
    manifestSig: o.manifestSig,
    minimum: o.minimum,
    checkRun: o.checkRun,
    signingKey: key,
    keys: KEYS,
  });
  return out;
}

const rootFile = path.join(root, "docroot.txt");
const publish = (dir) => fs.writeFileSync(rootFile, dir);
const servers = [];
function serve(args) {
  const c = spawn(process.execPath, [path.join(here, "static-server.mjs"), rootFile, ...args], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  servers.push(c);
  return new Promise((ok) =>
    c.stdout.once("data", (b) => ok(Number(/port (\d+)/.exec(String(b))[1]))),
  );
}
let base, tlsBase, caFile;

beforeAll(async () => {
  publish(root);
  base = `http://127.0.0.1:${await serve([])}`;
  const kf = path.join(root, "tls.key");
  caFile = path.join(root, "tls.crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      kf,
      "-out",
      caFile,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  tlsBase = `https://127.0.0.1:${await serve([kf, caFile])}`;
});
afterAll(() => {
  for (const c of servers) c.kill();
  fs.rmSync(root, { recursive: true, force: true });
});

function newHome() {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  fs.mkdirSync(path.join(home, "prefix/bin"), { recursive: true });
  return home;
}
function install(home, args = [], o = {}) {
  const script = path.join(home, "install-macos.sh");
  fs.writeFileSync(
    script,
    o.script ??
      safeBake(SCRIPT, {
        base: o.base ?? base,
        keys: o.keys ?? KEYS,
        minVersion: o.minVersion,
      }),
  );
  const r = spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    cwd: home,
    env: {
      PATH: `${path.join(home, "prefix/bin")}:${standInDir()}:${o.noNode ? "" : path.dirname(process.execPath) + ":"}/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
      npm_config_prefix: path.join(home, "prefix"),
      npm_config_cache: path.join(home, "npm-cache"),
      ...safeEnv(),
      ...(o.env ?? {}),
    },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const appPath = (home, name = "Baoboo.app") => path.join(home, "Applications", name);
const appId = (home) =>
  execFileSync("/usr/bin/stat", ["-f", "%i:%B", appPath(home)], { encoding: "utf8" }).trim();
const appVersion = (home) =>
  execFileSync(
    "/usr/libexec/PlistBuddy",
    ["-c", "Print :CFBundleShortVersionString", path.join(appPath(home), "Contents/Info.plist")],
    { encoding: "utf8" },
  ).trim();
const cliVersion = (home) =>
  execFileSync(path.join(home, ".local/bin/baoboo"), ["--version"], { encoding: "utf8" }).trim();
function tree(home) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(home, p);
      if (["install-macos.sh", "npm-cache", "prefix"].includes(rel)) continue;
      out.push(rel);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(home);
  return out.sort();
}

describe.skipIf(!mac)("install-macos.sh", () => {
  const v1 = () => release("1.2.3");
  let r1, r2;
  beforeAll(() => {
    r1 = v1();
    r2 = release("1.3.0");
  });

  const PAGE_TOKEN = `PAIR-${"ABCD-".repeat(6)}EF`;
  const pathCommand = (out) => out.split("\n").find((l) => l.trim().startsWith("grep -qxF"));
  const ourLine = 'export PATH="$HOME/.local/bin:$PATH" # added by the Baoboo installer';
  const timesIn = (file) =>
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l === ourLine).length;
  const pasteTwice = (home, cmd) => {
    for (let i = 0; i < 2; i++) {
      const p = spawnSync("sh", ["-c", cmd], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
      expect(p.status).toBe(0);
    }
  };
  const loginShellFinds = (shell, home) =>
    spawnSync(shell, ["-l", "-c", "command -v baoboo"], {
      encoding: "utf8",
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    }).stdout.trim();

  it.each(["/bin/sh", "/bin/dash", "/bin/ksh"])(
    "prints a command for ~/.profile that %s really reads, and it adds the line once",
    (shell) => {
      publish(r1);
      const home = newHome();
      const r = install(home, [], { env: { SHELL: shell } });
      expect(r.code, r.out).toBe(0);
      const file = path.join(home, ".profile");
      expect(r.out).toContain(`the file ${file}`);
      expect(loginShellFinds(shell, home)).not.toBe(path.join(home, ".local/bin/baoboo"));
      pasteTwice(home, pathCommand(r.out));
      expect(timesIn(file)).toBe(1);
      expect(loginShellFinds(shell, home)).toBe(path.join(home, ".local/bin/baoboo"));
    },
  );

  const byHand = (out) => {
    const lines = out.split("\n");
    const at = lines.findIndex((l) =>
      l.startsWith("To use the baoboo command in new terminals, add"),
    );
    return at < 0 ? undefined : { ask: lines[at], line: lines[at + 1].trim() };
  };
  it.each(["/bin/tcsh", "/bin/csh"])(
    "gives %s a line to add by hand that it really reads",
    (shell) => {
      publish(r1);
      const home = newHome();
      const r = install(home, [], { env: { SHELL: shell } });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("export PATH");
      fs.writeFileSync(path.join(home, ".cshrc"), `${byHand(r.out).line}\n`);
      const p = spawnSync(shell, ["-c", "which baoboo"], {
        encoding: "utf8",
        env: { HOME: home, PATH: "/usr/bin:/bin" },
      });
      expect(p.stdout.trim(), p.stderr).toBe(path.join(home, ".local/bin/baoboo"));
      expect(p.stderr).toBe("");
    },
  );

  it.each(["/usr/local/bin/nu", "/usr/local/bin/xonsh", "/usr/local/bin/pwsh"])(
    "names only the folder for %s, whose syntax the installer does not know",
    (shell) => {
      publish(r1);
      const home = newHome();
      const r = install(home, [], { env: { SHELL: shell } });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("export PATH");
      expect(r.out).not.toContain("setenv");
      expect(byHand(r.out), r.out).toEqual({
        ask: "To use the baoboo command in new terminals, add this folder to your shell's PATH:",
        line: path.join(home, ".local/bin"),
      });
    },
  );

  it.each(["/usr/local/bin/fish", "/bin/tcsh", "/bin/csh"])(
    "prints no file command for %s: the full command is named",
    (shell) => {
      publish(r1);
      const home = newHome();
      const r = install(home, [], { env: { SHELL: shell } });
      expect(r.code, r.out).toBe(0);
      expect(pathCommand(r.out), r.out).toBeUndefined();
      expect(r.out).not.toContain(".zprofile");
      expect(r.out).toContain(`type '${path.join(home, ".local/bin/baoboo")}' in place of baoboo`);
    },
  );

  it.each([
    ["/bin/zsh", ".zshrc"],
    ["/bin/bash", ".bashrc"],
  ])(
    "with %s and a linked %s, the command names that file and adds the line to it",
    (shell, rc) => {
      publish(r1);
      const home = newHome();
      const target = path.join(home, "dotfiles-rc");
      fs.writeFileSync(target, "# the owner's own\n");
      fs.symlinkSync(target, path.join(home, rc));
      const r = install(home, [], { env: { SHELL: shell } });
      expect(r.code, r.out).toBe(0);
      expect(timesIn(target)).toBe(0);
      expect(r.out).toContain(`the file ${path.join(home, rc)}`);
      expect(byHand(r.out).line).toBe(`export PATH="${path.join(home, ".local/bin")}:$PATH"`);
      pasteTwice(home, pathCommand(r.out));
      expect(timesIn(target)).toBe(1);
    },
  );

  it("prints no command for a settings file that cannot be written", () => {
    publish(r1);
    const home = newHome();
    fs.writeFileSync(path.join(home, ".profile"), "# locked\n", { mode: 0o400 });
    const r = install(home, [], { env: { SHELL: "/bin/sh" } });
    expect(r.code, r.out).toBe(0);
    expect(pathCommand(r.out), r.out).toBeUndefined();
  });

  it("shows the command on the web page's route too (--pair), where the details are silent", () => {
    publish(r1);
    const home = newHome();
    const r = install(home, [], {
      env: { SHELL: "/bin/sh", BAOBOO_PAIR_TOKEN: PAGE_TOKEN },
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("Signature ok.");
    expect(r.out).toContain(`the file ${path.join(home, ".profile")}`);
    expect(pathCommand(r.out), r.out).toBeTruthy();
    expect(r.out).not.toContain("easy way");
    expect(r.out).toContain("When this has finished, paste this command to make baoboo work");
  });

  it("installs the app into ~/Applications and the baoboo command beside it, after checking the signature", () => {
    publish(r1);
    const home = newHome();
    const r = install(home);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Signature ok.");
    expect(r.out).toContain("Installed the Baoboo app in ");
    expect(r.out).not.toContain("(updated)");
    expect(appVersion(home)).toBe("1.2.3");
    expect(cliVersion(home)).toBe("baoboo 1.2.3");
    expect(execFileSync("xattr", [appPath(home)], { encoding: "utf8" })).not.toContain(
      "com.apple.quarantine",
    );
    expect(r.out).not.toMatch(/sudo /);
  });

  it("the same version with its program gone is said to be missing or incomplete, with the next step, and nothing is changed", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.rmSync(path.join(appPath(home), "Contents/MacOS/baoboo-node"), { force: true });
    fs.writeFileSync(path.join(appPath(home), "Contents/marker"), "kept");
    const r = install(home);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("is missing or incomplete at ");
    expect(r.out).toContain(
      "If it's still there, move it to the Trash. Then run the install command again.",
    );
    expect(fs.readFileSync(path.join(appPath(home), "Contents/marker"), "utf8")).toBe("kept");
  });
  it("runs again: nothing to do at the same version; updates in place to a newer one; refuses an older one", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.writeFileSync(path.join(appPath(home), "Contents/marker"), "old");
    const same = install(home);
    expect(same.code, same.out).toBe(0);
    expect(same.out).toContain("This version of Baoboo is already installed");
    expect(fs.existsSync(path.join(appPath(home), "Contents/marker"))).toBe(true);
    publish(r2);
    const up = install(home);
    expect(up.code, up.out).toBe(0);
    expect(up.out).toContain("Installed the Baoboo app in ");
    expect(up.out).toContain("(updated).");
    expect(appVersion(home)).toBe("1.3.0");
    expect(fs.existsSync(path.join(appPath(home), "Contents/marker"))).toBe(false);
    expect(cliVersion(home)).toBe("baoboo 1.3.0");
    expect(fs.readdirSync(path.join(home, "Applications"))).toEqual(["Baoboo.app"]);
    publish(r1);
    const down = install(home);
    expect(down.code).toBe(1);
    expect(down.out).toContain(
      "the Baoboo on offer is older than this installer allows. Nothing was changed.",
    );
    expect(down.out).not.toMatch(/BAOBOO_|force|override/i);
    expect(appVersion(home)).toBe("1.3.0");
  });

  it("--uninstall keeps the install record when a step failed, and says only what it checked", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    const rec = path.join(
      home,
      "Library/Application Support/com.heybaoboo.install/Baoboo.installed",
    );
    expect(fs.existsSync(rec)).toBe(true);
    fs.writeFileSync(
      path.join(home, "prefix/bin/rm"),
      '#!/bin/sh\ncase "$*" in *Baoboo.app*) exit 1;; esac\nexec /bin/rm "$@"\n',
      { mode: 0o755 },
    );
    const u = install(home, ["--uninstall"]);
    expect(u.out).toContain("Removal is incomplete. Baoboo kept its removal record.");
    expect(fs.existsSync(rec)).toBe(true);
    expect(u.out).not.toContain("left local files");
    fs.rmSync(path.join(home, "prefix/bin/rm"));
    const again = install(home, ["--uninstall"]);
    expect(again.out).not.toContain("kept its install record");
    expect(fs.existsSync(rec)).toBe(false);
  });
  it("--uninstall removes exactly what it installed and keeps the user's data", () => {
    publish(r1);
    const home = newHome();
    fs.mkdirSync(path.join(home, ".baoboo"));
    fs.writeFileSync(path.join(home, ".baoboo/keep"), "data");
    fs.mkdirSync(path.join(home, "Applications/Other.app"), { recursive: true });
    const before = tree(home);
    expect(install(home).code).toBe(0);
    const u = install(home, ["--uninstall"]);
    expect(u.code, u.out).toBe(0);
    expect(u.out).toContain("Removed");
    const kept =
      "To delete it later, install Baoboo again with the Terminal command from the Baoboo page, then run the removal command with --delete-keys.";
    expect(u.out).toContain(kept);
    expect(tree(home)).toEqual(
      [
        ...before,
        "Library",
        "Library/Application Support",
        "Library/Application Support/com.heybaoboo.install",
        "Library/Application Support/com.heybaoboo.install/Baoboo.installed",
        "Library/Application Support/com.heybaoboo.install/install-macos.sh",
      ].sort(),
    );
    expect(fs.existsSync(path.join(home, "prefix/bin/baoboo"))).toBe(false);
    const again = install(home, ["--uninstall"]);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain(kept);
    expect(fs.readFileSync(path.join(home, ".baoboo/keep"), "utf8")).toBe("data");
  });

  it("uninstall in a home that never had ~/.baoboo creates none and names only what is there", () => {
    publish(r1);
    const home = newHome();
    expect(install(home).code).toBe(0);
    fs.rmSync(path.join(home, ".baoboo"), { recursive: true, force: true });
    const u = install(home, ["--uninstall"]);
    expect(u.code, u.out).toBe(0);
    expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
    expect(u.out).not.toMatch(/~\/\.baoboo|was not installed/);
  });

  it("--uninstall with no removal record gives a real contact, not a dead end", () => {
    publish(r1);
    const home = newHome();
    const u = install(home, ["--uninstall"]);
    expect(u.code).not.toBe(0);
    expect(u.out).toContain("The removal record is missing. Email info@heybaoboo.com");
  });

  it("does not overwrite a Baoboo.app it did not install", () => {
    publish(r1);
    const home = newHome();
    fs.mkdirSync(path.join(appPath(home), "Contents"), { recursive: true });
    fs.writeFileSync(path.join(appPath(home), "Contents/mine"), "x");
    const r = install(home);
    expect(r.code).toBe(1);
    expect(r.out).toContain("this installer cannot find its removal record");
    expect(fs.readFileSync(path.join(appPath(home), "Contents/mine"), "utf8")).toBe("x");
  });

  it("refuses an archive changed after signing, before unpacking anything", () => {
    const rel = v1();
    const f = path.join(rel, "1.2.3/Baoboo-1.2.3-mac-universal.app.tar.gz");
    fs.appendFileSync(f, Buffer.from([0]));
    publish(rel);
    const home = newHome();
    const r = install(home);
    expect(r.code).toBe(1);
    expect(r.out).toContain("does not match the signed file list");
    expect(fs.readdirSync(path.join(home, "Applications"))).toEqual([]);
  });

  it("refuses a list that is unsigned, signed by another key, signed under another name, or edited", () => {
    const cases = {
      unsigned: (rel) => fs.rmSync(path.join(rel, "SHA256SUMS.sig")),
      otherKey: (rel) =>
        fs.writeFileSync(
          path.join(rel, "SHA256SUMS.sig"),
          signFile(SIGNED_NAME, fs.readFileSync(path.join(rel, "SHA256SUMS")), other) + "\n",
        ),
      otherName: (rel) =>
        fs.writeFileSync(
          path.join(rel, "SHA256SUMS.sig"),
          signFile("SHA256SUMS", fs.readFileSync(path.join(rel, "SHA256SUMS")), key) + "\n",
        ),
      edited: (rel) =>
        fs.appendFileSync(path.join(rel, "SHA256SUMS"), `${"0".repeat(64)}  1.2.3/extra\n`),
    };
    for (const [name, spoil] of Object.entries(cases)) {
      const rel = v1();
      spoil(rel);
      publish(rel);
      const home = newHome();
      const r = install(home);
      expect(r.code, name).toBe(1);
      expect(r.out, name).toMatch(/couldn't (verify|download) the file list's signature/);
      expect(fs.existsSync(path.join(home, "Applications")), name).toBe(false);
    }
  });

  it("refuses an archive that would unpack outside Baoboo.app, and an app that is not Baoboo", () => {
    const dir = fs.mkdtempSync(path.join(root, "evil-"));
    fakeApp(dir, "1.2.3");
    fs.writeFileSync(path.join(dir, "evil"), "x");
    const tgz = path.join(dir, "evil.app.tar.gz");
    execFileSync("tar", ["-czf", tgz, "-C", dir, "Baoboo.app", "evil"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const rel = v1();
    const target = path.join(rel, "1.2.3/Baoboo-1.2.3-mac-universal.app.tar.gz");
    fs.copyFileSync(tgz, target);
    const sums = fs
      .readFileSync(path.join(rel, "SHA256SUMS"), "utf8")
      .replace(
        /^[0-9a-f]{64}(?= {2}1\.2\.3\/Baoboo)/m,
        crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex"),
      );
    fs.writeFileSync(path.join(rel, "SHA256SUMS"), sums);
    fs.writeFileSync(
      path.join(rel, "SHA256SUMS.sig"),
      signFile(SIGNED_NAME, Buffer.from(sums), key) + "\n",
    );
    publish(rel);
    let r = install(newHome());
    expect(r.code).toBe(1);
    expect(r.out).toContain("outside Baoboo.app");

    const rel2 = release("1.2.3", {
      app: fakeApp(fs.mkdtempSync(path.join(root, "x-")), "1.2.3", "com.example.other"),
    });
    publish(rel2);
    r = install(newHome());
    expect(r.code).toBe(1);
    expect(r.out).toContain("is not Baoboo 1.2.3");
  });

  function replaceArchive(rel, version, tgz) {
    const target = path.join(rel, `${version}/Baoboo-${version}-mac-universal.app.tar.gz`);
    fs.copyFileSync(tgz, target);
    const sums = fs
      .readFileSync(path.join(rel, "SHA256SUMS"), "utf8")
      .replace(
        new RegExp(`^[0-9a-f]{64}(?= {2}${version.replace(/\./g, "\\.")}/Baoboo)`, "m"),
        crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex"),
      );
    fs.writeFileSync(path.join(rel, "SHA256SUMS"), sums);
    fs.writeFileSync(
      path.join(rel, "SHA256SUMS.sig"),
      signFile(SIGNED_NAME, Buffer.from(sums), key) + "\n",
    );
    publish(rel);
  }
  function hostileTgz(kind) {
    const dir = fs.mkdtempSync(path.join(root, `hostile-${kind}-`));
    fakeApp(dir, "1.2.3");
    const out = path.join(dir, "h.tar.gz");
    const py = `
import sys, tarfile, io
kind, src, out = sys.argv[1:4]
with tarfile.open(out, "w:gz") as t:
    t.add(src + "/Baoboo.app", arcname="Baoboo.app")
    def add(name, **kw):
        i = tarfile.TarInfo(name)
        for k, v in kw.items(): setattr(i, k, v)
        t.addfile(i, io.BytesIO(b"x") if i.type == tarfile.REGTYPE else None) if i.type != tarfile.REGTYPE else (setattr(i, "size", 1), t.addfile(i, io.BytesIO(b"x")))
    if kind == "dotdot": add("Baoboo.app/Contents/../../escaped")
    if kind == "symlink": add("Baoboo.app/Contents/link", type=tarfile.SYMTYPE, linkname="/tmp")
    if kind == "inner-symlink": add("Baoboo.app/Contents/link", type=tarfile.SYMTYPE, linkname="MacOS")
    if kind == "hardlink": add("Baoboo.app/Contents/hard", type=tarfile.LNKTYPE, linkname="Baoboo.app/Contents/Info.plist")
    if kind == "newline": add("Baoboo.app/Contents/a\\nBaoboo.app")
    if kind == "control": add("Baoboo.app/Contents/a\\x1b[2Jb")
`;
    execFileSync("/usr/bin/python3", ["-I", "-c", py, kind, dir, out]);
    return out;
  }

  it("its own path filter refuses '..', links of any kind and hard links, without relying on bsdtar (review)", () => {
    for (const [kind, why] of [
      ["dotdot", "a file path that leaves the app folder"],
      ["symlink", "links or special files"],
      ["inner-symlink", "links or special files"],
      ["hardlink", "links or special files"],
      ["newline", "a file name with a hidden control character"],
      ["control", "a file name with a hidden control character"],
    ]) {
      const rel = v1();
      replaceArchive(rel, "1.2.3", hostileTgz(kind));
      const home = newHome();
      const r = install(home);
      expect(r.code, `${kind}: ${r.out}`).toBe(1);
      expect(r.out).toContain(why);
      expect(fs.existsSync(appPath(home))).toBe(false);
      expect(fs.readdirSync(path.join(home, "Applications"))).toEqual([]);
    }
  });

  it("never writes through a linked install record or record folder (review)", () => {
    publish(r1);
    const home = newHome();
    const elsewhere = fs.mkdtempSync(path.join(root, "elsewhere-"));
    const recDir = path.join(home, "Library/Application Support/com.heybaoboo.install");
    fs.mkdirSync(path.dirname(recDir), { recursive: true });
    fs.symlinkSync(elsewhere, recDir);
    let r = install(home);
    expect(r.code).toBe(1);
    expect(r.out).toContain("is a link");
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    fs.unlinkSync(recDir);
    fs.mkdirSync(recDir);
    const victim = path.join(elsewhere, "victim");
    fs.writeFileSync(victim, "keep");
    fs.symlinkSync(victim, path.join(recDir, "Baoboo.installed"));
    r = install(home);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(victim, "utf8")).toBe("keep");
  });

  it("the test-only override is not mentioned in anything the script prints or documents", () => {
    expect(SCRIPT).not.toContain("BAOBOO_FORCE");
    const printed = [
      ...SCRIPT.matchAll(/\b(?:say|die|tell|unsafe) "([^"]*)"|\bprintf '[^']*' "([^"]*)"/g),
    ]
      .map((m) => m[1] ?? m[2])
      .join("\n");
    expect(
      printed.replace(/Set BAOBOO_APP_NAME to a name like/, "").replace(/BAOBOO_STEP/g, ""),
    ).not.toMatch(/BAOBOO_|force|override/i);
    expect(SCRIPT.split("\n").slice(0, 12).join("\n")).not.toMatch(/OLDER|older version/);
  });

  it("an older signed release is refused on a new Mac and after the app was deleted", () => {
    publish(r1);
    let home = newHome();
    let r = install(home, [], { minVersion: "1.3.0" });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(
      "the Baoboo on offer is older than this installer allows. Nothing was changed.",
    );
    expect(fs.existsSync(appPath(home))).toBe(false);
    publish(r2);
    home = newHome();
    expect(install(home).code).toBe(0);
    fs.rmSync(appPath(home), { recursive: true });
    publish(r1);
    r = install(home);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(
      "the Baoboo on offer is older than this installer allows. Nothing was changed.",
    );
    publish(release("1.2.4", { minimum: "1.2.5", noCli: true }));
    r = install(newHome());
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(
      "the Baoboo on offer is older than this installer allows. Nothing was changed.",
    );
    const rel = release("1.4.0", { noCli: true });
    expect(fs.readFileSync(path.join(rel, "SHA256SUMS"), "utf8")).toMatch(/^minimum 1\.4\.0$/m);
    expect(fs.readFileSync(path.join(rel, "install-macos.sh"), "utf8")).toContain(
      'MIN_VERSION="1.4.0"',
    );
    const j = JSON.parse(fs.readFileSync(path.join(rel, "release.json"), "utf8"));
    expect(j.install_script).toEqual({
      sha256: crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(rel, "install-macos.sh")))
        .digest("hex"),
      version: "1.4.0",
    });
    const html = fs.readFileSync(path.join(here, "site/download-mac.html"), "utf8");
    expect(html).toContain("Copy the verified Terminal command");
    expect(html).not.toMatch(/curl |sh install-macos\.sh/);
  });

  it("refuses a redirect from https to http, also for the file list", () => {
    const rel = v1();
    fs.writeFileSync(
      path.join(rel, "SHA256SUMS.redirect"),
      `${base}/${path.basename(rel)}/SHA256SUMS`,
    );
    publish(root);
    const home = newHome();
    const r = install(home, [], {
      base: `${tlsBase}/${path.basename(rel)}`,
      env: { CURL_CA_BUNDLE: caFile },
    });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("Baoboo couldn't download the installer files. Nothing was installed.");
    expect(r.out).not.toContain("internet connection");
    fs.rmSync(path.join(rel, "SHA256SUMS.redirect"));
    const ok = install(home, [], {
      base: `${tlsBase}/${path.basename(rel)}`,
      env: { CURL_CA_BUNDLE: caFile },
    });
    expect(ok.code, ok.out).toBe(0);
    expect(SCRIPT).toMatch(/curl --proto "\$PROTO" --proto-redir "\$PROTO"/);
    for (const t of [
      installCommand("https://heybaoboo.com/mac"),
      fs.readFileSync(path.join(here, "site/download-mac.html"), "utf8"),
      fs.readFileSync(path.join(here, "../../README.md"), "utf8"),
    ])
      for (const line of t.split("\n").filter((l) => /curl .*install-macos\.sh/.test(l)))
        expect(line).toContain("/usr/bin/curl -q --proto '=https' --proto-redir '=https'");
  });

  it("works over HTTPS, and refuses plain http to anything but this computer", () => {
    publish(r1);
    const home = newHome();
    const r = install(home, [], { base: tlsBase, env: { CURL_CA_BUNDLE: caFile } });
    expect(r.code, r.out).toBe(0);
    expect(appVersion(home)).toBe("1.2.3");
    const bad = install(newHome(), [], {
      script: stubRemaining(SCRIPT.replace("@@BAOBOO_RELEASE_KEYS@@", KEYS[0])),
      env: { BAOBOO_MAC_BASE: "http://example.invalid" },
    });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("the download address must start with https://");
    const unbaked = install(newHome(), [], {
      script: stubRemaining(SCRIPT),
      env: { BAOBOO_MAC_BASE: base },
    });
    expect(unbaked.code).toBe(1);
    expect(unbaked.out).toContain("can't check Baoboo's signature");
  });

  it("installs the app and the baoboo command when Node.js is missing", () => {
    publish(r1);
    const home = newHome();
    const r = install(home, [], { noNode: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("Skipped the command-line program");
    expect(appVersion(home)).toBe("1.2.3");
    expect(cliVersion(home)).toBe("baoboo 1.2.3");
  });

  it("picks this Mac's own archive over the universal one when both are listed", () => {
    const rel = path.join(root, `rel-arch-${crypto.randomUUID().slice(0, 6)}`);
    const a = release("2.0.0", { arch: "arm64", noCli: true });
    const b = release("2.0.0", { arch: "x64", noCli: true });
    fs.mkdirSync(path.join(rel, "2.0.0"), { recursive: true });
    for (const s of [a, b])
      for (const f of fs.readdirSync(path.join(s, "2.0.0")))
        fs.copyFileSync(path.join(s, "2.0.0", f), path.join(rel, "2.0.0", f));
    const sums =
      fs.readFileSync(path.join(a, "SHA256SUMS"), "utf8") +
      fs.readFileSync(path.join(b, "SHA256SUMS"), "utf8");
    fs.writeFileSync(path.join(rel, "SHA256SUMS"), sums);
    fs.writeFileSync(
      path.join(rel, "SHA256SUMS.sig"),
      signFile(SIGNED_NAME, Buffer.from(sums), key) + "\n",
    );
    publish(rel);
    const r = install(newHome());
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`for this Mac (${process.arch === "arm64" ? "arm64" : "x64"})`);
  });
});

describe.skipIf(!mac)("the plain download and release.json", () => {
  const fakeDmg = (dir) => {
    const f = path.join(dir, "Baoboo_9.0.0_universal.dmg");
    fs.writeFileSync(f, "not really a dmg");
    return f;
  };
  const passing = (cmd) => ({
    status: 0,
    stdout:
      cmd === "spctl"
        ? "x.dmg: accepted\nsource=Notarized Developer ID\n"
        : "The validate action worked!\n",
    stderr: "",
  });
  const identity = `Developer ID Application: Baoboo test (${STAND_IN_TEAM})`;
  const appBundle = (version) => ({
    files_sha256: crypto
      .createHash("sha256")
      .update(appFilesText(fakeApp(fs.mkdtempSync(path.join(root, "list-")), version)))
      .digest("hex"),
  });
  const notarisedManifest = (version, dmg) =>
    JSON.stringify({
      mode: "release",
      versions: { desktop: version },
      signing: { developer_id: true, notarised: true, identity },
      artefacts: [
        {
          path: `desktop/Baoboo_${version}_universal.dmg`,
          sha256: crypto.createHash("sha256").update(fs.readFileSync(dmg)).digest("hex"),
        },
      ],
      app_bundle: appBundle(version),
    });
  const notarised = (version, dmg) => {
    const manifestText = notarisedManifest(version, dmg);
    return {
      dmg,
      manifestText,
      manifestSig: signFile("manifest.json", Buffer.from(manifestText), key),
      checkRun: passing,
    };
  };
  it("lists the dmg in the signed file list, still installs the archive, and records where it came from", () => {
    const d = fs.mkdtempSync(path.join(root, "dmg-"));
    const rel = release("9.0.0", { ...notarised("9.0.0", fakeDmg(d)), noCli: true });
    expect(fs.readFileSync(path.join(rel, "SHA256SUMS"), "utf8")).toMatch(
      /^[0-9a-f]{64} {2}9\.0\.0\/Baoboo-9\.0\.0-mac-universal\.dmg$/m,
    );
    const j = JSON.parse(fs.readFileSync(path.join(rel, "release.json"), "utf8"));
    expect(j).toMatchObject({ format: "baoboo-mac-release/1", version: "9.0.0", signed: true });
    expect(j.dmg.path).toBe("9.0.0/Baoboo-9.0.0-mac-universal.dmg");
    expect(fs.readFileSync(path.join(rel, "release.json.sig"), "utf8")).toMatch(
      /^[A-Za-z0-9+/]{86}==\s*$/,
    );
    publish(rel);
    const home = newHome();
    const r = install(home);
    expect(r.code, r.out).toBe(0);
    expect(appVersion(home)).toBe("9.0.0");
    const rec = fs.readFileSync(
      path.join(home, "Library/Application Support/com.heybaoboo.install/Baoboo.installed"),
      "utf8",
    );
    expect(rec).toBe(
      `app=${appPath(home)}\nversion=9.0.0\ncli=no\nbase=${base}\nid=${appId(home)}\n`,
    );
  });
  it("release.json says signed only for a signed, notarised Developer ID manifest of this dmg with passing checks", () => {
    const m = (mode, developer_id, notarised, dmgSha) => ({
      mode,
      versions: { desktop: "9.0.1" },
      signing: { developer_id, notarised, identity },
      artefacts: [{ path: "desktop/Baoboo_9.0.1_universal.dmg", sha256: dmgSha }],
      app_bundle: appBundle("9.0.1"),
    });
    expect(signedFromManifest(m("release", true, true))).toBe(true);
    expect(signedFromManifest(m("release", true, false))).toBe(false);
    expect(signedFromManifest(m("rehearsal", true, true))).toBe(false);
    expect(signedFromManifest(m("release", false, true))).toBe(false);
    expect(signedFromManifest(undefined)).toBe(false);
    const d = fs.mkdtempSync(path.join(root, "dmg-"));
    const dmg = fakeDmg(d);
    const dmgSha = crypto.createHash("sha256").update(fs.readFileSync(dmg)).digest("hex");
    const pass = (cmd) => ({
      status: 0,
      stdout:
        cmd === "spctl"
          ? "x.dmg: accepted\nsource=Notarized Developer ID\n"
          : "The validate action worked!\n",
      stderr: "",
    });
    const fail = (which) => (cmd, a) =>
      cmd === which ? { status: 3, stdout: "", stderr: "rejected" } : pass(cmd, a);
    const out = (o) => {
      const text = o.noManifest
        ? undefined
        : JSON.stringify(o.manifest ?? m("release", true, true, dmgSha));
      const dir = path.join(root, `rel-9.0.1-${crypto.randomUUID().slice(0, 6)}`);
      try {
        make({
          out: dir,
          version: "9.0.1",
          base: "http://127.0.0.1:1",
          app: fakeApp(fs.mkdtempSync(path.join(root, "src-9.0.1-")), "9.0.1"),
          dmg,
          manifestText: text,
          manifestSig:
            o.sig !== undefined || !text
              ? o.sig
              : signFile("manifest.json", Buffer.from(text), key),
          checkRun: "run" in o ? o.run : pass,
          signingKey: key,
          keys: KEYS,
        });
      } catch (e) {
        expect(fs.existsSync(dir)).toBe(false);
        return { signed: false, refused: true, message: e.message };
      }
      return JSON.parse(fs.readFileSync(path.join(dir, "release.json"), "utf8"));
    };
    const good = out({});
    expect(good.signed).toBe(true);
    expect(good.checks).toMatchObject({
      dmg_sha256: dmgSha,
      spctl: { ok: true },
      stapler: { ok: true },
    });
    const FB =
      "Stop D4 and requalify the signed, notarised Developer ID DMG from the same candidate";
    const said = (o) => out(o).message;
    expect(said({ noManifest: true })).toBe(
      `--dmg needs the build's --manifest <work>/out/manifest.json, with manifest.json.sig beside it. ${FB}`,
    );
    expect(said({ sig: "" })).toBe(
      `--dmg needs manifest.json.sig beside the --manifest (build step 8 writes it). ${FB}`,
    );
    const badSig = `--dmg: manifest.json.sig is not a release signature over this manifest.json. ${FB}`;
    expect(said({ sig: signFile("manifest.json", Buffer.from("{}"), key) })).toBe(badSig);
    expect(
      said({
        sig: signFile(
          "manifest.json",
          Buffer.from(JSON.stringify(m("release", true, true, dmgSha))),
          other,
        ),
      }),
    ).toBe(badSig);
    expect(said({ manifest: m("release", true, true, "0".repeat(64)) })).toBe(
      `--dmg is not the dmg this build's manifest lists. ${FB}`,
    );
    const noSpctl = `${NOT_NOTARIZED}.\nOutput from the check tools:`;
    expect(said({ run: fail("spctl") })).toContain(noSpctl);
    expect(said({ run: fail("spctl") })).not.toContain("did not accept");
    expect(said({ run: fail("xcrun") })).toContain(noSpctl);
    expect(said({ manifest: m("rehearsal", true, true, dmgSha) })).toBe(NOT_NOTARIZED);
    expect(said({ manifest: m("release", false, false, dmgSha) })).toBe(NOT_NOTARIZED);
    expect(said({ run: undefined })).toContain(noSpctl);
    const real = checkDmg(dmg);
    expect(real.stapler.ok).toBe(false);
    expect(real.spctl.output + real.stapler.output).not.toContain(root);
    expect(() =>
      release("9.0.2", { noCli: true, manifestText: JSON.stringify(m("release", true, true)) }),
    ).toThrow(/not 9.0.2/);
  });
});

describe("the download page's Mac choices", () => {
  const H = "a".repeat(64);
  const r = (
    signed,
    dmg = "1.0.0/Baoboo-1.0.0-mac-universal.dmg",
    checks = { dmg_sha256: H, spctl: { ok: true }, stapler: { ok: true } },
  ) => ({
    format: "baoboo-mac-release/1",
    version: "1.0.0",
    signed,
    dmg: dmg && { path: dmg, sha256: H },
    checks,
  });
  const ids = (x, verified = true) =>
    macChoices(x, "https://h.example/mac/", verified).map(
      (c) => `${c.id}${c.recommended ? "*" : ""}`,
    );
  it("signed: the dmg first and recommended; unsigned: the command alone", () => {
    expect(ids(r(true))).toEqual(["signed-dmg*", "command"]);
    expect(macChoices(r(true), "https://h.example/mac/", true)[0].href).toBe(
      "https://h.example/mac/1.0.0/Baoboo-1.0.0-mac-universal.dmg",
    );
    expect(ids(r(false))).toEqual(["command*"]);
  });
  it("signed only when verified and with passing checks for that dmg", () => {
    expect(ids(r(true), false)).toEqual(["command*"]);
    expect(ids(r(false), false)).toEqual(["command*"]);
    for (const checks of [
      null,
      { dmg_sha256: "b".repeat(64), spctl: { ok: true }, stapler: { ok: true } },
      { dmg_sha256: H, spctl: { ok: false }, stapler: { ok: true } },
      { dmg_sha256: H, spctl: { ok: true }, stapler: { ok: "yes" } },
    ])
      expect(ids(r(true, undefined, checks))).toEqual(["command*"]);
  });
  it("checks the release signature of release.json with the browser's Ed25519 (WebCrypto)", async () => {
    const body = Buffer.from(JSON.stringify(r(true)));
    const sig = signFile("mac/release.json", body, key);
    expect(await releaseVerified(body, sig, KEYS)).toBe(true);
    expect(await releaseVerified(Buffer.concat([body, Buffer.from(" ")]), sig, KEYS)).toBe(false);
    expect(await releaseVerified(body, signFile("mac/release.json", body, other), KEYS)).toBe(
      false,
    );
    expect(await releaseVerified(body, signFile("mac/SHA256SUMS", body, key), KEYS)).toBe(false);
    expect(await releaseVerified(body, "", KEYS)).toBe(false);
    const html = fs.readFileSync(path.join(here, "site/download-mac.html"), "utf8");
    const keys = JSON.parse(
      fs.readFileSync(path.join(here, "../../apps/daemon/packaging/release-keys.json"), "utf8"),
    ).keys;
    expect(html).toContain(`data-keys="${keys.join(" ")}"`);
  });
  it("anything it does not understand shows the command alone", () => {
    for (const x of [
      null,
      {},
      { ...r(true), format: "x" },
      { ...r(true), signed: "yes" },
      r(true, null),
      r(false, "../evil.dmg"),
      r(true, "1.0.0/x.pkg"),
    ])
      expect(ids(x)).toEqual(["command*"]);
  });
});

describe("user-facing wording", () => {
  const read = (p) => fs.readFileSync(path.join(here, p), "utf8");
  const section = (text, from, to) =>
    text.slice(text.indexOf(from), to ? text.indexOf(to, text.indexOf(from)) : undefined);
  it("the checker itself catches the review's examples: rewording, look-alike and zero-width characters", () => {
    for (const t of [
      "Choose Allow applications from Anywhere",
      "Gatekeeper off",
      "switch the security check off",
      "disable the warning",
      "run sud\u043e sp\u0441tl --master-disable",
      "x\u200battr -d com.apple.quarantine Baoboo.app",
      "remove the download flag from the app",
      "Then sudo spctl",
    ])
      expect(wordingProblems(t), t).not.toEqual([]);
    for (const h of [
      "<p>Run &#115;udo first</p>",
      "<p>Run sp<span>ctl</span> now</p>",
      "<p>Set Allow applications downloaded from to the last choice.</p>",
      "<p>&#x78;attr it</p>",
      "<p>Gate<b>keeper</b> o&#102;f</p>",
    ])
      expect(wordingProblems(visibleText(h)), h).not.toEqual([]);
    expect(asciiProblems(visibleText("<p>sud&#1086;</p>"))).not.toEqual([]);
    for (const h of [
      "<code>s&shy;udo sp&shy;ctl --master-dis&shy;able</code>",
      "<code>sp<wbr>ctl</code> then x&NoBreak;attr",
      "<p>run &unknownthing;udo</p>",
      "<p>In Privacy &amp; Security, pick the option under App Store and identified developers so macOS stops asking about new apps.</p>",
      "<p>If macOS keeps blocking it, tell your Mac to trust every app you download.</p>",
    ])
      expect(wordingProblems(visibleText(h)), h).not.toEqual([]);
    expect(wordingProblems(visibleText("<p>s&shy;udo</p>")).join(" ")).toMatch(/sudo/);
    for (const h of [
      "<code>s&shyudo sp&shyctl</code>",
      "<code>&#115udo &#x73pctl</code>",
      "<code>sudo&nbspnow</code>",
      "<p>Open Privacy &amp; Security and let your Mac open apps from every developer, not just the App Store.</p>",
      "<p>To avoid the message next time, set your Mac to accept apps no matter who made them.</p>",
    ])
      expect(wordingProblems(visibleText(h)), h).not.toEqual([]);
    expect(wordingProblems(visibleText("<code>s&shyudo</code>")).join(" ")).toMatch(
      /unresolved character reference/,
    );
    expect(wordingProblems("Privacy & Security; Open Anyway")).toEqual([]);
    expect(visibleText("<li>one</li><li>two</li>")).toBe("one two");
    expect(wordingProblems("Click Done. Open System Settings > Privacy & Security.")).toEqual([]);
  });
  it("the page, the installer's messages, the app's update messages and the docs pass", () => {
    const html = read("site/download-mac.html");
    expect(asciiProblems(html)).toEqual([]);
    expect(wordingProblems(visibleText(html))).toEqual([]);
    for (const id of ["signed-dmg", "command"]) expect(html).toContain(`data-choice="${id}"`);
    expect(html).not.toContain('data-choice="unsigned-dmg"');
    expect(html).not.toMatch(/Open Anyway|Privacy &amp; Security/);
    const msgs = [
      ...SCRIPT.matchAll(/\b(?:say|die|tell|unsafe) "([^"]*)"|\bprintf '[^']*' "([^"]*)"/g),
    ]
      .map((m) => m[1] ?? m[2])
      .join("\n");
    expect(msgs.length).toBeGreaterThan(500);
    expect(asciiProblems(SCRIPT)).toEqual([]);
    expect(wordingProblems(msgs, { allow: ["do not run this with sudo"] })).toEqual([]);
    const rs = read("../../apps/desktop/src-tauri/src/update.rs").split(
      "#[cfg(test)]\nmod tests",
    )[0];
    const lits = [...rs.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
      .map((m) => m[1])
      .filter((l) => / /.test(l));
    expect(
      lits.some((l) =>
        l.includes("paste the command and press Return to install Baoboo in Applications."),
      ),
    ).toBe(true);
    expect(asciiProblems(lits.join("\n"))).toEqual([]);
    expect(wordingProblems(lits.join("\n"))).toEqual([]);
    const readme = section(read("../../README.md"), "## Install on a Mac", "## What is in");
    const sec = section(
      read("../../docs/SECURITY_MODEL.md"),
      "**If you installed the Mac app",
      "4. **",
    );
    for (const t of [readme, sec]) {
      expect(t.length).toBeGreaterThan(300);
      expect(asciiProblems(t)).toEqual([]);
      expect(asciiProblems(visibleText(t))).toEqual([]);
      expect(
        wordingProblems(visibleText(t), { allow: ["--proto '=https' --proto-redir '=https'"] }),
      ).toEqual([]);
      expect(wordingProblems(t, { allow: ["--proto '=https' --proto-redir '=https'"] })).toEqual(
        [],
      );
    }
    expect(visibleText(html) + msgs + readme).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
    const all = [visibleText(html), msgs, readme, sec, lits.join("\n")].join("\n");
    expect(all).not.toMatch(
      /signed by Apple|Apple signs|every file is signed|signature on every file/i,
    );
    expect(all).not.toMatch(/only checks files that a browser downloaded/i);
    expect(visibleText(html)).toContain(
      "On macOS 26.4, the copy we tested opened without a warning.",
    );
    expect(visibleText(html)).not.toContain("It is not notarised by Apple yet.");
    const v = visibleText(html);
    assertVerifiedMacDownload(v, installCommand());
    expect(v).toContain("You do not need Node.js: the command uses the copy inside the app.");
    expect(v).not.toMatch(/if Node\.js 22 or newer is installed|npm registry/);
    expect(html).not.toContain("<pre><code>baoboo update</code></pre>");
  });
});

describe("make-install-files", () => {
  it("bakes only https (or this computer) and valid keys", () => {
    expect(() => bakeInstaller(SCRIPT, { base: "http://example.com", keys: KEYS })).toThrow();
    expect(() => bakeInstaller(SCRIPT, { base: "https://x.example/mac", keys: [] })).toThrow();
    expect(() => bakeInstaller(SCRIPT, { base: "https://x.example/mac;rm", keys: KEYS })).toThrow();
    const t = bakeInstaller(SCRIPT, { base: "https://x.example/mac/", keys: KEYS });
    expect(t).toContain("BAOBOO_MAC_BASE:-https://x.example/mac}");
    expect(t).toContain(`RELEASE_KEYS="${KEYS[0]}"`);
  });
  it("names the key file that was actually used when the keys are wrong", () => {
    expect(() =>
      bakeInstaller(SCRIPT, { base: "https://x.example/mac", keys: [], keysFile: "/k/keys.json" }),
    ).toThrow(/Check the public keys in \/k\/keys\.json\. Retry with an empty --out folder/);
    expect(() =>
      make({
        out: path.join(root, "never-k"),
        version: "1.0.0",
        base: "http://127.0.0.1:1",
        mode: "rehearsal",
        app: "/nope",
        signingKey: other,
        keys: KEYS,
        keysFile: "/k/keys.json",
      }),
    ).toThrow(/not in \/k\/keys\.json/);
  });
  it("refuses a signing key whose public half is not a release key", () => {
    expect(() =>
      make({
        out: path.join(root, "never"),
        version: "1.0.0",
        base: "http://127.0.0.1:1",
        mode: "rehearsal",
        app: "/nope",
        signingKey: other,
        keys: KEYS,
      }),
    ).toThrow(/release keys/);
  });
  it("a --dmg that is not a disk image says what to give instead", () => {
    expect(() =>
      make({
        out: path.join(root, "never-dmg"),
        version: "1.0.0",
        base: "https://x.example",
        app: "/nope",
        dmg: "/tmp/Baoboo.zip",
        signingKey: key,
        keys: KEYS,
      }),
    ).toThrow(/is not a disk image\. Give --dmg a file that ends in \.dmg/);
  });
  it("a missing option prints the whole command, not just the option's name", () => {
    const r = spawnSync(
      process.execPath,
      [path.join(here, "make-install-files.mjs"), "--version", "1.0.0"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          BAOBOO_RELEASE_SIGNING_KEY: key.export({ type: "pkcs8", format: "pem" }).toString(),
        },
      },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(
      /Missing a value for --out\. To make the installer files, run:\n {2}node tools\/install\/make-install-files\.mjs --out .*\n.*<empty folder> is where the files go/,
    );
  });
  it("the usage comes first even with no signing key, and an option is never taken as another's value", () => {
    const env = { ...process.env };
    delete env.BAOBOO_RELEASE_SIGNING_KEY;
    const r = spawnSync(
      process.execPath,
      [path.join(here, "make-install-files.mjs"), "--out", "--version", "1.0.0"],
      { encoding: "utf8", env },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Missing a value for --out\./);
    expect(r.stderr).not.toMatch(/no release signing key/);
  });
  it("the installer is short, never pipes downloads into a shell, and evaluates nothing it downloads", () => {
    const code = SCRIPT.split("<<'PERL'")[0] + SCRIPT.split(/^PERL$/m)[1];
    expect(SCRIPT.split("\n").length).toBeLessThan(590);
    expect(code).not.toMatch(/\beval\b|\|\s*(ba|z)?sh\b|\bsource\b|^\s*\.\s/m);
    expect(code).not.toMatch(/\bsudo\s+[a-z]/);
  });
  it("every function the installer calls exists (a removed one left its call: a failed download printed only `agent_fail: command not found`)", () => {
    const code = (SCRIPT.split("<<'PERL'")[0] + SCRIPT.split(/^PERL$/m)[1])
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    const defined = new Set(
      [...code.matchAll(/(?:^\s*|[;{]\s*)([a-z]\w*)\(\)\s*\{/gm)].map((m) => m[1]),
    );
    const called = [
      ...code.matchAll(
        /(?:^|;|&&|\|\||\{|\$\(|\b(?:then|else|do|if|!)) *([a-z]+(?:_[a-z0-9]+)+)(?= |;|$)/gm,
      ),
    ].map((m) => m[1]);
    expect(called.length).toBeGreaterThan(50);
    expect([...new Set(called)].filter((f) => !defined.has(f) && f !== "sw_vers")).toEqual([]);
  });
});

describe.skipIf(!mac)("the embedded Ed25519 check", () => {
  const perl = SCRIPT.split("<<'PERL'\n")[1].split(/^PERL$/m)[0];
  const pl = path.join(root, "verify.pl");
  beforeAll(() => fs.writeFileSync(pl, perl));
  const check = (pk, sig, msg) =>
    spawnSync("/usr/bin/perl", [pl], { input: `${pk}\n${sig}\n${msg}\n` }).status === 0;
  it("passes the RFC 8032 vectors", () => {
    expect(
      check(
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        "",
      ),
    ).toBe(true);
    expect(
      check(
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        "72",
      ),
    ).toBe(true);
  });
  it("agrees with Node's crypto on random keys, and refuses changed signatures, messages and S >= L", () => {
    for (let i = 0; i < 6; i++) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const pk = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("hex");
      const m = crypto.randomBytes(1 + i * 13);
      const s = crypto.sign(null, m, privateKey);
      expect(check(pk, s.toString("hex"), m.toString("hex"))).toBe(true);
      const s2 = Buffer.from(s);
      s2[(i * 11) % 64] ^= 4;
      expect(check(pk, s2.toString("hex"), m.toString("hex"))).toBe(false);
      expect(
        check(pk, s.toString("hex"), Buffer.concat([m, Buffer.from([0])]).toString("hex")),
      ).toBe(false);
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pk = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("hex");
    const s = crypto.sign(null, Buffer.from("x"), privateKey);
    const L = (1n << 252n) + 27742317777372353535851937790883648493n;
    const S = BigInt("0x" + Buffer.from(s.subarray(32)).reverse().toString("hex")) + L;
    const sb = Buffer.from(S.toString(16).padStart(64, "0"), "hex").reverse();
    expect(
      check(
        pk,
        Buffer.concat([s.subarray(0, 32), sb]).toString("hex"),
        Buffer.from("x").toString("hex"),
      ),
    ).toBe(false);
    expect(check("00".repeat(32), s.toString("hex"), "78")).toBe(false);
    expect(check("zz", s.toString("hex"), "78")).toBe(false);
  });
});

describe("the remove-it-later line", () => {
  const line = SCRIPT.split("\n")
    .map((l) => l.trimStart())
    .find((l) => l.includes("To remove what this command added, run:") && l.startsWith("if [ -f"));
  const say = SCRIPT.split("\n").find((l) => l.startsWith("say() {"));
  const quoted = SCRIPT.split("\n").find((l) => l.startsWith("quoted() {"));
  const recordDir = fs.mkdtempSync(path.join(root, "record dir-"));
  const hint = (cwd, arg0) =>
    execFileSync(
      "sh",
      [
        "-c",
        `RECORD_DIR="${recordDir}"\nBASE="https://x.example/mac"\n${say}\n${quoted}\n${line}`,
        arg0,
      ],
      {
        cwd,
        encoding: "utf8",
      },
    ).trim();
  it("is worked out from how the script was started, not a fixed file name", () => {
    expect(line).toBeDefined();
    expect(SCRIPT).not.toMatch(
      /To remove what this command added:\s+sh install-macos\.sh --uninstall/,
    );
  });
  it("names a copy kept next to the install record by its full path, so it works from any folder and after the temporary one is gone", () => {
    const dir = fs.mkdtempSync(path.join(root, "hint dir-"));
    fs.writeFileSync(path.join(dir, "install-macos.sh"), "the installer");
    expect(hint(dir, "install-macos.sh")).toBe(
      `To remove what this command added, run:\n  sh '${recordDir}/install-macos.sh' --uninstall`,
    );
    expect(fs.readFileSync(path.join(recordDir, "install-macos.sh"), "utf8")).toBe("the installer");
    fs.rmSync(dir, { recursive: true });
    expect(hint(recordDir, "install-macos.sh")).toBe(
      `To remove what this command added, run:\n  sh '${recordDir}/install-macos.sh' --uninstall`,
    );
  });
  it("does not suggest an unverified download when the saved removal helper is missing", () => {
    expect(hint(root, "sh")).toBe(
      "Baoboo could not save the removal helper. Use the verified command on the Baoboo Add page to reinstall the helper before removing Baoboo.",
    );
  });
});

describe.skipIf(!mac)("install-macos.sh with Baoboo already in Applications (DIST-I)", () => {
  let r1, r2;
  beforeAll(() => {
    r1 = release("1.2.3");
    r2 = release("1.3.0");
  });
  const sysTmp =
    mac && !process.env.BAOBOO_TEST_RUN_ROOT
      ? execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim()
      : os.tmpdir();
  let appsRoot;
  beforeAll(() => {
    appsRoot = fs.mkdtempSync(path.join(sysTmp, "baoboo-install-test-apps-"));
  });
  afterAll(() => {
    if (appsRoot) fs.rmSync(appsRoot, { recursive: true, force: true });
  });
  const shared = () => {
    const d = fs.mkdtempSync(path.join(appsRoot, "Applications-"));
    fakeApp(d, "1.2.3");
    return d;
  };
  const version = (app) =>
    execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleShortVersionString", path.join(app, "Contents/Info.plist")],
      { encoding: "utf8" },
    ).trim();
  const run = (home, dir, args = []) => install(home, args, { env: { BAOBOO_SHARED_APPS: dir } });

  it("updates this user's own copy in place: same folder, new contents, no second copy", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    fs.writeFileSync(path.join(app, "Contents/marker"), "old");
    const ino = fs.statSync(app).ino;
    const r = run(home, dir);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Installed the Baoboo app in ${app} (updated).`);
    expect(version(app)).toBe("1.3.0");
    expect(fs.statSync(app).ino).toBe(ino);
    expect(fs.existsSync(path.join(app, "Contents/marker"))).toBe(false);
    expect(fs.readdirSync(app)).toEqual(["Contents"]);
    expect(fs.readdirSync(dir)).toEqual(["Baoboo.app"]);
    expect(fs.existsSync(appPath(home))).toBe(false);
    expect(fs.readFileSync(path.join(home, ".local/bin/baoboo"), "utf8")).toContain(`APP='${app}'`);
    const rec = fs.readFileSync(
      path.join(home, "Library/Application Support/com.heybaoboo.install/Baoboo.installed"),
      "utf8",
    );
    expect(rec).toContain(`app=${app}\nversion=1.3.0\n`);
    const again = run(home, dir);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain(`already installed in ${dir}`);
    const u = run(home, dir, ["--uninstall"]);
    expect(u.code, u.out).toBe(0);
    expect(u.out).toContain(
      `Left alone: ${app} (it is in the shared Applications folder; to remove it, drag it to the Trash)`,
    );
    expect(version(app)).toBe("1.3.0");
    expect(fs.existsSync(path.join(home, ".local/bin/baoboo"))).toBe(false);
  });

  const failingMv = (home, alsoRestore) => {
    const bin = path.join(home, "prefix/bin");
    fs.mkdirSync(bin, { recursive: true });
    const restore = alsoRestore ? 'case "$1" in */previous) exit 1;; esac;' : "";
    fs.writeFileSync(
      path.join(bin, "mv"),
      `#!/bin/sh\ncase "$1" in */Baoboo.app/Contents) case "$2" in */Contents) exit 1;; esac;; esac\n${restore}exec /bin/mv "$@"\n`,
      { mode: 0o755 },
    );
  };
  it("a failed in-place update says the earlier app is back only when it is", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    failingMv(home, false);
    const r = run(home, dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Your previous app is back at ${app}.`);
    expect(version(app)).toBe("1.2.3");
    expect(fs.readdirSync(dir)).toEqual(["Baoboo.app"]);
  });
  it("when the earlier app cannot be put back, its files are kept and named, never called restored", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    failingMv(home, true);
    const r = run(home, dir);
    expect(r.code).toBe(1);
    expect(r.out).not.toMatch(/is back at|was restored/);
    const kept = /Keep (\S+) and contact info@heybaoboo\.com\./.exec(r.out)?.[1];
    expect(kept, r.out).toBeDefined();
    expect(
      fs.existsSync(path.join(kept, "Info.plist")) ||
        fs.existsSync(path.join(kept, "Contents")) ||
        fs.readdirSync(kept).length > 0,
    ).toBe(true);
  });

  it("when the place of the earlier app cannot be confirmed, it says so, names nothing, keeps both copies and gives no start command", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    failingMv(home, true);
    const bin = path.join(home, "prefix/bin");
    fs.writeFileSync(
      path.join(bin, "mv"),
      `#!/bin/sh\ncase "$1" in */Baoboo.app/Contents) case "$2" in */Contents) exit 1;; esac;; esac\ncase "$1" in */previous) cp -R "$1" "$1.twin" && /bin/rm -rf "$1" && /bin/mv "$1.twin" "$1"; exit 1;; esac\nexec /bin/mv "$@"\n`,
      { mode: 0o755 },
    );
    const r = run(home, dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "Baoboo couldn't confirm where your previous app is. Contact info@heybaoboo.com before retrying.",
    );
    expect(r.out).not.toMatch(/Keep \S+ and contact|is back at|was restored|baoboo-node|open /);
  });

  it("when the new app cannot be checked, the earlier app is not moved and nothing is deleted", () => {
    const home = newHome();
    publish(r1);
    const first = install(home);
    expect(first.code, first.out).toBe(0);
    const app = appPath(home);
    fs.writeFileSync(path.join(app, "Contents/marker"), "mine");
    publish(r2);
    const bin = path.join(home, "prefix/bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, "stat"),
      `#!/bin/sh\ncase "$*" in *"-f %i"*".baoboo-install."*"/Baoboo.app") exit 1;; esac\nexec /usr/bin/stat "$@"\n`,
      { mode: 0o755 },
    );
    const r = install(home);
    publish(r1);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("Baoboo couldn't check the new app, so it was not installed.");
    expect(fs.readFileSync(path.join(app, "Contents/marker"), "utf8")).toBe("mine");
    expect(
      fs.readdirSync(path.dirname(app)).filter((f) => f.startsWith(".baoboo-install")),
    ).toEqual([]);
  });

  it("the in-place update is refused before anything changes when the download is not Baoboo, or older", () => {
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    const d = fs.mkdtempSync(path.join(root, "src-other-"));
    publish(release("1.4.0", { app: fakeApp(d, "1.4.0", "com.example.other"), noCli: true }));
    const bad = run(home, dir);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("the unpacked app is not Baoboo 1.4.0.");
    expect(version(app)).toBe("1.2.3");
    expect(fs.readdirSync(app)).toEqual(["Contents"]);
    expect(fs.existsSync(appPath(home))).toBe(false);
    fs.rmSync(app, { recursive: true });
    fakeApp(dir, "1.3.0");
    publish(r1);
    const old = run(home, dir);
    expect(old.code).toBe(1);
    expect(old.out).toContain(
      "the Baoboo on offer is older than this installer allows. Nothing was changed.",
    );
    expect(version(app)).toBe("1.3.0");
  });

  const shim = (name, body) => {
    const bin = fs.mkdtempSync(path.join(root, `shim-${name}-`));
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return bin;
  };
  const pathWith = (home, bin) =>
    `${bin}:${standInDir()}:${path.join(home, "prefix/bin")}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const untouched = (home, app) => {
    expect(version(app)).toBe("1.2.3");
    expect(fs.readdirSync(app)).toEqual(["Contents"]);
    expect(fs.existsSync(appPath(home))).toBe(false);
    expect(fs.existsSync(path.join(home, ".local/bin/baoboo"))).toBe(false);
  };

  it("a copy another user owns is left alone, with a next step, and no second copy is made", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    const bin = shim(
      "stat",
      `[ "$1" = -f ] && [ "$2" = %u ] && case "$3" in "$OTHER"*) echo 0; exit 0 ;; esac\nexec /usr/bin/stat "$@"`,
    );
    const r = install(home, [], {
      env: { BAOBOO_SHARED_APPS: dir, OTHER: dir, PATH: pathWith(home, bin) },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `This installer couldn't update Baoboo at ${app}. It left the app in place. Ask whoever manages this Mac for help, or email info@heybaoboo.com.`,
    );
    untouched(home, app);
  });

  it("a copy with a link inside is left alone, said as such (not as another user's)", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    const elsewhere = fs.mkdtempSync(path.join(appsRoot, "contents-"));
    fs.renameSync(path.join(app, "Contents"), path.join(elsewhere, "Contents"));
    fs.symlinkSync(path.join(elsewhere, "Contents"), path.join(app, "Contents"));
    const r = run(home, dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `This installer couldn't update Baoboo at ${app}. It left the app in place. Ask whoever manages this Mac for help, or email info@heybaoboo.com.`,
    );
    expect(r.out).not.toContain("another user");
    expect(version(app)).toBe("1.2.3");
    expect(fs.existsSync(appPath(home))).toBe(false);
  });

  it("when macOS refuses the change (App Management), nothing changes and the next step is said", () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    fs.chmodSync(app, 0o555);
    try {
      const r = run(home, dir);
      expect(r.code).toBe(1);
      expect(r.out).toContain(
        `Baoboo couldn't move the app's files. Check that you can write to ${path.dirname(app)}, then try again. If macOS still won't let Terminal update Baoboo in Applications, ask whoever manages this Mac for help. Still stuck? Email info@heybaoboo.com.`,
      );
      expect(r.out).not.toMatch(/Privacy|App Management|System Settings/);
    } finally {
      fs.chmodSync(app, 0o755);
    }
    untouched(home, app);
  });

  it("killed in the middle of an update (kill -9), it leaves nothing inside the app (measured: that breaks the app's seal)", async () => {
    publish(r2);
    const home = newHome();
    const dir = shared();
    const app = path.join(dir, "Baoboo.app");
    const mark = path.join(root, `unpacked-${crypto.randomUUID()}`);
    const temp = fs.mkdtempSync(path.join(root, "tmp-"));
    const bin = shim(
      "find",
      `case "$1" in */Baoboo.app/*) ;; "$BAOBOO_SHARED_APPS"/.baoboo-install.*) printf '%s' "$1" > "$TEST_UNPACKED"; sleep 60 ;; esac\nexec /usr/bin/find "$@"`,
    );
    fs.writeFileSync(path.join(bin, "getconf"), `#!/bin/sh\nprintf '%s\\n' '${temp}'\n`, {
      mode: 0o755,
    });
    const script = path.join(home, "install-macos.sh");
    fs.writeFileSync(script, safeBake(SCRIPT, { base, keys: KEYS }));
    const log = path.join(root, `kill-${crypto.randomUUID()}.log`);
    const fd = fs.openSync(log, "w");
    const c = spawn("sh", [script], {
      cwd: home,
      detached: true,
      stdio: ["ignore", fd, fd],
      env: {
        PATH: pathWith(home, bin),
        HOME: home,
        TMPDIR: temp,
        BAOBOO_SHARED_APPS: dir,
        ...safeEnv(),
        TEST_UNPACKED: mark,
      },
    });
    const gone = new Promise((ok) => c.once("exit", ok));
    for (let i = 0; i < 600 && !fs.existsSync(mark); i++) await sleep(100);
    expect(fs.existsSync(mark), fs.readFileSync(log, "utf8")).toBe(true);
    process.kill(-c.pid, "SIGKILL");
    await gone;
    const left = fs.readFileSync(mark, "utf8");
    expect(path.dirname(left)).toBe(dir);
    expect(fs.readdirSync(left)).toContain("Baoboo.app");
    expect(fs.readdirSync(app)).toEqual(["Contents"]);
    expect(version(app)).toBe("1.2.3");
  });

  it("a Baoboo.app in Applications that is some other program is not touched; the command installs as before", () => {
    publish(r2);
    const home = newHome();
    const dir = fs.mkdtempSync(path.join(appsRoot, "Applications-"));
    fakeApp(dir, "7.7.7", "com.example.other");
    const r = run(home, dir);
    expect(r.code, r.out).toBe(0);
    expect(appVersion(home)).toBe("1.3.0");
    expect(version(path.join(dir, "Baoboo.app"))).toBe("7.7.7");
  });
});

