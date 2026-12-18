// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";

export const isDeveloperId = (identity) =>
  typeof identity === "string" && /^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity);

export function parseCodesign(out) {
  const authority = [...out.matchAll(/^Authority=(.*)$/gm)].map((m) => m[1]);
  const flags = /flags=0x[0-9a-f]+\(([^)]*)\)/.exec(out)?.[1]?.split(",") ?? [];
  return {
    adhoc: /^Signature=adhoc$/m.test(out) || flags.includes("adhoc"),
    runtime: flags.includes("runtime"),
    leaf: authority[0],
    timestamp: /^Timestamp=/m.test(out),
    teamId: /^TeamIdentifier=(.*)$/m.exec(out)?.[1],
  };
}

export function readHelperSignature(file) {
  const d = spawnSync("codesign", ["-dvv", file], { encoding: "utf8", timeout: 30_000 });
  if (d.error)
    return {
      signed: false,
      why: "codesign cannot run here: an official package is made on a Mac",
    };
  if (d.status !== 0) return { signed: false, why: "not signed" };
  const v = spawnSync("codesign", ["--verify", "--strict", file], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    signed: true,
    verified: v.status === 0,
    ...parseCodesign(`${d.stdout ?? ""}${d.stderr ?? ""}`),
  };
}

export function shippedHelperFindings(sig, { adhocFallback = false } = {}) {
  if (!sig.signed) return [sig.why ?? "not signed"];
  const p = [];
  if (sig.verified === false) p.push("its signature does not verify (codesign --verify --strict)");
  if (adhocFallback) {
    if (!sig.adhoc)
      p.push(`the ad-hoc fallback ships an ad-hoc helper, this one is signed by ${sig.leaf}`);
    return p;
  }
  if (sig.adhoc) p.push("ad-hoc signed (build.sh), not signed for release");
  else if (!isDeveloperId(sig.leaf ?? ""))
    p.push(`signed by "${sig.leaf}", not a Developer ID Application`);
  if (!sig.runtime) p.push("no hardened runtime");
  if (!sig.timestamp) p.push("no secure timestamp");
  return p;
}
