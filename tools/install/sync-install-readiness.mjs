// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import console from "node:console";
import fs from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { isEntry } from "../release/entry.mjs";

export function shellLine(source, prefix) {
  let result = -1;
  let offset = 0;
  for (const line of source.split("\n")) {
    if (line.startsWith(prefix)) {
      if (result !== -1) throw new Error(`Duplicate installer anchor: ${prefix}`);
      result = offset;
    }
    offset += line.length + 1;
  }
  if (result === -1) throw new Error(`Missing installer anchor: ${prefix}`);
  return result;
}

function readinessRange(source, following) {
  const start = shellLine(source, "bounded() {");
  const next = shellLine(source, following);
  if (next <= start) throw new Error("Installer readiness anchors are out of order");
  const lines = source.slice(start, next).split("\n");
  while (/^[ \t]*(?:#.*)?\r?$/.test(lines.at(-1))) lines.pop();
  const end = start + lines.join("\n").length;
  return { start, end };
}

export function macReadinessRange(source) {
  return readinessRange(source, "stop_unconfirmed() {");
}

export function syncedArchive(mac, archive) {
  const canonical = macReadinessRange(mac);
  const generated = readinessRange(archive, 'if [ ! -f "$BH/data-version.json" ]');
  return (
    archive.slice(0, generated.start) +
    mac.slice(canonical.start, canonical.end) +
    archive.slice(generated.end)
  );
}

if (isEntry(import.meta.url)) {
  const mac = new URL("./install-macos.sh", import.meta.url);
  const archive = new URL("../../apps/daemon/packaging/install.sh", import.meta.url);
  const source = fs.readFileSync(archive, "utf8");
  const synced = syncedArchive(fs.readFileSync(mac, "utf8"), source);
  if (process.argv.length === 3 && process.argv[2] === "--write") {
    if (synced !== source) fs.writeFileSync(archive, synced);
  } else if (process.argv.length === 2) {
    if (synced !== source) {
      console.error(
        "Standalone installer readiness is out of date. Run node tools/install/sync-install-readiness.mjs --write",
      );
      process.exitCode = 1;
    }
  } else {
    throw new Error("Use --write to refresh the generated block; no arguments checks it");
  }
}
