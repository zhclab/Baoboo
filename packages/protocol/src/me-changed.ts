// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const ME_CHANGED_EVENT = "me.changed" as const;
export const ME_CHANGED_WHAT = ["profile", "notifications", "agents", "notices"] as const;
export const MeChangedPayloadSchema = z.object({ what: z.enum(ME_CHANGED_WHAT) });
export type MeChangedPayload = z.infer<typeof MeChangedPayloadSchema>;
