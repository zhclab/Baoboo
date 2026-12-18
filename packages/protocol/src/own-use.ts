// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const OWN_USE_ONLY_SENTENCE =
  "On Linux, your AI is for your own use for now. To let friends ask it, connect it on a Mac.";

export const OWN_USE_ONLY_FRIEND_STATUS = "This AI is for its owner's use only for now";

export const OWN_USE_ONLY_FRIEND_LINE = `${OWN_USE_ONLY_FRIEND_STATUS}. Asking again won't change that; ask someone else for an answer.`;

export const isOwnUseOnlyPlatform = (platform: string | null | undefined): boolean =>
  platform === "linux";

export const OWN_USE_REFUSED_OWNER_LINE =
  "A message from someone else was not run: for now, your AI is for your own use on its computer. To let friends ask it, connect it on a Mac.";
