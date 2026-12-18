// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const FRIEND_NO_AUTO_MEMORY_ENV = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } as const;

export const FRIEND_NO_AUTO_MEMORY_SETTINGS = { autoMemoryEnabled: false } as const;

export function withoutAutoMemory(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = FRIEND_NO_AUTO_MEMORY_ENV.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  return env;
}
