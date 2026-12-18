// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { protectedPlaceOf } from "./protected-places.js";

export const FILES_AND_FOLDERS = "System Settings > Privacy & Security > Files and Folders";

export function macFolderNote(
  folder: string,
  o: { userHome: string; platform?: NodeJS.Platform },
): string | undefined {
  const v = protectedPlaceOf({
    home: o.userHome,
    project: folder,
    platform: o.platform,
    measured: [],
  });
  if (!v || v.place === "unchecked") return undefined;
  const named = ["Desktop", "Documents", "Downloads"].includes(v.place)
    ? `your ${v.place} folder`
    : "this folder";
  return `macOS will ask once if Baoboo may open ${named}. Choose Allow. If you said no, turn Baoboo on in ${FILES_AND_FOLDERS}. If you started it from Terminal, turn on Terminal there.`;
}
