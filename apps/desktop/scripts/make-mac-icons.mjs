// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");

export function makeMacIcons(outDir) {
  const work = mkdtempSync(join(tmpdir(), "baoboo-icons-"));
  try {
    const set = join(work, "icon.iconset");
    mkdirSync(set);
    execFileSync(
      "swift",
      [join(here, "make-mac-icons.swift"), join(desktop, "brand/baoboo-1024.png"), work],
      {
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    for (const f of readdirSync(work))
      if (f.startsWith("icon_")) copyFileSync(join(work, f), join(set, f));
    mkdirSync(outDir, { recursive: true });
    execFileSync("iconutil", ["-c", "icns", set, "-o", join(outDir, "icon.icns")]);
    copyFileSync(join(work, "tauri-128.png"), join(outDir, "128x128.png"));
    copyFileSync(join(work, "tauri-256.png"), join(outDir, "128x128@2x.png"));
    copyFileSync(join(work, "tauri-512.png"), join(outDir, "icon.png"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--out");
  makeMacIcons(i > 0 ? resolve(process.argv[i + 1]) : join(desktop, "src-tauri/icons"));
}
