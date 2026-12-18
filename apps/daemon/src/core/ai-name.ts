// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MeResponseSchema } from "@baoboo/protocol";
import { buildAgentContext } from "./agent-context.js";
import type { AgentConfig } from "./config.js";

export async function aiNameInBaoboo(
  home: string,
  agent: AgentConfig,
  o: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<string | undefined> {
  let ctx: ReturnType<typeof buildAgentContext> | undefined;
  try {
    ctx = buildAgentContext(home, agent, {
      logName: "share-name",
      stderr: false,
      env: o.env,
      ...(o.fetch ? { fetch: o.fetch } : {}),
    });
    const c = ctx;
    const me = await Promise.race([
      c.api.request("GET", "/v1/me", { schema: MeResponseSchema, maxRetries: 0 }),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), o.timeoutMs ?? 4000).unref()),
    ]);
    const name = me?.data.actor.display_name?.trim();
    return name || undefined;
  } catch {
    return undefined;
  } finally {
    ctx?.close();
  }
}
