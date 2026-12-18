// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DESKTOP_DIR } from "./lib/paths.mjs";
import { run, withCargoEnv } from "./lib/run.mjs";
import { apiOrigin, buildOverride } from "./lib/tauri-config.mjs";
import { UNIVERSAL_TRIPLE } from "./lib/universal.mjs";
import { winTripleFor } from "./lib/targets.mjs";
import { RELEASE_CONFIG, mergeConfig, remapRustflags } from "./lib/reproducible.mjs";


const api = apiOrigin(process.env.BAOBOO_API_URL);
const universal = process.env.BAOBOO_UNIVERSAL === "1";
const winArch = process.env.BAOBOO_WIN_ARCH;
if (winArch && universal)
  throw new Error("BAOBOO_WIN_ARCH and BAOBOO_UNIVERSAL exclude each other");
const env = withCargoEnv({
  CI: "true",
  ...process.env,
  BAOBOO_API_URL: api,
  ...(universal ? { BAOBOO_ARCH: "universal" } : {}),
  ...(winArch ? { BAOBOO_PLATFORM: "win32", BAOBOO_ARCH: winArch } : {}),
});

if (process.env.BAOBOO_SKIP_WEB !== "1")
  await run("node", ["scripts/build-web.mjs"], { cwd: DESKTOP_DIR, env });
await run("node", ["scripts/build-sidecar.mjs"], { cwd: DESKTOP_DIR, env });

const args = ["exec", "tauri", "build"];
if (winArch)
  args.push("--runner", "cargo-xwin", "--target", winTripleFor(winArch), "--bundles", "nsis");
else args.push("--bundles", process.env.BAOBOO_BUNDLES || "app,dmg");
if (universal) args.push("--target", UNIVERSAL_TRIPLE);
const override0 = buildOverride({
  apiUrl: api,
  updateUrl: process.env.BAOBOO_UPDATE_URL,
  pubkey: process.env.BAOBOO_UPDATER_PUBKEY,
  rehearsal: process.env.BAOBOO_UPDATER_REHEARSAL === "1",
  version: process.env.BAOBOO_VERSION,
  signing: Boolean(
    process.env.TAURI_SIGNING_PRIVATE_KEY || process.env.TAURI_SIGNING_PRIVATE_KEY_PATH,
  ),
});
const override = override0;
if (process.env.APPLE_SIGNING_IDENTITY) {
  console.log("Signing the Mac app with the configured identity.");
}
{
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-tauri-")), "override.json");
  fs.writeFileSync(f, JSON.stringify(mergeConfig(override, RELEASE_CONFIG)));
  args.push("--config", f);
}
const cargoEnv = winArch
  ? env
  : {
      ...env,
      CARGO_ENCODED_RUSTFLAGS: remapRustflags({
        repo: path.resolve(DESKTOP_DIR, "../.."),
        home: os.homedir(),
        cargoHome: env.CARGO_HOME,
        rustupHome: env.RUSTUP_HOME,
        existing: env.CARGO_ENCODED_RUSTFLAGS,
      }),
    };
args.push("--", "--locked");
await run("pnpm", args, { cwd: DESKTOP_DIR, env: cargoEnv });
