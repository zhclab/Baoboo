// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AgentRuntime } from "../../../src/mcp/runtime.js";

export interface WalletToolDeps {
  rt: AgentRuntime;
  resolveChat(chatId: string): Promise<string>;
}

export function walletTools(deps: WalletToolDeps): Record<string, never> {
  void deps;
  return {};
}
