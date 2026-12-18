// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { envGet, expandTilde, resolveExecutable } from "./host-paths.js";

export { envGet, expandTilde, resolveExecutable };

export type Plat = NodeJS.Platform;
export const isWindows = (p: Plat = process.platform): boolean => p === "win32";

export function openUrlCommand(
  url: string,
  plat: Plat = process.platform,
): { cmd: string; args: string[] } | undefined {
  if (!/^https?:\/\/[^\s"'`<>]+$/.test(url)) return undefined;
  if (plat === "darwin") return { cmd: "open", args: [url] };
  if (plat === "linux") return { cmd: "xdg-open", args: [url] };
  if (isWindows(plat)) return { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return undefined;
}

export function permissionFix(
  file: string,
  kind: "dir" | "key",
  plat: Plat = process.platform,
): string {
  if (isWindows(plat))
    return kind === "dir"
      ? `icacls "${file}" /grant "%USERNAME%":(OI)(CI)F`
      : `icacls "${file}" /inheritance:r /grant:r "%USERNAME%":F`;
  return kind === "dir" ? `chmod u+rwx "${file}"` : `chmod 600 "${file}"`;
}

export const hasPosixModes = (plat: Plat = process.platform): boolean => !isWindows(plat);

export interface PlatformSupport {
  loginService: boolean;
  shellUpdate: boolean;
  sessionBinding: boolean;
}
export function platformSupport(plat: Plat = process.platform): PlatformSupport {
  return {
    loginService: plat === "darwin",
    shellUpdate: plat === "darwin" || plat === "linux",
    sessionBinding: !isWindows(plat),
  };
}
