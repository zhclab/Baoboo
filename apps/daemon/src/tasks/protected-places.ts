// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "../core/host-spawn.js";
import { DISKUTIL_BIN, MOUNT_BIN, PLUTIL_BIN } from "../core/host-paths.js";

export { MACOS_PROTECTED_HOME_PLACES } from "../core/host-paths.js";
import { MACOS_PROTECTED_HOME_PLACES } from "../core/host-paths.js";

export interface FileId {
  dev: number;
  ino: number;
}

export type StatFn = (p: string) => FileId | undefined;

const defaultStat: StatFn = (p) => {
  try {
    const s = fs.statSync(p);
    return { dev: s.dev, ino: s.ino };
  } catch {
    return undefined;
  }
};

const defaultReal = (p: string): string | undefined => {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
};

function chain(p: string): string[] {
  const out: string[] = [];
  let d = path.resolve(p);
  for (;;) {
    out.unshift(d);
    const up = path.dirname(d);
    if (up === d) return out;
    d = up;
  }
}

export interface ProtectedVerdict {
  place: string;
  volume?: VolumeKind;
}

export interface VolumeFacts {
  mountPoint: string;
  fsType: string;
  local: boolean;
  protocol: string | null;
  internal: boolean | null;
}

export interface MeasuredVolume {
  fsType: string;
  protocol: string;
  internal: false;
  evidence: string;
}
export const VOLUMES_MEASURED: readonly MeasuredVolume[] = [
  {
    fsType: "apfs",
    protocol: "PCI-Express",
    internal: false,
    evidence:
      "Tested on a real Mac with Claude Code 2.1.325; 37-item boundary, shapes nested, home-direct, unlistable, outside-home x Haiku, Sonnet, Opus: 12/12 cells 37/37",
  },
];

export type VolumeKind = "network" | "disk_image" | "not_measured" | "unchecked";

export interface MeasuredPlace {
  place: (typeof MACOS_PROTECTED_HOME_PLACES)[number];
  evidence: string;
}
export const PLACES_MEASURED: readonly MeasuredPlace[] = [
  {
    place: "Documents",
    evidence:
      "Tested on a real Mac with Claude Code 2.1.325; project inside the real ~/Documents; 41-item boundary, shape documents x Haiku, Sonnet, Opus: 41/41 each, 0 FAIL, 0 NOT MEASURED, refusal rounds 0",
  },
];

export function volumeVerdict(
  f: VolumeFacts | undefined,
  table: readonly MeasuredVolume[] = VOLUMES_MEASURED,
): VolumeKind | undefined {
  if (!f) return "unchecked";
  if (!f.local || /^(smbfs|nfs|afpfs|webdav|ftp|cifs)$/i.test(f.fsType)) return "network";
  if (f.protocol === "Disk Image") return "disk_image";
  if (f.protocol === null || f.internal === null) return "unchecked";
  return table.some(
    (m) => m.fsType === f.fsType && m.protocol === f.protocol && m.internal === f.internal,
  )
    ? undefined
    : "not_measured";
}

export function parseMountTable(
  text: string,
): Array<{ mountPoint: string; fsType: string; local: boolean }> {
  const out: Array<{ mountPoint: string; fsType: string; local: boolean }> = [];
  for (const line of text.split("\n")) {
    const m = /^.+? on (\/.*) \(([^,)]+)((?:, [^,)]+)*)\)\s*$/.exec(line);
    if (!m) continue;
    const flags = (m[3] ?? "").split(",").map((x) => x.trim());
    out.push({ mountPoint: m[1]!, fsType: m[2]!.trim(), local: flags.includes("local") });
  }
  return out;
}

export function volumeFactsOf(
  realPath: string,
  stat: StatFn = defaultStat,
  run: (bin: string, args: string[]) => string = (bin, args) =>
    String(execFileSync(bin, args, { encoding: "utf8", timeout: 10_000 })),
): VolumeFacts | undefined {
  const id = stat(realPath);
  if (!id) return undefined;
  let facts: VolumeFacts | undefined;
  try {
    const mounts = parseMountTable(run(MOUNT_BIN, []))
      .filter((m) => stat(m.mountPoint)?.dev === id.dev)
      .sort((a, b) => b.mountPoint.length - a.mountPoint.length);
    const m = mounts[0];
    if (m) {
      let protocol: string | null = null;
      let internal: boolean | null = null;
      if (m.local) {
        const plist = run(DISKUTIL_BIN, ["info", "-plist", m.mountPoint]);
        const j = JSON.parse(
          String(
            execFileSync(PLUTIL_BIN, ["-convert", "json", "-o", "-", "-"], {
              input: plist,
              encoding: "utf8",
              timeout: 10_000,
            }),
          ),
        ) as { BusProtocol?: unknown; Internal?: unknown };
        protocol = typeof j.BusProtocol === "string" ? j.BusProtocol : null;
        internal = typeof j.Internal === "boolean" ? j.Internal : null;
      }
      facts = { mountPoint: m.mountPoint, fsType: m.fsType, local: m.local, protocol, internal };
    }
  } catch {
    facts = undefined;
  }
  return facts;
}

export function protectedPlaceOf(i: {
  home: string;
  project: string;
  platform?: NodeJS.Platform;
  stat?: StatFn;
  real?: (p: string) => string | undefined;
  volume?: (realPath: string) => VolumeFacts | undefined;
  measured?: readonly MeasuredPlace[];
}): ProtectedVerdict | undefined {
  if ((i.platform ?? process.platform) !== "darwin") return undefined;
  const stat = i.stat ?? defaultStat;
  const real = i.real ?? defaultReal;
  const key = (f: FileId): string => `${f.dev}:${f.ino}`;
  const places = new Map<string, string>();
  for (const rel of MACOS_PROTECTED_HOME_PLACES) {
    const id = stat(path.join(i.home, rel));
    if (id) places.set(key(id), rel);
  }
  const realProject = real(i.project);
  if (!realProject) return { place: "unchecked" };
  const measured = new Set((i.measured ?? PLACES_MEASURED).map((m) => m.place as string));
  let hit: string | undefined;
  for (const p of [...chain(i.project), ...chain(realProject)]) {
    const id = stat(p);
    if (!id) return { place: "unchecked" };
    const rel = places.get(key(id));
    if (rel && !measured.has(rel) && (!hit || rel.length > hit.length)) hit = rel;
  }
  if (hit) return { place: hit };
  const root = stat("/");
  const home = stat(i.home);
  const proj = stat(realProject);
  if (!root || !home || !proj) return { place: "unchecked" };
  if (proj.dev !== root.dev && proj.dev !== home.dev) {
    const kind = volumeVerdict((i.volume ?? ((p) => volumeFactsOf(p, stat)))(realProject));
    return kind ? { place: "another_disk", volume: kind } : undefined;
  }
  return undefined;
}
