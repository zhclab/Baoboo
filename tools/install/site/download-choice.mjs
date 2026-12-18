// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global document, fetch, crypto, TextEncoder, TextDecoder, atob */

export const FORMAT = "baoboo-mac-release/1";
const HEX64 = /^[0-9a-f]{64}$/;

export function macChoices(r, base = "", verified = false) {
  const ok =
    verified &&
    r &&
    typeof r === "object" &&
    r.format === FORMAT &&
    /^[0-9]+\.[0-9]+\.[0-9]+$/.test(r.version) &&
    typeof r.signed === "boolean";
  const dmgPath =
    ok && r.dmg && /^[0-9]+\.[0-9]+\.[0-9]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.dmg$/.test(r.dmg.path)
      ? r.dmg.path
      : null;
  const href = dmgPath ? `${base.replace(/\/$/, "")}/${dmgPath}` : undefined;
  const measured =
    !!dmgPath &&
    HEX64.test(r.dmg.sha256) &&
    r.checks?.dmg_sha256 === r.dmg.sha256 &&
    r.checks?.spctl?.ok === true &&
    r.checks?.stapler?.ok === true;
  if (ok && r.signed && measured)
    return [
      { id: "signed-dmg", recommended: true, href },
      { id: "command", recommended: false },
    ];
  return [{ id: "command", recommended: true }];
}

const b64 = (s) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

export async function releaseVerified(body, sig, keys) {
  try {
    const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    const hex = [...sha].map((b) => b.toString(16).padStart(2, "0")).join("");
    const msg = new TextEncoder().encode(`baoboo-release-v1\nmac/release.json\n${hex}\n`);
    for (const k of keys) {
      const key = await crypto.subtle.importKey("raw", b64(k), { name: "Ed25519" }, false, [
        "verify",
      ]);
      for (const line of String(sig).split("\n").filter(Boolean))
        if (await crypto.subtle.verify({ name: "Ed25519" }, key, b64(line), msg)) return true;
    }
  } catch {
  }
  return false;
}

export async function showMacChoices(root, base, keys) {
  let r = null;
  let verified = false;
  try {
    const [a, b] = await Promise.all(
      ["release.json", "release.json.sig"].map((f) => fetch(`${base}/${f}`, { cache: "no-store" })),
    );
    if (a.ok && b.ok) {
      const body = new Uint8Array(await a.arrayBuffer());
      verified = await releaseVerified(body, await b.text(), keys);
      if (verified) r = JSON.parse(new TextDecoder().decode(body));
    }
  } catch {
    r = null;
  }
  const list = root.querySelector("[data-choices]");
  for (const c of macChoices(r, base, verified)) {
    const s = root.querySelector(`[data-choice="${c.id}"]`);
    if (!s) continue;
    s.hidden = false;
    s.querySelector("[data-recommended]")?.toggleAttribute("hidden", !c.recommended);
    if (c.href) s.querySelector("a[data-dmg]")?.setAttribute("href", c.href);
    if (r?.version) for (const v of s.querySelectorAll("[data-version]")) v.textContent = r.version;
    list.appendChild(s);
  }
  const script = verified ? r?.install_script : null;
  const hashEl = root.querySelector("[data-script]");
  if (hashEl && script && HEX64.test(script.sha256) && script.version === r.version) {
    hashEl.querySelector("[data-script-sha256]").textContent = script.sha256;
    hashEl.hidden = false;
  }
  root.querySelector("[data-loading]")?.remove();
}

if (typeof document !== "undefined") {
  const root = document.querySelector("#mac-download");
  if (root)
    showMacChoices(root, root.dataset.base, (root.dataset.keys ?? "").split(" ").filter(Boolean));
}
