// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { isWebHost } from "../webtab/index.js";

export const MAC_HELD_HOME_PLACES = [
  { place: "Library/Mobile Documents", name: "iCloud Drive" },
  {
    place: "Library/CloudStorage",
    name: "a cloud folder (such as Dropbox, Google Drive or OneDrive)",
  },
  { place: "Desktop", name: "Desktop" },
  { place: "Downloads", name: "Downloads" },
  { place: "Pictures", name: "Pictures" },
  { place: "Movies", name: "Movies" },
  { place: "Music", name: "Music" },
  { place: "Library", name: "Library" },
] as const;

export function macHeldPlaceOf(workdir: string | null | undefined): string | undefined {
  const m = /^(?:\/System\/Volumes\/Data)?\/Users\/[^/]+\/(.+)$/i.exec(workdir ?? "");
  if (!m) return undefined;
  const rest = `${m[1]!.replace(/\/+$/, "")}/`.toLowerCase();
  return MAC_HELD_HOME_PLACES.find((p) => rest.startsWith(`${p.place.toLowerCase()}/`))?.name;
}

export function hostRefusesPath(p: string): string | undefined {
  return p
    .split("/")
    .filter(Boolean)
    .find((seg) => /\s$/u.test(seg) || /\.$/.test(seg) || /~\d/.test(seg) || / \\/.test(seg));
}

export function askHeldByProject(host: string | null | undefined): boolean {
  return typeof host === "string" && host !== "codex" && !isWebHost(host);
}

export type HeldBySpelling =
  { code: "protected_folder"; place: string } | { code: "name_not_supported"; name: string };

export function projectHeldBySpelling(
  host: string | null | undefined,
  workdir: string | null | undefined,
): HeldBySpelling | undefined {
  if (!askHeldByProject(host) || !workdir) return undefined;
  const place = macHeldPlaceOf(workdir);
  if (place) return { code: "protected_folder", place };
  const name = hostRefusesPath(workdir);
  return name === undefined ? undefined : { code: "name_not_supported", name };
}
