#!/usr/bin/env node
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, Buffer, console */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isEntry } from "../release/entry.mjs";
import { appArchiveProblem } from "./app-files.mjs";
import {
  BOOTSTRAP_VERIFIER,
  BOOTSTRAP_VERIFIER_SHA256,
  installCommand,
} from "./installer-command.mjs";
import {
  loadSigningKey,
  rawPublicKey,
  signFile,
  signingInput,
} from "../../apps/daemon/scripts/lib/release-sign.mjs";

export {
  BOOTSTRAP_VERIFIER,
  BOOTSTRAP_VERIFIER_SHA256,
  OFFICIAL_BASE,
  configuredInstallCommand,
  installCommand,
} from "./installer-command.mjs";

export const SIGNED_NAME = "mac/SHA256SUMS";
export const RELEASE_FORMAT = "baoboo-mac-release/1";
export const NOT_NOTARIZED =
  "Baoboo couldn't verify this disk image's notarization. Stop D4 and requalify the signed, notarised Developer ID DMG from the same candidate";
const REQUALIFY =
  "Stop D4 and requalify the signed, notarised Developer ID DMG from the same candidate";

export function dmgModeRefusal({ mode = "release", base, dmg, manifest }) {
  if (mode !== "release" && mode !== "rehearsal")
    return "Choose --mode release or --mode rehearsal";
  if (mode === "rehearsal") {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+(?:\/[A-Za-z0-9._~/-]*)?$/.test(base))
      return "Installer rehearsal requires an HTTP loopback base";
    if (manifest !== undefined && manifest?.mode !== "rehearsal")
      return "Installer rehearsal cannot use a release or unclassified build manifest";
  } else if (!dmg) {
    return `Release mode requires --dmg. ${REQUALIFY}`;
  }
  return null;
}

export function dmgRefusal({ manifest, manifestText, manifestSig, keys, checks }) {
  if (!manifest)
    return `--dmg needs the build's --manifest <work>/out/manifest.json, with manifest.json.sig beside it. ${REQUALIFY}`;
  if (!String(manifestSig ?? "").trim())
    return `--dmg needs manifest.json.sig beside the --manifest (build step 8 writes it). ${REQUALIFY}`;
  if (!releaseSignatureOk("manifest.json", Buffer.from(manifestText), manifestSig, keys))
    return `--dmg: manifest.json.sig is not a release signature over this manifest.json. ${REQUALIFY}`;
  if (!signedFromManifest(manifest)) return NOT_NOTARIZED;
  if (!manifest.artefacts?.some((a) => /\.dmg$/.test(a.path) && a.sha256 === checks.dmg_sha256))
    return `--dmg is not the dmg this build's manifest lists. ${REQUALIFY}`;
  if (!checks.spctl.ok || !checks.stapler.ok)
    return `${NOT_NOTARIZED}.\nOutput from the check tools:\nspctl: ${checks.spctl.output || "(no output)"}\nstapler: ${checks.stapler.output || "(no output)"}`;
  return null;
}

export function signedFromManifest(manifest) {
  const s = manifest?.signing;
  return Boolean(manifest?.mode === "release" && s?.developer_id === true && s?.notarised === true);
}

export function developerTeamFromManifest(manifestText, manifestSig, keys) {
  if (!manifestText || !manifestSig) return "";
  try {
    if (!releaseSignatureOk("manifest.json", Buffer.from(manifestText), manifestSig, keys))
      return "";
    const m = JSON.parse(manifestText);
    if (m.mode !== "release" || m.signing?.developer_id !== true) return "";
    return (
      /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(m.signing.identity ?? "")?.[1] ?? ""
    );
  } catch {
    return "";
  }
}

export function releaseSignatureOk(name, bytes, sig, keys) {
  const msg = signingInput(name, bytes);
  return keys.some((k) => {
    const pub = crypto.createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(k, "base64"),
      ]),
      format: "der",
      type: "spki",
    });
    return String(sig ?? "")
      .split("\n")
      .filter(Boolean)
      .some((l) => crypto.verify(null, msg, pub, Buffer.from(l.trim(), "base64")));
  });
}

