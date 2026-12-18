// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ReplaceOlderResult } from "./control.js";

export interface ReplaceDeps {
  loginItemInstalled(): boolean;
  stopBackground(): Promise<{ stopped: boolean; asked: boolean; service: string }>;
  stopOld(): Promise<"none" | "stopped" | "not_stopped">;
  migrate(): Promise<number>;
  installLoginItem(): Promise<number>;
}

export const REPLACE_SENTENCES = {
  switched: "Your AIs now run on this version of Baoboo.",
  nothing: "No older Baoboo is running your AIs.",
  notStopped:
    "An older Baoboo is still running. Quit it, or restart your Mac, then open Baoboo again.",
  failed: "Baoboo couldn't finish switching your AIs. Quit Baoboo and open it again.",
} as const;

export async function replaceOlderPrograms(d: ReplaceDeps): Promise<ReplaceOlderResult> {
  const hadItem = d.loginItemInstalled();
  const bg = await d.stopBackground().catch(() => undefined);
  if (bg?.service === "failed") return { result: "failed", message: REPLACE_SENTENCES.failed };
  const old = await d.stopOld().catch(() => "not_stopped" as const);
  if (old === "not_stopped")
    return { result: "not_stopped", message: REPLACE_SENTENCES.notStopped };
  if ((await d.migrate().catch(() => 1)) !== 0)
    return { result: "failed", message: REPLACE_SENTENCES.failed };
  if (hadItem && (await d.installLoginItem().catch(() => 1)) !== 0)
    return { result: "failed", message: REPLACE_SENTENCES.failed };
  return old === "none"
    ? { result: "nothing", message: REPLACE_SENTENCES.nothing }
    : { result: "switched", message: REPLACE_SENTENCES.switched };
}
