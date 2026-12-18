// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DEFAULT_CAPABILITIES } from "../core/realtime.js";
import { askRunConfined } from "../tasks/ask-claude.js";
import { CODEX_ASK_FOR_FRIENDS } from "../tasks/admission.js";
import { codexAskRunConfined } from "../tasks/codex-task.js";
import {
  ASK_ID_GATE_DEVICE_CAPABILITY,
  ASK_RULE_CODEX_DEVICE_CAPABILITY,
  ASK_RULE_DEVICE_CAPABILITY,
} from "./index.js";

export interface AskLaunchers {
  claude: () => boolean;
  codex: () => boolean;
  codexAsk?: () => boolean;
}
const LAUNCHERS: AskLaunchers = {
  claude: () => askRunConfined(),
  codex: () => codexAskRunConfined(),
  codexAsk: () => CODEX_ASK_FOR_FRIENDS,
};

export function engineHelloCapabilities(
  _env: NodeJS.ProcessEnv,
  launchers: AskLaunchers = LAUNCHERS,
): string[] | undefined {
  if (!launchers.claude()) return undefined;
  return [
    ...DEFAULT_CAPABILITIES,
    ASK_RULE_DEVICE_CAPABILITY,
    ASK_ID_GATE_DEVICE_CAPABILITY,
    ...(launchers.codexAsk?.() && launchers.codex() ? [ASK_RULE_CODEX_DEVICE_CAPABILITY] : []),
  ];
}
