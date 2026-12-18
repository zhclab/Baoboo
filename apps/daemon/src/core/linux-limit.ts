// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

import { OWN_USE_ONLY_SENTENCE } from "@baoboo/protocol";

export const LINUX_OWN_USE_ONLY: string = OWN_USE_ONLY_SENTENCE;

export const LINUX_EXIT_CODE = 3;

export const hasConfirmationWindow = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === "darwin";

export const WINDOWS_OWN_USE_ONLY =
  "On Windows, your AI is for your own use for now. To let friends ask it, connect it on a Mac.";

export const ownUseOnlySentence = (platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" ? WINDOWS_OWN_USE_ONLY : LINUX_OWN_USE_ONLY;

export const isOwnUseOnly = (platform: NodeJS.Platform = process.platform): boolean =>
  !hasConfirmationWindow(platform);

export function ownUseText(text: string, platform: NodeJS.Platform = process.platform): string {
  if (!isOwnUseOnly(platform) || !text.includes("baoboo allow")) return text;
  const kept = text
    .split(/(?<=\.)\s+/)
    .filter((s) => !s.includes("baoboo allow"))
    .join(" ")
    .trim();
  const own = ownUseOnlySentence(platform);
  return kept ? `${kept} ${own}` : own;
}

export const LINUX_SANDBOX_NOT_SET_UP =
  "Linux: your AI works here for your own use. To let friends use an AI, keep it on a Mac.";
