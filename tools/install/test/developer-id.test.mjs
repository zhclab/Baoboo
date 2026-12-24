// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { rawPublicKey } from "../../../apps/daemon/scripts/lib/release-sign.mjs";
import { bakeInstaller, make } from "../make-install-files.mjs";
import { safeBake, safeEnv, safePath, signStandIn, STAND_IN_TEAM } from "./host-safe.mjs";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(here, "../install-macos.sh"), "utf8");
const key = generateKeyPairSync("ed25519").privateKey;
const KEYS = [rawPublicKey(key)];
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cs032-")));
const docroot = path.join(root, "docroot.txt");
let base;

const SIGNERS = {
  "this release's team": {},
  "another team": { team: "OTHERTEAMX" },
  "this team, another app's identifier": { identifier: "com.example.other" },
  unsigned: null,
};
const trusted = (name) => name === "this release's team";

function app(dir, signer) {
  const a = path.join(dir, "Baoboo.app");
  fs.mkdirSync(path.join(a, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(a, "Contents/Resources/sidecar"), { recursive: true });
  fs.writeFileSync(
    path.join(a, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.heybaoboo.desktop</string><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>\n`,
  );
  fs.writeFileSync(path.join(a, "Contents/MacOS/baoboo-node"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(a, "Contents/Resources/sidecar/main.mjs"), "// stand-in\n");
  return signer ? signStandIn(a, signer) : a;
}

function install(home) {
  const script = path.join(home, "install-macos.sh");
  fs.writeFileSync(script, safeBake(SCRIPT, { base, keys: KEYS }));
  const r = spawnSync("/bin/sh", [script], {
    encoding: "utf8",
    cwd: home,
    input: "",
    timeout: 90_000,
    env: {
      PATH: safePath("/usr/bin:/bin:/usr/sbin:/sbin"),
      HOME: home,
      SHELL: "/bin/zsh",
      TMPDIR: fs.mkdtempSync(path.join(root, "tmp-")),
      BAOBOO_SHARED_APPS: path.join(home, "shared-apps"),
      ...safeEnv(),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.skipIf(process.platform !== "darwin")(
  "only this release's Developer ID is installed",
  () => {
    let server;
    const releases = {};
    beforeAll(async () => {
      for (const [name, signer] of Object.entries(SIGNERS)) {
        const out = path.join(root, `rel-${Object.keys(releases).length}`);
        make({
          out,
          version: "1.2.3",
          base: "http://127.0.0.1:1",
          mode: "rehearsal",
          app: app(fs.mkdtempSync(path.join(root, "src-")), signer),
          arch: "universal",
          signingKey: key,
          keys: KEYS,
        });
        releases[name] = out;
      }
      fs.writeFileSync(docroot, root);
      server = spawn(process.execPath, [path.join(here, "../static-server.mjs"), docroot], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      base = await new Promise((ok) =>
        server.stdout.once("data", (b) =>
          ok(`http://127.0.0.1:${/port (\d+)/.exec(String(b))[1]}`),
        ),
      );
    });
    afterAll(() => {
      server?.kill();
      fs.rmSync(root, { recursive: true, force: true });
    });

    for (const name of Object.keys(SIGNERS))
      it(`a downloaded app signed by ${name}`, () => {
        fs.writeFileSync(docroot, releases[name]);
        const home = fs.mkdtempSync(path.join(root, "home-"));
        const r = install(home);
        const installed = fs.existsSync(path.join(home, "Applications/Baoboo.app"));
        if (trusted(name)) {
          expect(r.code, r.out).toBe(0);
          expect(installed).toBe(true);
        } else {
          expect(r.code, r.out).toBe(1);
          expect(r.out).toContain("the app does not match this release's Developer ID");
          expect(installed).toBe(false);
        }
      });

    for (const [name, signer] of Object.entries(SIGNERS).filter(([n]) => !trusted(n)))
      it(`an installed app signed by ${name} is left in place`, () => {
        fs.writeFileSync(docroot, releases["this release's team"]);
        const home = fs.mkdtempSync(path.join(root, "home-"));
        const shared = path.join(home, "shared-apps");
        const old = app(shared, signer);
        const before = fs.statSync(path.join(old, "Contents")).ino;
        const r = install(home);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain("couldn't confirm the Developer ID signature of the existing app");
        expect(fs.statSync(path.join(old, "Contents")).ino).toBe(before);
      });
  },
);

describe("the shipped installer", () => {
  it("asks the fixed /usr/bin/codesign, with no setting that names another checker or team", () => {
    const shipped = bakeInstaller(SCRIPT, { base: "https://x.example/mac", keys: KEYS });
    expect(shipped).toContain('DEVELOPER_TEAM=""');
    expect(shipped).not.toContain(STAND_IN_TEAM);
    expect(shipped.match(/\/usr\/bin\/codesign --verify --deep --strict -R/g)).toHaveLength(2);
    expect(shipped.match(/\bcodesign\b/g)).toHaveLength(2);
    expect(shipped).not.toMatch(/\$\{?BAOBOO_(CODESIGN|DEVELOPER|TEAM)/);
  });

  const calls = (text) =>
    [
      ...text.matchAll(
        /(?:^|[;{(|&]|\b(?:then|do|else|if)|!)[ \t]*([a-z]+(?:_[a-z]+)+)(?=[ \t;]|$)/gm,
      ),
      ...text.matchAll(/\$\([ \t]*([a-z]+(?:_[a-z]+)+)\)/g),
    ].map((m) => m[1]);
  const SYSTEM = new Set(["sw_vers"]);
  const defined = (text) => new Set([...text.matchAll(/\b([a-z_]+)\(\) *\{/g)].map((m) => m[1]));
  const shell = SCRIPT.replace(/<<'PERL'\n[\s\S]*?\nPERL\n/, "\n")
    .replace(/^\s*#.*$/gm, "")
    .replace(/\$\(\([^()]*\)\)/g, "0");

  it("calls no function it does not define", () => {
    expect(calls(shell).length).toBeGreaterThan(50);
    expect([
      ...new Set(calls(shell).filter((n) => !defined(shell).has(n) && !SYSTEM.has(n))),
    ]).toEqual([]);
  });
  it("that check sees a call to a removed function in every command position", () => {
    for (const before of [
      "",
      "x; ",
      "{ ",
      "[ 1 ] || ",
      "true && ",
      "if ",
      "then ",
      "! ",
      "a | ",
      "x=$(",
    ])
      expect(calls(`${before}gone_fn${before.endsWith("$(") ? ")" : ' "x"'}`), before).toContain(
        "gone_fn",
      );
  });
});
