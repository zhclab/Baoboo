// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ChallengeResponseSchema,
  TokenResponseSchema,
  buildDeviceAuthPayload,
  type TokenResponse,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import { ApiError, DaemonOfflineError } from "./errors.js";
import type { ApiClient } from "./client.js";
import { sleep } from "../core/util.js";
import { registerOwnSecret } from "../core/own-secrets.js";

export interface TokenInfo {
  accessToken: string;
  expiresAt: number;
  actorId: string;
}

export interface TokenProvider {
  getToken(force?: boolean): Promise<TokenInfo>;
}

export class DeviceAuth implements TokenProvider {
  private cached: TokenInfo | undefined;
  private inflight: Promise<TokenInfo> | undefined;

  constructor(
    private readonly api: ApiClient,
    private readonly deviceId: string,
    private readonly key: DeviceKey,
    private readonly opts: { refreshMarginMs?: number; now?: () => number } = {},
  ) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : this.api.clock.now();
  }

  private margin(): number {
    return this.opts.refreshMarginMs ?? 90_000;
  }

  async getToken(force = false): Promise<TokenInfo> {
    if (!force && this.cached && this.cached.expiresAt - this.now() > this.margin())
      return this.cached;
    if (this.inflight) return this.inflight;
    this.inflight = this.fetchToken().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  invalidate(): void {
    this.cached = undefined;
  }

  private async fetchToken(): Promise<TokenInfo> {
    const ch = await this.api.request("POST", "/v1/agents/token/challenge", {
      auth: false,
      body: { v: 1, device_id: this.deviceId },
      schema: ChallengeResponseSchema,
      maxRetries: 0,
    });
    const signature = this.key.sign(
      buildDeviceAuthPayload({ device_id: this.deviceId, ...ch.data }),
    );
    const tok = await this.api.request("POST", "/v1/agents/token", {
      auth: false,
      body: { v: 1, device_id: this.deviceId, challenge_id: ch.data.challenge_id, signature },
      schema: TokenResponseSchema,
    });
    const info = toInfo(tok.data);
    this.cached = info;
    registerOwnSecret(info.accessToken);
    return info;
  }

  async waitForConfirmation(
    opts: {
      pollMs?: number;
      timeoutMs?: number;
      onWaiting?: () => void;
      onTrouble?: (inARow: number) => void;
    } = {},
  ): Promise<TokenInfo> {
    const pollMs = opts.pollMs ?? 3000;
    const deadline = this.now() + (opts.timeoutMs ?? 10 * 60_000);
    let trouble = 0;
    for (;;) {
      try {
        return await this.getToken(true);
      } catch (e) {
        const hiccup =
          e instanceof DaemonOfflineError || (e instanceof ApiError && e.status >= 500);
        if (hiccup) {
          trouble++;
          opts.onTrouble?.(trouble);
        } else if (e instanceof ApiError && e.code === "device_not_confirmed") trouble = 0;
        else throw e;
      }
      if (this.now() >= deadline)
        throw Object.assign(
          new ApiError({
            code: "device_not_confirmed",
            message: "timed out waiting for the owner to confirm this device",
            retryable: false,
            status: 0,
          }),
          { lastHiccup: trouble > 0 },
        );
      opts.onWaiting?.();
      await sleep(pollMs);
    }
  }
}

function toInfo(t: TokenResponse): TokenInfo {
  return { accessToken: t.access_token, expiresAt: Date.parse(t.expires_at), actorId: t.actor_id };
}
