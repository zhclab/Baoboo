// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appFilesText } from "../app-files.mjs";
import { bakeInstaller, make, releaseSignatureOk } from "../make-install-files.mjs";
import { safeEnv, stubRemaining } from "./host-safe.mjs";
import { rawPublicKey, signFile } from "../../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAKER = path.resolve(here, "../make-install-files.mjs");
const VERIFIER = path.resolve(here, "../verify-bootstrap.pl");
const TEMPLATE = fs.readFileSync(path.resolve(here, "../install-macos.sh"), "utf8");
const PUBLIC = JSON.parse(
  fs.readFileSync(path.resolve(here, "../../../apps/daemon/packaging/release-keys.json"), "utf8"),
).keys;
const own = generateKeyPairSync("ed25519").privateKey;
const OWN = rawPublicKey(own);
const MARKER = "\n# baoboo-bootstrap-policy: developer-id-v1\n";
const LOOPBACK = "http://127.0.0.1:8123/mac";
const VERSION = "0.3.2";
const GOOD = "Developer ID Application: Synthetic (TESTTEAM01)";

let tmp;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op032-admission-"))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function appFolder() {
  const app = path.join(tmp, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/Info.plist"), "stand-in");
  return app;
}
function build({ mode, keys, identity }) {
  const out = path.join(tmp, "out");
  const opts = { out, version: VERSION, app: appFolder(), mode, signingKey: own, keys };
  if (mode === "rehearsal") return { out, run: () => make({ ...opts, base: LOOPBACK }) };
  const dmg = path.join(tmp, "Baoboo.dmg");
  fs.writeFileSync(dmg, "not a real disk image");
  const manifestText = JSON.stringify({
    mode: "release",
    versions: { desktop: VERSION },
    signing: { developer_id: true, notarised: true, identity },
    artefacts: [
      {
        path: "desktop/Baoboo.dmg",
        sha256: createHash("sha256").update(fs.readFileSync(dmg)).digest("hex"),
      },
    ],
    app_bundle: {
      files_sha256: createHash("sha256").update(appFilesText(opts.app)).digest("hex"),
    },
  });
  return {
    out,
    run: () =>
      make({
        ...opts,
        base: "https://release.example/mac",
        dmg,
        manifestText,
        manifestSig: signFile("manifest.json", Buffer.from(manifestText), own),
        checkRun: (name) => ({
          status: 0,
          stdout:
            name === "spctl" ? "source=Notarized Developer ID" : "The validate action worked!",
        }),
      }),
  };
}
function accepted(out, keys) {
  const made = fs.readFileSync(path.join(out, "install-macos.sh"));
  const sig = fs.readFileSync(path.join(out, "install-macos.sh.sig"), "utf8");
  expect(releaseSignatureOk("install-macos.sh", made, sig, [OWN])).toBe(true);
  const dir = path.join(tmp, "download");
  fs.mkdirSync(dir);
  const copy = Buffer.from(stubRemaining(made.toString()));
  fs.writeFileSync(path.join(dir, "bootstrap"), copy);
  fs.writeFileSync(path.join(dir, "bootstrap.sig"), signFile("install-macos.sh", copy, own) + "\n");
  const env = { ...process.env, ...safeEnv() };
  const run = (args) => spawnSync(args[0], args.slice(1), { cwd: dir, encoding: "utf8", env });
  expect(run(["/bin/sh", "-n", "bootstrap"]).status).toBe(0);
  const r = run(["/usr/bin/perl", VERIFIER, "bootstrap", "bootstrap.sig", ...keys]);
  if (r.status !== 0) expect(r.stderr).toContain("safety policy");
  return r.status === 0;
}

describe("which installer the public command may run", () => {
  const cases = ["release", "rehearsal"].flatMap((mode) =>
    ["own key", "published key"].flatMap((key) =>
      ["team", "no team"].map((team) => ({ mode, key, team })),
    ),
  );
  it.each(cases)("$mode, $key, $team", ({ mode, key, team }) => {
    const keys = key === "own key" ? [OWN] : [OWN, ...PUBLIC];
    const { out, run } = build({
      mode,
      keys,
      identity: team === "team" ? GOOD : "Developer ID Application: Synthetic",
    });
    if (mode === "rehearsal" && key === "published key") {
      expect(run).toThrow(/rehearsal needs its own key/i);
      expect(fs.existsSync(out)).toBe(false);
    } else if (mode === "release" && team === "no team") {
      expect(run).toThrow(/Developer ID team/);
      expect(fs.existsSync(out)).toBe(false);
    } else {
      run();
      const made = fs.readFileSync(path.join(out, "install-macos.sh"), "utf8");
      const named = /DEVELOPER_TEAM="([^"]*)"/.exec(made)[1];
      expect(named).toBe(mode === "release" ? "TESTTEAM01" : "");
      expect(accepted(out, keys)).toBe(mode === "release");
      expect(made.includes(MARKER)).toBe(mode === "release");
    }
  });

  it("a baked installer without a team has no marker, one with a team has it once", () => {
    const opts = { base: "https://release.example/mac", keys: [OWN], minVersion: VERSION };
    expect(bakeInstaller(TEMPLATE, opts)).not.toContain("baoboo-bootstrap-policy");
    const real = bakeInstaller(TEMPLATE, { ...opts, developerTeam: "TESTTEAM01" });
    expect(real.split(MARKER)).toHaveLength(2);
    expect(() =>
      bakeInstaller(TEMPLATE.replace(MARKER, "\n"), { ...opts, developerTeam: "TESTTEAM01" }),
    ).toThrow(/policy/);
  });

  it("the command line refuses a rehearsal with the published keys before it looks for any signing key", () => {
    const out = path.join(tmp, "never");
    const args = ["--out", out, "--version", VERSION, "--base", LOOPBACK, "--app", "x.app"];
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "security"), `#!/bin/sh\ntouch '${tmp}/asked'\nexit 44\n`, {
      mode: 0o755,
    });
    const r = spawnSync(process.execPath, [MAKER, ...args, "--mode", "rehearsal"], {
      encoding: "utf8",
      env: { HOME: tmp, TMPDIR: tmp, PATH: bin },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/rehearsal needs its own key/i);
    expect(r.stderr).toContain("--keys");
    expect(r.stderr).not.toMatch(/no release signing key/);
    expect(fs.existsSync(path.join(tmp, "asked"))).toBe(false);
    expect(fs.existsSync(out)).toBe(false);
  });
});
