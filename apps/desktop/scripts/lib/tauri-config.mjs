// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_API_URL = "https://api.heybaoboo.com";

export function apiOrigin(raw = DEFAULT_API_URL) {
  const u = new URL(raw);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error(`API URL must be https (or http on loopback): ${raw}`);
  }
  return u.origin;
}

export function wsOrigin(origin) {
  return origin.replace(/^http/, "ws");
}

export function configOverride(rawApiUrl) {
  const origin = apiOrigin(rawApiUrl);
  if (origin === DEFAULT_API_URL) return null;
  return {
    app: {
      security: {
        csp: {
          "connect-src": `'self' ipc: http://ipc.localhost ${origin} ${wsOrigin(origin)}`,
        },
      },
    },
  };
}

export const DEFAULT_UPDATE_URL = "https://heybaoboo.com/desktop/latest.json";

export function updateUrl(raw = DEFAULT_UPDATE_URL) {
  const u = new URL(raw);
  if (u.protocol !== "https:") throw new Error(`update URL must be https: ${raw}`);
  return u.href;
}

export function buildOverride({
  apiUrl,
  updateUrl: upd,
  pubkey,
  rehearsal = false,
  signing,
  version,
} = {}) {
  let out = configOverride(apiUrl) ?? {};
  if (version) out = { ...out, version };
  const updater = {};
  if (upd && updateUrl(upd) !== DEFAULT_UPDATE_URL) updater.endpoints = [updateUrl(upd)];
  const problem = updaterPubkeyProblem(pubkey, { rehearsal });
  if (problem) throw new Error(problem);
  if (pubkey) updater.pubkey = pubkey.trim();
  if (Object.keys(updater).length) out = { ...out, plugins: { updater } };
  if (signing) out = { ...out, bundle: { createUpdaterArtifacts: true } };
  return Object.keys(out).length ? out : null;
}

export const TAURI_CONF = fileURLToPath(
  new URL("../../src-tauri/tauri.conf.json", import.meta.url),
);

export function pinnedUpdaterPubkey(confPath = TAURI_CONF) {
  const key = JSON.parse(fs.readFileSync(confPath, "utf8"))?.plugins?.updater?.pubkey;
  if (typeof key !== "string" || !key.trim())
    throw new Error(`${confPath}: no plugins.updater.pubkey`);
  return key.trim();
}

export function updaterPubkeyProblem(pubkey, { rehearsal = false, confPath = TAURI_CONF } = {}) {
  if (!pubkey || !pubkey.trim() || rehearsal) return null;
  if (pubkey.trim() === pinnedUpdaterPubkey(confPath)) return null;
  return "BAOBOO_UPDATER_PUBKEY is not the updater key pinned in apps/desktop/src-tauri/tauri.conf.json: refusing to build an app that trusts another update key";
}

export function desktopVersion(env = process.env, confPath = TAURI_CONF) {
  const v = env.BAOBOO_VERSION || JSON.parse(fs.readFileSync(confPath, "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(String(v))) throw new Error(`desktop version is not X.Y.Z: ${v}`);
  return String(v);
}
