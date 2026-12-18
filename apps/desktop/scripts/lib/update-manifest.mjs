// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAC_PLATFORMS = ["darwin-aarch64", "darwin-x86_64"];
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function decodeSignature(sigFileText) {
  const raw = String(sigFileText).trim();
  if (!raw || /\s/.test(raw)) throw new Error("the .sig file is empty or not a single base64 line");
  const text = Buffer.from(raw, "base64").toString("utf8");
  const lines = text.trim().split("\n");
  if (!lines[0].startsWith("untrusted comment:") || lines.length < 4)
    throw new Error("the .sig file does not hold a minisign signature");
  return text;
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function minisignParts(b64, what) {
  const lines = Buffer.from(String(b64 ?? "").trim(), "base64")
    .toString("utf8")
    .split("\n");
  const raw = Buffer.from((lines[1] ?? "").trim(), "base64");
  const alg = raw.subarray(0, 2).toString("latin1");
  if (alg !== "Ed" && alg !== "ED") throw new Error(`the ${what} is not a minisign file`);
  return { lines, raw, alg, id: raw.subarray(2, 10).toString("hex") };
}

export function updateSignatureProblem({ archive, sigText, pubkey }) {
  const bad =
    "The update archive is not signed with the key the app trusts. Sign with the real update key, then build again.";
  try {
    if (!Buffer.isBuffer(archive) || archive.length === 0)
      return "The update archive is missing or empty. Build it again.";
    if (!String(sigText ?? "").trim())
      return "The update archive has no signature. Sign it with the real update key, then build again.";
    let sig;
    let pub;
    try {
      decodeSignature(sigText);
      sig = minisignParts(sigText, "update signature");
      pub = minisignParts(pubkey, "pinned update key");
    } catch (e) {
      return `The update signature cannot be read (${e.message}). Sign again with the real update key.`;
    }
    if (sig.raw.length !== 74 || pub.raw.length !== 42)
      return "The update signature or key has the wrong size. Sign again with the real update key.";
    if (sig.id !== pub.id)
      return `The update archive is signed with key ${sig.id}, but the app trusts key ${pub.id}. Sign with the real update key.`;
    const key = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pub.raw.subarray(10)]),
      format: "der",
      type: "spki",
    });
    const message =
      sig.alg === "ED" ? crypto.createHash("blake2b512").update(archive).digest() : archive;
    const sig64 = sig.raw.subarray(10);
    if (!crypto.verify(null, message, key, sig64)) return bad;
    const comment = (sig.lines[2] ?? "").trim();
    if (!comment.startsWith("trusted comment:")) return bad;
    const global = Buffer.from((sig.lines[3] ?? "").trim(), "base64");
    const commentText = comment.slice("trusted comment:".length).replace(/^ /, "");
    if (
      global.length !== 64 ||
      !crypto.verify(null, Buffer.concat([sig64, Buffer.from(commentText)]), key, global)
    )
      return bad;
    return null;
  } catch {
    return bad;
  }
}

export function signedVersionOf(sigFileText) {
  const line = decodeSignature(sigFileText)
    .split("\n")
    .find((l) => l.startsWith("trusted comment:"));
  if (!line) return null;
  const field = line
    .slice("trusted comment:".length)
    .trim()
    .split("\t")
    .find((f) => f.startsWith("version:"));
  return field ? field.slice("version:".length) : null;
}

export function signedVersionProblem(sig, version) {
  const signed = signedVersionOf(sig);
  if (signed === null)
    return "the signature is not bound to a version (sign with tauri signer sign --app-version)";
  if (signed.replace(/^v/, "") !== version)
    return `the signature is for version ${signed}, not ${version}`;
  return null;
}

export function buildManifest({
  version,
  notes = "",
  pubDate = new Date(),
  baseUrl,
  archive,
  signature,
}) {
  if (!SEMVER.test(version)) throw new Error(`not a semantic version: ${version}`);
  const base = new URL(baseUrl);
  if (base.protocol !== "https:")
    throw new Error(`the download base URL must be https: ${baseUrl}`);
  if (!/^[\w.-]+$/.test(archive)) throw new Error(`unsafe archive file name: ${archive}`);
  const bad = signedVersionProblem(signature, version);
  if (bad) throw new Error(bad);
  const url = `${base.href.replace(/\/+$/, "")}/${version}/${archive}`;
  const entry = { signature: signature.trim(), url };
  return {
    version,
    notes,
    pub_date: pubDate.toISOString(),
    platforms: Object.fromEntries(MAC_PLATFORMS.map((p) => [p, { ...entry }])),
  };
}

export function manifestProblems(m) {
  const out = [];
  if (!m || typeof m !== "object") return ["not an object"];
  if (!SEMVER.test(String(m.version))) out.push("version is not semver");
  if (Number.isNaN(Date.parse(m.pub_date))) out.push("pub_date is not a date");
  for (const p of MAC_PLATFORMS) {
    const e = m.platforms?.[p];
    if (!e) {
      out.push(`platform ${p} missing`);
      continue;
    }
    try {
      const bad = signedVersionProblem(e.signature, String(m.version));
      if (bad) out.push(`${p}: ${bad}`);
    } catch (err) {
      out.push(`${p}: ${err.message}`);
    }
    if (!/^https:\/\//.test(String(e.url))) out.push(`${p}: url is not https`);
  }
  return out;
}

export function sha256Of(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function stageRelease({ bundleDir, out, version }) {
  const macos = path.join(bundleDir, "macos");
  const tarball = path.join(macos, "Baoboo.app.tar.gz");
  if (!fs.existsSync(tarball) || !fs.existsSync(`${tarball}.sig`))
    throw new Error(
      `no signed updater archive in ${macos}: build with TAURI_SIGNING_PRIVATE_KEY set`,
    );
  const dir = path.join(out, version);
  fs.mkdirSync(dir, { recursive: true });
  const archive = `Baoboo_${version}_universal.app.tar.gz`;
  fs.copyFileSync(tarball, path.join(dir, archive));
  const signature = fs.readFileSync(`${tarball}.sig`, "utf8");
  fs.writeFileSync(path.join(dir, `${archive}.sig`), signature);
  const staged = [archive, `${archive}.sig`];
  const dmgDir = path.join(bundleDir, "dmg");
  const dmg = fs.existsSync(dmgDir) ? fs.readdirSync(dmgDir).find((f) => f.endsWith(".dmg")) : null;
  if (dmg) {
    const name = `Baoboo_${version}_universal.dmg`;
    fs.copyFileSync(path.join(dmgDir, dmg), path.join(dir, name));
    staged.push(name);
  }
  fs.writeFileSync(
    path.join(dir, "SHA256SUMS"),
    staged.map((f) => `${sha256Of(path.join(dir, f))}  ${f}`).join("\n") + "\n",
  );
  return { dir, staged };
}