export function checkDmg(dmgPath, run = spawnSync) {
  const dmgSha = sha256(fs.readFileSync(dmgPath));
  const r = (cmd, args) => {
    const x = run(cmd, args, { encoding: "utf8" });
    const output = `${x.stdout ?? ""}${x.stderr ?? ""}`.split(dmgPath).join(path.basename(dmgPath));
    return { code: x.status, output: output.trim() };
  };
  const sp = r("spctl", [
    "-a",
    "-vv",
    "-t",
    "open",
    "--context",
    "context:primary-signature",
    dmgPath,
  ]);
  const st = r("xcrun", ["stapler", "validate", dmgPath]);
  return {
    dmg_sha256: dmgSha,
    spctl: {
      ok: sp.code === 0 && /source=Notarized Developer ID/.test(sp.output),
      output: sp.output,
    },
    stapler: { ok: st.code === 0 && /worked/.test(st.output), output: st.output },
  };
}
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

const BOOTSTRAP_POLICY = "\n# baoboo-bootstrap-policy: developer-id-v1\n";

export function admissionRefusal({ mode = "release", keys, developerTeam = "" }) {
  if (mode === "rehearsal")
    return keys.some((k) => publishedKeys().includes(k))
      ? "A rehearsal needs its own key, never a published release key. Make a test key pair, set BAOBOO_RELEASE_SIGNING_KEY to it and name its public half with --keys <your-test-keys.json>"
      : null;
  return developerTeam
    ? null
    : `The signed manifest doesn't name a Developer ID team. ${REQUALIFY}`;
}
const RELEASE_KEYS_FILE = path.join(repo, "apps/daemon/packaging/release-keys.json");
const publishedKeys = () => JSON.parse(fs.readFileSync(RELEASE_KEYS_FILE, "utf8")).keys;

export function bakeInstaller(
  text,
  { base, keys, minVersion = "0.0.0", keysFile = "the release keys", developerTeam = "" },
) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(minVersion))
    throw new Error(
      `not a version: ${minVersion}. Use three numbers, like 0.3.1, for the minimum version`,
    );
  if (
    !/^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/[A-Za-z0-9._~/-]*)?$/.test(base) &&
    !/^http:\/\/127\.0\.0\.1:[0-9]+(\/[A-Za-z0-9._~/-]*)?$/.test(base)
  )
    throw new Error(
      `not an https address the installer accepts: ${base}. Give --base the HTTPS address where the installer files will live`,
    );
  if (!keys.length || !keys.every((k) => /^[A-Za-z0-9+/]{43}=$/.test(k)))
    throw new Error(
      `no valid release public key. Check the public keys in ${keysFile}. Retry with an empty --out folder`,
    );
  if (developerTeam && !/^[A-Z0-9]{10}$/.test(developerTeam))
    throw new Error("Not a valid signed Developer ID team.");
  if (developerTeam && text.split(BOOTSTRAP_POLICY).length !== 2)
    throw new Error("The installer template must carry the bootstrap policy line exactly once");
  const NO_POLICY = "\n# Rehearsal copy: no Developer ID team.\n";
  const out = (developerTeam ? text : text.replace(BOOTSTRAP_POLICY, NO_POLICY))
    .replace("@@BAOBOO_DEVELOPER_TEAM@@", developerTeam)
    .replace("@@BAOBOO_MAC_BASE@@", base.replace(/\/$/, ""))
    .replace("@@BAOBOO_RELEASE_KEYS@@", keys.join(" "))
    .replace("@@BAOBOO_MIN_VERSION@@", minVersion);
  if (out.includes("@@BAOBOO_"))
    throw new Error(
      "the installer template still has a placeholder. Check tools/install/install-macos.sh, and use a fresh --out when you retry",
    );
  return out;
}

export function sumsText(out, rels) {
  return rels.map((r) => `${sha256(fs.readFileSync(path.join(out, r)))}  ${r}\n`).join("");
}

export function tarNoMetadata(run = spawnSync) {
  const v = run("tar", ["--version"], { encoding: "utf8" });
  return /bsdtar/.test(`${v.stdout ?? ""}`)
    ? ["--no-mac-metadata", "--no-xattrs"]
    : ["--no-xattrs"];
}

