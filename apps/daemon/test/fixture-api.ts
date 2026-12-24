// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ConfigStore } from "../src/core/config.js";

export const REFUSING_TEST_API = "http://127.0.0.1:1";

export function fixtureApi(home: string): string {
  try {
    const url = new URL(new ConfigStore(home).load().server);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "127.0.0.1" || url.hostname === "[::1]") &&
      !url.username &&
      !url.password
    )
      return url.href.replace(/\/$/, "");
  } catch {
  }
  return REFUSING_TEST_API;
}

export function fixtureApiEnv(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...env, BAOBOO_SERVER: fixtureApi(home) };
}
