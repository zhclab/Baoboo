// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { isWebHost } from "../webtab/index.js";

export function hostNamesPermissionMode(host: string | null | undefined): boolean {
  return typeof host === "string" && host !== "codex" && !isWebHost(host);
}

export function collaborateNeedsMode(
  host: string | null | undefined,
  permissionMode: string | null | undefined,
): boolean {
  return hostNamesPermissionMode(host) && !permissionMode;
}
