// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function decoyTestEnv(env = process.env, realHome = os.homedir(), tmpRoot = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "baoboo-cargo-decoy-"));
  const home = path.join(dir, "home");
  const tmp = path.join(dir, "tmp");
  fs.mkdirSync(home);
  fs.mkdirSync(tmp);
  const out = { ...env };
  for (const k of [
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "BAOBOO_HOME",
  ])
    delete out[k];
  Object.assign(out, {
    CARGO_HOME: env.CARGO_HOME ?? path.join(realHome, ".cargo"),
    RUSTUP_HOME: env.RUSTUP_HOME ?? path.join(realHome, ".rustup"),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
  });
  return { env: out, dir };
}

export const OWNED_LAUNCH_AGENT = /^(Baoboo\.plist|com\.heybaoboo\..*)$/;
export const WATCHED_PLACES = [
  { rel: "Library/LaunchAgents", full: true, only: OWNED_LAUNCH_AGENT },
  { rel: "Library/Logs/com.heybaoboo.desktop", full: false },
  { rel: "Library/Application Support/com.heybaoboo.desktop", full: false },
];

export function realHomeSnapshot(realHome = os.homedir(), places = WATCHED_PLACES) {
  const out = {};
  for (const p of places) {
    const dir = path.join(realHome, p.rel);
    let names;
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      out[p.rel] = null;
      continue;
    }
    out[p.rel] = names
      .filter((n) => !p.only || p.only.test(n))
      .map((n) => {
        if (!p.full) return n;
        try {
          const f = path.join(dir, n);
          const st = fs.lstatSync(f);
          const sum = st.isFile()
            ? crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")
            : st.isSymbolicLink()
              ? `link:${fs.readlinkSync(f)}`
              : "other";
          return `${n} ${st.size} ${sum}`;
        } catch {
          return `${n} gone`;
        }
      });
  }
  return out;
}

export function snapshotChanges(before, after) {
  return Object.keys({ ...before, ...after }).filter(
    (k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null),
  );
}
