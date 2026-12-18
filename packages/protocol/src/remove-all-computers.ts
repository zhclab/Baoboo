// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { requestObject, responseObject } from "./common.js";
import { z } from "zod";

export const REMOVE_ALL_COMPUTERS_PATH = "/v1/me/computers/remove-all";
export const RemoveAllComputersRequestSchema = requestObject({});
export type RemoveAllComputersRequest = z.infer<typeof RemoveAllComputersRequestSchema>;
export const RemoveAllComputersResponseSchema = responseObject({
  computers_removed: z.int().min(0),
  computers_failed: z.int().min(1).optional(),
});
export type RemoveAllComputersResponse = z.infer<typeof RemoveAllComputersResponseSchema>;