function appArchive(app, dest) {
  if (app.endsWith(".tar.gz")) {
    const top = new Set(
      execFileSync("tar", ["-tzf", app], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("/")[0]),
    );
    if (top.size !== 1 || !top.has("Baoboo.app"))
      throw new Error(`${app}: must hold exactly Baoboo.app at the top`);
    fs.copyFileSync(app, dest);
    return;
  }
  if (path.basename(app) !== "Baoboo.app")
    throw new Error("--app must be a Baoboo.app folder or an .app.tar.gz");
  execFileSync("tar", [...tarNoMetadata(), "-czf", dest, "-C", path.dirname(app), "Baoboo.app"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}

export function cleanNotes(v) {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > 120 ? t.slice(0, 119).trimEnd() + "…" : t;
}

export function make({
  out,
  version,
  base,
  mode = "release",
  app,
  arch = "universal",
  cli,
  dmg,
  manifestText,
  manifestSig,
  minimum,
  checkRun,
  signingKey,
  keys,
  keysFile = "the release keys",
  notes,
}) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version))
    throw new Error(`not a version: ${version}. Use three numbers, like 0.3.1, for --version`);
  if (!["universal", "arm64", "x64"].includes(arch))
    throw new Error(`not an arch: ${arch}. Choose --arch universal, arm64 or x64`);
  if (fs.existsSync(out) && fs.readdirSync(out).length)
    throw new Error(`${out} is not empty. Choose an empty folder with --out`);
  const manifest = manifestText ? JSON.parse(manifestText) : undefined;
  if (manifest && manifest.versions?.desktop !== version)
    throw new Error(
      `the manifest is for desktop ${manifest.versions?.desktop}, not ${version}. Use the manifest from the same version`,
    );
  const modeRefusal = dmgModeRefusal({ mode, base, dmg, manifest });
  if (modeRefusal) throw new Error(modeRefusal);
  if (!keys.includes(rawPublicKey(signingKey)))
    throw new Error(
      `the signing key's public half is not in ${keysFile}, so installers would refuse these files. Use the signing key that matches a public key in that file`,
    );
  const developerTeam = developerTeamFromManifest(manifestText, manifestSig, keys);
  let dmgRel = null;
  let checks = null;
  if (dmg) {
    if (!dmg.endsWith(".dmg"))
      throw new Error(
        `${dmg} is not a disk image. Give --dmg a file that ends in .dmg. ${REQUALIFY}`,
      );
    checks = checkDmg(dmg, checkRun);
    const why = dmgRefusal({ manifest, manifestText, manifestSig, keys, checks });
    if (why) throw new Error(why);
    dmgRel = `${version}/Baoboo-${version}-mac-${arch}.dmg`;
  }
  const notAdmitted = admissionRefusal({ mode, keys, developerTeam });
  if (notAdmitted) throw new Error(notAdmitted);
  const verifier = fs.readFileSync(path.join(here, BOOTSTRAP_VERIFIER));
  if (sha256(verifier) !== BOOTSTRAP_VERIFIER_SHA256)
    throw new Error(
      "The bootstrap verifier does not match the digest carried by install commands.",
    );
  const rels = [`${version}/Baoboo-${version}-mac-${arch}.app.tar.gz`];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-pack-"));
  try {
    const made = path.join(work, "app.tar.gz");
    appArchive(app, made);
    const bytes = fs.readFileSync(made);
    const notThisBuild = manifest && appArchiveProblem(bytes, manifest);
    if (notThisBuild)
      throw new Error(
        `--app: ${notThisBuild}. Use desktop/Baoboo.app from the same build's out/ as the manifest. ${REQUALIFY}`,
      );
    fs.mkdirSync(path.join(out, version), { recursive: true });
    fs.writeFileSync(path.join(out, BOOTSTRAP_VERIFIER), verifier);
    fs.writeFileSync(path.join(out, rels[0]), bytes);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (cli) {
    rels.push(`${version}/baoboo-cli-${version}.tgz`);
    fs.copyFileSync(cli, path.join(out, rels[1]));
  }
  if (dmgRel) {
    rels.push(dmgRel);
    fs.copyFileSync(dmg, path.join(out, dmgRel));
    if (sha256(fs.readFileSync(path.join(out, dmgRel))) !== checks.dmg_sha256)
      throw new Error(
        "The copied disk image didn't match the one Baoboo checked. Rebuild it and retry with an empty --out",
      );
  }
  const min = minimum ?? version;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(min))
    throw new Error(
      `not a version: ${min}. Use three numbers, like 0.3.1, for the minimum version`,
    );
  const sums = `minimum ${min}\n` + sumsText(out, rels);
  fs.writeFileSync(path.join(out, "SHA256SUMS"), sums);
  fs.writeFileSync(
    path.join(out, "SHA256SUMS.sig"),
    signFile(SIGNED_NAME, Buffer.from(sums), signingKey) + "\n",
  );
  const inst = bakeInstaller(fs.readFileSync(path.join(here, "install-macos.sh"), "utf8"), {
    base,
    keys,
    minVersion: version,
    keysFile,
    developerTeam,
  });
  fs.writeFileSync(path.join(out, "install-macos.sh"), inst, { mode: 0o755 });
  fs.writeFileSync(
    path.join(out, "install-macos.sh.sig"),
    signFile("install-macos.sh", Buffer.from(inst), signingKey) + "\n",
  );
  const dmgSha = checks?.dmg_sha256;
  const release = {
    format: RELEASE_FORMAT,
    version,
    signed: !!dmgRel,
    ...(cleanNotes(notes) ? { notes_en: cleanNotes(notes) } : {}),
    install_command: installCommand(base, keys),
    bootstrap_verifier_sha256: BOOTSTRAP_VERIFIER_SHA256,
    install_script: { sha256: sha256(Buffer.from(inst)), version },
    dmg: dmgRel
      ? { path: dmgRel, sha256: dmgSha, bytes: fs.statSync(path.join(out, dmgRel)).size }
      : null,
    checks,
  };
  const rj = JSON.stringify(release, null, 2) + "\n";
  fs.writeFileSync(path.join(out, "release.json"), rj);
  fs.writeFileSync(
    path.join(out, "release.json.sig"),
    signFile("mac/release.json", Buffer.from(rj), signingKey) + "\n",
  );
  return { files: rels, sums, release };
}

