// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { sessionClaudeEnv } from "../core/host-config.js";
import type { Store } from "../core/store.js";
import { BindStore } from "../session-bind/bind-store.js";
import { askEnv } from "../tasks/ask-claude.js";
import { claudeAuthProbe, loginState, type LoginState } from "../tasks/preflight/gates.js";

export const CLAUDE_LOGIN_STEP =
  "Sign in to Claude Code on your computer: open Terminal and run:\n  claude\nThen type /login.";

export function claudeLoginLine(state: LoginState | undefined): string | undefined {
  if (state === "env_credential")
    return `Friends can be answered only when Claude Code is signed in normally. It is signed in only through a setting in Terminal (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY), and friends' questions never get that setting, so it can't answer them; your own conversations still work. ${CLAUDE_LOGIN_STEP}`;
  if (state === "no_stored_login")
    return `Claude Code is not signed in, so it can't answer friends' questions. ${CLAUDE_LOGIN_STEP}`;
  return undefined;
}

export function realClaudeLogin(
  base: NodeJS.ProcessEnv,
  claudeBin: string,
  hostDir?: string,
): Promise<LoginState> {
  const env = sessionClaudeEnv(base, hostDir);
  return loginState(claudeAuthProbe(claudeBin), askEnv(env), env).catch(() => "unknown" as const);
}

export function sharedClaudeDir(store: Store): string | undefined {
  const b = new BindStore(store).getBinding();
  return b?.host === "claude-code" ? b.hostDir : undefined;
}
