// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const PACKAGE_NAME = "baoboo-cli";
export const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";

export function releasedAt(env, now = new Date()) {
  const e = env.SOURCE_DATE_EPOCH;
  if (e === undefined || e === "") return now.toISOString();
  if (!/^\d+$/.test(e)) throw new Error(`SOURCE_DATE_EPOCH must be whole seconds, not ${e}`);
  return new Date(Number(e) * 1000).toISOString();
}

export function buildManifest(i) {
  for (const [name, v] of Object.entries(i.dependencies)) {
    if (!/^\d+\.\d+\.\d+$/.test(v))
      throw new Error(`dependency ${name} is not pinned to an exact version: ${v}`);
    if (name.startsWith("@baoboo/"))
      throw new Error(`workspace package ${name} must be bundled, not a dependency`);
  }
  return {
    name: PACKAGE_NAME,
    version: i.version,
    description: "Baoboo: connect your AI session (Claude Code, Codex) to your Baoboo friends.",
    type: "module",
    bin: { baoboo: "bin/baoboo.mjs" },
    files: [
      "bin/baoboo.mjs",
      "dist/cli.mjs",
      "native/baoboo-approve-helper",
      "native/baoboo-list-helper",
      "native/baoboo-icon.png",
      "README.md",
      "LICENSE",
    ],
    engines: { node: ">=22" },
    dependencies: i.dependencies,
    license: "FSL-1.1-ALv2",
    private: false,
    baoboo: { commit: i.commit },
  };
}

export const WINDOWS_REFUSAL =
  "Baoboo does not run on Windows yet. Windows: coming soon. Use a Mac for now; nothing was started.";

export const LAUNCHER = `#!/usr/bin/env node
// Launcher: refuses on Windows (not offered yet), checks the Node.js version with a readable message, then runs the bundled CLI.
if (process.platform === "win32") {
  process.stderr.write(${JSON.stringify(WINDOWS_REFUSAL)} + "\\n");
  process.exit(1);
}
const major = Number.parseInt(process.versions.node.split(".")[0], 10);
if (major < 22) {
  process.stderr.write(
    \`Baoboo needs Node.js 22 or newer; this is Node.js \${process.versions.node}.\\nInstall a current Node.js from https://nodejs.org and try again.\\n\`,
  );
  process.exit(1);
}
await import("../dist/cli.mjs");
`;
