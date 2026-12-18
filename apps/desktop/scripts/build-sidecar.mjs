// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR, DIST } from "./lib/paths.mjs";
import { sidecarBinName, sqlitePrebuildName, winBinName } from "./lib/targets.mjs";
import { ensureNode, ensureNodeWin } from "./lib/node-dist.mjs";
import { approveHelperPin, stageHelper, stageWinHelper } from "./lib/helper.mjs";
import { UNIVERSAL_TRIPLE, isUniversal, lipoCreate } from "./lib/universal.mjs";
import { bundleSidecar, sqliteDir } from "./lib/sidecar-bundle.mjs";
import { releaseKeysDefine } from "./lib/release-keys.mjs";
import { buildVersion } from "../../daemon/scripts/lib/build-version.mjs";
import { readListHelperPin } from "../../daemon/scripts/lib/list-helper-pin.mjs";
import { builtFindings } from "../../../tools/boundary/bundles.mjs";

const wanted = process.env.BAOBOO_ARCH || process.arch;
const universal = wanted === "universal";
const arch = universal ? "arm64" : wanted;
const platform = process.env.BAOBOO_PLATFORM || "darwin";
const win = platform === "win32";
if (win && universal) throw new Error("BAOBOO_ARCH=universal is a macOS thing");
const root = win ? path.join(DIST, "win") : DIST;
const ownOut = process.env.BAOBOO_SIDECAR_OUT
  ? path.resolve(process.env.BAOBOO_SIDECAR_OUT)
  : undefined;
const out = ownOut ?? path.join(root, "sidecar");
const testAnyServer = process.env.BAOBOO_SIDECAR_TEST_ANY_SERVER === "1";
if (testAnyServer && !ownOut)
  throw new Error(
    "BAOBOO_SIDECAR_TEST_ANY_SERVER is only for a test build into BAOBOO_SIDECAR_OUT",
  );
const testStateDir = process.env.BAOBOO_SIDECAR_TEST_STATE_DIR ?? "";
if (testStateDir && (!ownOut || !path.isAbsolute(testStateDir)))
  throw new Error(
    "BAOBOO_SIDECAR_TEST_STATE_DIR is only for a test build into BAOBOO_SIDECAR_OUT, as an absolute path",
  );
const binDir = ownOut ? path.join(ownOut, "bin") : path.join(root, "bin");
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });


const built = buildVersion({
  repo: path.resolve(DESKTOP_DIR, "../.."),
  paths: ["apps/daemon", "packages/protocol", "apps/desktop/sidecar"],
});
await bundleSidecar({
  outfile: path.join(out, "main.mjs"),
  release: process.env.BAOBOO_DEV_SIDECAR !== "1",
  platform,
  arch,
  defines: {
    __BAOBOO_VERSION__: JSON.stringify(built.version),
    __BAOBOO_COMMIT__: JSON.stringify(built.commit),
    ...(win
      ? {}
      : {
          __BAOBOO_APPROVE_HELPER_SHA256__: JSON.stringify(approveHelperPin()),
          __BAOBOO_LIST_HELPER_SHA256__: JSON.stringify(
            readListHelperPin(path.resolve(DESKTOP_DIR, "../daemon/native/list-helper")).sha256,
          ),
        }),
    __BAOBOO_TEST_ANY_SERVER__: testAnyServer ? "true" : "false",
    __BAOBOO_TEST_STATE_DIR__: JSON.stringify(testStateDir),
    ...releaseKeysDefine(),
  },
});
{
  const bad = builtFindings([path.join(out, "main.mjs")]);
  if (bad.length) {
    fs.rmSync(path.join(out, "main.mjs"), { force: true });
    throw new Error(
      `This build didn't pass Baoboo's release checks. Use the details below to check the bundle output, then rebuild:\n- ${bad.join("\n- ")}`,
    );
  }
}
const addon = path.join(out, "better_sqlite3.node");
const prebuildOf = (a) => path.join(sqliteDir, "prebuilds", sqlitePrebuildName(platform, a));
const cacheDir = path.join(DESKTOP_DIR, ".cache");
const stage = async (a) => {
  const node = await ensureNode({
    arch: a,
    cacheDir,
    override: universal ? undefined : process.env.BAOBOO_NODE_BIN,
  });
  const dest = path.join(binDir, sidecarBinName(a));
  fs.copyFileSync(node, dest);
  fs.chmodSync(dest, 0o755);
  return dest;
};

if (win) {
  fs.copyFileSync(prebuildOf(arch), addon);
  const dest = path.join(binDir, winBinName("baoboo-node", arch));
  fs.copyFileSync(await ensureNodeWin({ arch, cacheDir }), dest);
  const helper = stageWinHelper(binDir, arch);
  console.log(
    `sidecar ready (Windows ${arch}): ${path.relative(DESKTOP_DIR, out)} + ${path.relative(DESKTOP_DIR, dest)} + ${path.relative(DESKTOP_DIR, helper)}`,
  );
} else if (universal) {
  const archs = lipoCreate([prebuildOf("arm64"), prebuildOf("x64")], addon);
  if (!isUniversal(archs))
    throw new Error(
      `The database helper needs both arm64 and x64 (found: ${archs}). Check the two input builds, then rerun pnpm --filter @baoboo/desktop build:sidecar`,
    );
  const a = await stage("arm64");
  const x = await stage("x64");
  const merged = path.join(binDir, `baoboo-node-${UNIVERSAL_TRIPLE}`);
  const nodeArchs = lipoCreate([a, x], merged);
  if (!isUniversal(nodeArchs))
    throw new Error(
      `The bundled Node.js needs both arm64 and x64 (found: ${nodeArchs}). Check the two input builds, then rerun pnpm --filter @baoboo/desktop build:sidecar`,
    );
  fs.chmodSync(merged, 0o755);
  console.log(`sidecar ready (universal): ${path.relative(DESKTOP_DIR, merged)}`);
} else {
  fs.copyFileSync(prebuildOf(arch), addon);
  const dest = await stage(arch);
  console.log(
    `sidecar ready: ${path.relative(DESKTOP_DIR, out)} + ${path.relative(DESKTOP_DIR, dest)}`,
  );
}

if (!win) {
  stageHelper(binDir);
  console.log("roster helper staged");
}