export function flagValue(args, n) {
  const i = args.indexOf(n);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? undefined : v;
}
export const USAGE =
  "node tools/install/make-install-files.mjs --out <empty folder> --version X.Y.Z --base <https address> --app <Baoboo.app or .app.tar.gz> --dmg <same-build notarised DMG> --manifest <signed build manifest>";
export function missingFlag(args) {
  const flag = ["--out", "--version", "--base", "--app"].find(
    (n) => flagValue(args, n) === undefined,
  );
  if (!flag) return null;
  return `Missing a value for ${flag}. To make the installer files, run:\n  ${USAGE}\nIn that command, <empty folder> is where the files go, X.Y.Z is the Baoboo version, <https address> is where the files will be served from, and <Baoboo.app or .app.tar.gz> is the built app. Optional: --arch, --cli, --keys, --keychain. Only --mode rehearsal with an HTTP loopback --base may omit --dmg and --manifest.`;
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => flagValue(args, n);
  const usage = missingFlag(args);
  if (usage) {
    console.error(usage);
    process.exit(2);
  }
  const need = (n) => opt(n);
  let r;
  try {
    const mode = args.includes("--mode") ? (opt("--mode") ?? "") : "release";
    const modeRefusal = dmgModeRefusal({ mode, base: need("--base"), dmg: opt("--dmg") });
    if (modeRefusal) throw new Error(modeRefusal);
    const manifestText = opt("--manifest") && fs.readFileSync(opt("--manifest"), "utf8");
    const manifest = manifestText ? JSON.parse(manifestText) : undefined;
    const manifestModeRefusal = dmgModeRefusal({
      mode,
      base: need("--base"),
      dmg: opt("--dmg"),
      manifest,
    });
    if (manifestModeRefusal) throw new Error(manifestModeRefusal);
    const keysFile = opt("--keys") ?? RELEASE_KEYS_FILE;
    const keys = JSON.parse(fs.readFileSync(keysFile, "utf8")).keys;
    const notAdmitted = mode === "rehearsal" && admissionRefusal({ mode, keys });
    if (notAdmitted) throw new Error(notAdmitted);
    const signingKey = loadSigningKey(process.env, { keychain: args.includes("--keychain") });
    if (!signingKey) {
      console.error(
        "no release signing key (BAOBOO_RELEASE_SIGNING_KEY, or --keychain). Nothing was made.",
      );
      process.exit(2);
    }
    r = make({
      out: path.resolve(need("--out")),
      version: need("--version"),
      base: need("--base"),
      mode,
      app: path.resolve(need("--app")),
      arch: opt("--arch") ?? "universal",
      cli: opt("--cli") && path.resolve(opt("--cli")),
      dmg: opt("--dmg") && path.resolve(opt("--dmg")),
      manifestText,
      manifestSig:
        opt("--manifest") && fs.existsSync(`${opt("--manifest")}.sig`)
          ? fs.readFileSync(`${opt("--manifest")}.sig`, "utf8")
          : undefined,
      signingKey,
      keys,
      keysFile,
      notes: opt("--notes"),
    });
  } catch (e) {
    console.error(
      `${e.message}. Packaging stopped. The output folder may contain an incomplete build. Use a new empty folder with --out when you retry.`,
    );
    process.exit(2);
  }
  console.log(r.sums.trimEnd());
}
