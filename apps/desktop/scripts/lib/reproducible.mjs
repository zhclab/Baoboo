// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";

export const RELEASE_CONFIG = Object.freeze({
  build: { devUrl: null },
  app: { security: { devCsp: null } },
});

export function mergeConfig(a, b) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return b;
  if (!b || typeof b !== "object" || Array.isArray(b)) return b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = k in out ? mergeConfig(out[k], v) : v;
  return out;
}

export function remapRustflags({ repo, home, cargoHome, rustupHome, existing = "" }) {
  const maps = [
    [repo, "/baoboo"],
    [cargoHome ?? path.join(home, ".cargo"), "/cargo"],
    [rustupHome ?? path.join(home, ".rustup"), "/rustup"],
  ];
  const flags = maps.map(([from, to]) => `--remap-path-prefix=${path.resolve(from)}=${to}`);
  flags.push(`-Clink-arg=-Wl,-oso_prefix,${path.resolve(repo)}`);
  return [...(existing ? existing.split("\x1f") : []), ...flags].join("\x1f");
}
