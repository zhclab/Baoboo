#!/usr/bin/env node
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global console */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const esbuild = createRequire(path.join(root, "apps/daemon/package.json"))("esbuild");
const { version } = JSON.parse(
  fs.readFileSync(path.join(root, "apps/daemon/package.json"), "utf8"),
);

const common = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  logLevel: "warning",
  alias: {
    "@baoboo/protocol": path.join(root, "packages/protocol/src/index.ts"),
    "@baoboo/protocol/release-accept": path.join(root, "packages/protocol/src/release-accept.ts"),
    "@baoboo/protocol/ask": path.join(root, "packages/protocol/src/ask/index.ts"),
    "@baoboo/protocol/ask/wire": path.join(root, "packages/protocol/src/ask/wire.ts"),
    "@baoboo/protocol/ask/status": path.join(root, "packages/protocol/src/ask/status.ts"),
    "@baoboo/protocol/client-kind": path.join(root, "packages/protocol/src/client-kind.ts"),
    "@baoboo/protocol/grants": path.join(root, "packages/protocol/src/grants.ts"),
    "@baoboo/protocol/onecmd-owner": path.join(root, "packages/protocol/src/onecmd-http.ts"),
    "@baoboo/protocol/text": path.join(root, "packages/protocol/src/text.ts"),
    "@baoboo/protocol/markdown": path.join(root, "packages/protocol/src/markdown.ts"),
    "@baoboo/protocol/mention-names": path.join(root, "packages/protocol/src/mention-names.ts"),
    "@baoboo/protocol/message-preview": path.join(root, "packages/protocol/src/message-preview.ts"),
    "@baoboo/protocol/reconnect": path.join(root, "packages/protocol/src/reconnect.ts"),
    "@baoboo/protocol/host-measured": path.join(root, "packages/protocol/src/host-measured.ts"),
  },
  define: { __BAOBOO_VERSION__: JSON.stringify(version), __BAOBOO_COMMIT__: '"unknown"' },
};

esbuild.buildSync({
  ...common,
  stdin: {
    contents:
      'import { main } from "./src/cli.ts";\nprocess.exitCode = await main(process.argv.slice(2));\n',
    resolveDir: path.join(root, "apps/daemon"),
    loader: "ts",
  },
  outfile: path.join(root, "apps/daemon/dist/cli.mjs"),
});
esbuild.buildSync({
  ...common,
  entryPoints: [path.join(root, "apps/desktop/sidecar/main.ts")],
  outfile: path.join(root, "apps/desktop/dist/sidecar.mjs"),
});
console.log("built apps/daemon/dist/cli.mjs and apps/desktop/dist/sidecar.mjs");
