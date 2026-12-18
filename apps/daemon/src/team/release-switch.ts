// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const TEAM_FOR_RELEASE = false;

export const TEAM_NOT_AVAILABLE =
  "My team isn't here yet. It's coming in a later update, so there's nothing to set up for now.";

export const TEAM_OFF_CODE = "not_available";

export function gateTeamTools<T>(tools: T[], on: boolean = TEAM_FOR_RELEASE): T[] {
  return on ? tools : [];
}
