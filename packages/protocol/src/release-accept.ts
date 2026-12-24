// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";

export const RELEASE_SIG_DOMAIN = "baoboo-release-v1";

export const RELEASE_LIMITS = {
  signedFileBytes: 16 * 1024 * 1024,
  noteBytes: 64 * 1024,
} as const;

export function releaseNoteText(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.byteLength > RELEASE_LIMITS.noteBytes) return null;
  return Buffer.from(bytes).toString("utf8").slice(0, 4096);
}
export function releaseNoteFullText(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.byteLength > RELEASE_LIMITS.noteBytes) return null;
  return Buffer.from(bytes).toString("utf8");
}
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

export function installerChecksumField(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.byteLength > RELEASE_LIMITS.noteBytes) return null;
  const line = Buffer.from(bytes).toString("utf8").split("\n", 1)[0] ?? "";
  return line.split(/[ \t]+/).find((f) => f !== "") ?? "";
}

export const TOO_LARGE = "too-large" as const;
export type FileBytes = Uint8Array | typeof TOO_LARGE | null;

export function releaseSigningInput(name: string, bytes: Uint8Array): Buffer {
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  return Buffer.from(`${RELEASE_SIG_DOMAIN}\n${name}\n${sha}\n`, "utf8");
}

function publicKey(b64: string): crypto.KeyObject | undefined {
  try {
    const raw = Buffer.from(b64, "base64");
    if (raw.length !== 32) return undefined;
    return crypto.createPublicKey({
      key: Buffer.concat([SPKI_ED25519, raw]),
      format: "der",
      type: "spki",
    });
  } catch {
    return undefined;
  }
}

export function verifyReleaseSignature(
  name: string,
  bytes: Uint8Array,
  sigFile: string,
  keys: string[],
): boolean {
  const msg = releaseSigningInput(name, bytes);
  const sigs = String(sigFile ?? "")
    .split(/\s+/)
    .filter((s) => /^[A-Za-z0-9+/]{86}==$/.test(s));
  for (const k of keys) {
    const pub = publicKey(k);
    if (!pub) continue;
    for (const s of sigs) {
      try {
        if (crypto.verify(null, msg, pub, Buffer.from(s, "base64"))) return true;
      } catch {
      }
    }
  }
  return false;
}

export const BAD_SIGNATURE_MESSAGE = (name: string): string =>
  `${name} is not signed by Baoboo's release key (the signature is missing or wrong). Nothing was installed.`;

export interface LatestInfo {
  version: string;
  url?: string;
  sha256?: string;
  released_at?: string;
  notes_en?: string;
}

export function parseLatestJson(bytes: Uint8Array | Buffer): LatestInfo {
  let j: LatestInfo;
  try {
    j = JSON.parse(Buffer.from(bytes).toString("utf8")) as LatestInfo;
  } catch {
    throw new Error("latest.json is not valid JSON");
  }
  if (!j || typeof j.version !== "string" || !/^\d+\.\d+\.\d+/.test(j.version))
    throw new Error("latest.json has no valid version");
  return j;
}

export const hasValidSha256 = (latest: { sha256?: string }): boolean =>
  /^[0-9a-f]{64}$/i.test(latest.sha256 ?? "");

export const MISSING_SHA256_MESSAGE =
  "The update list is missing a valid file check code. Baoboo skipped the update. To try again later, run:\n  baoboo update";

export function releaseProblems(
  files: {
    latest: FileBytes;
    latestSig: string | null;
    install: FileBytes;
    installSig: string | null;
  },
  keys: string[],
): string[] {
  const why: string[] = [];
  if (keys.length === 0)
    return ["no release public key is available, so no release can be verified"];
  const signed = (name: string, bytes: FileBytes, sig: string | null): boolean => {
    if (!bytes) {
      why.push(`dl/${name} is missing`);
      return false;
    }
    if (bytes === TOO_LARGE || bytes.byteLength > RELEASE_LIMITS.signedFileBytes) {
      why.push(`dl/${name} is larger than the updater allows (the updater would refuse it)`);
      return false;
    }
    if (!sig || !verifyReleaseSignature(name, bytes, sig, keys)) {
      why.push(
        `dl/${name} ${sig === null ? "has no signature file" : "is not signed by a pinned release key"} (the updater would refuse it)`,
      );
      return false;
    }
    return true;
  };
  if (signed("latest.json", files.latest, files.latestSig)) {
    try {
      const info = parseLatestJson(files.latest as Uint8Array);
      if (!hasValidSha256(info))
        why.push("dl/latest.json has no valid sha256 file check code (the updater would skip it)");
    } catch (e) {
      why.push(`dl/${(e as Error).message}`);
    }
  }
  signed("install.sh", files.install, files.installSig);
  return why;
}

export const PACKAGE_LIMIT_BYTES = 256 * 1024 * 1024;

export function packageProblems(
  version: string,
  pkg: { bytes: FileBytes; sig: Uint8Array | null; sha256File: Uint8Array | null },
  feedSha256: string | undefined,
  keys: string[],
): string[] {
  const name = `baoboo-cli-${version}.tgz`;
  if (!pkg.bytes) return [`dl/${name} is missing (the installer needs the package)`];
  if (pkg.bytes === TOO_LARGE || pkg.bytes.byteLength > PACKAGE_LIMIT_BYTES)
    return [
      `dl/${name} is larger than 256 MiB (a release-gate safety limit; the updater separately enforces this limit, but the shell installer does not)`,
    ];
  const why: string[] = [];
  const sigFull = releaseNoteFullText(pkg.sig);
  if (sigFull === null || !verifyReleaseSignature(name, pkg.bytes, sigFull, keys))
    why.push(
      `dl/${name}.sig ${pkg.sig === null ? "is missing" : "does not verify the package with a pinned release key"} (the installer would refuse it)`,
    );
  const actual = crypto.createHash("sha256").update(pkg.bytes).digest("hex");
  const listed = installerChecksumField(pkg.sha256File);
  if (pkg.sha256File && pkg.sha256File.byteLength > RELEASE_LIMITS.noteBytes)
    why.push(
      `dl/${name}.sha256 is larger than 64 KiB (a release-gate safety limit; the shell installer does not enforce it)`,
    );
  else if (listed === null)
    why.push(`dl/${name}.sha256 is missing (the installer would refuse it)`);
  else if (listed !== actual)
    why.push(
      `dl/${name}.sha256 does not match the package: its first line must start with the lowercase hash (the installer would refuse it)`,
    );
  if (hasValidSha256({ sha256: feedSha256 }) && feedSha256!.toLowerCase() !== actual)
    why.push(
      `dl/${name} does not match the hash in the signed latest.json (the installer would refuse it)`,
    );
  return why;
}
