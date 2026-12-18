// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR, DIST, WEB_DIR } from "./lib/paths.mjs";
import { run } from "./lib/run.mjs";
import { apiOrigin, desktopVersion } from "./lib/tauri-config.mjs";

const out = process.env.BAOBOO_WEB_OUT
  ? path.resolve(process.env.BAOBOO_WEB_OUT)
  : path.join(DIST, "web");
const api = apiOrigin(process.env.BAOBOO_API_URL);
const real = (p) => {
  const rest = [];
  let d = path.resolve(p);
  while (!fs.existsSync(d) && path.dirname(d) !== d) {
    rest.unshift(path.basename(d));
    d = path.dirname(d);
  }
  return path.join(fs.realpathSync(d), ...rest);
};
for (const keep of [DESKTOP_DIR, WEB_DIR]) {
  const rel = path.relative(real(out), real(keep));
  if (rel === "" || !rel.startsWith("..")) {
    console.error(`BAOBOO_WEB_OUT must not be ${keep} or a folder above it: ${out}`);
    process.exit(2);
  }
}
fs.rmSync(out, { recursive: true, force: true });
await run("pnpm", ["exec", "expo", "export", "--platform", "web", "--output-dir", out], {
  cwd: WEB_DIR,
  env: {
    ...process.env,
    EXPO_PUBLIC_API_URL: api,
    EXPO_PUBLIC_DESKTOP: "1",
    EXPO_PUBLIC_DESKTOP_VERSION: desktopVersion(),
    CI: "1",
  },
});
if (!fs.existsSync(path.join(out, "index.html")))
  throw new Error("web export produced no index.html");
console.log(`web export ready: ${out} (API ${api})`);
