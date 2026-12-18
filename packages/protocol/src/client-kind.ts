// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const CLIENT_KINDS = ["cli", "extension", "web", "desktop"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export const CLIENT_NAMES = {
  cli: "baoboo-daemon",
  extension: "baoboo-web-tab-bridge",
  web: "baoboo-web",
  desktop: "baoboo-desktop",
} as const satisfies Record<ClientKind, string>;

export function clientKindOf(name: string | undefined): ClientKind | null {
  for (const k of CLIENT_KINDS) if (CLIENT_NAMES[k] === name) return k;
  return null;
}

export const CLI_FIRST_FINAL_UPGRADE = "0.3.0";
