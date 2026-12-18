// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { DESKTOP_DIR } from "./paths.mjs";
import { publicStubsPlugin } from "../../../daemon/scripts/lib/public-bundle.mjs";

const require = createRequire(path.join(DESKTOP_DIR, "../daemon/package.json"));
export const sqliteDir = path.dirname(require.resolve("better-sqlite3/package.json"));

export const sqliteNativeShim = (release) => `
        const path = require("node:path");
        const m = { exports: {} };
        process.dlopen(m, ${release ? "" : "process.env.BAOBOO_SQLITE_NATIVE || "}
          path.join(path.dirname(process.argv[1]), "better_sqlite3.node"));
        module.exports = m.exports;`;

const sqlitePlugin = (platform, arch, release) => ({
  name: "sqlite-native",
  setup(b) {
    b.onResolve({ filter: /^better-sqlite3$/ }, () => ({
      path: path.join(sqliteDir, "lib", `${platform}-${arch}.js`),
    }));
    b.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, namespace: "node-addon" }));
    b.onLoad({ filter: /.*/, namespace: "node-addon" }, () => ({
      contents: sqliteNativeShim(release),
      loader: "js",
    }));
  },
});

export async function bundleSidecar({
  outfile,
  release,
  platform,
  arch,
  defines = {},
  logLevel = "info",
}) {
  await build({
    entryPoints: [path.join(DESKTOP_DIR, "sidecar/main.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: false,
    sourcemap: false,
    logLevel,
    external: ["bufferutil", "utf-8-validate"],
    define: {
      __BAOBOO_RELEASE__: release ? "true" : "false",
      __BAOBOO_BUILT_AT__: JSON.stringify(new Date().toISOString()),
      ...defines,
    },
    banner: {
      js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
    },
    plugins: [sqlitePlugin(platform, arch, release), publicStubsPlugin],
  });
}
