// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { testOnlyEnv } from "./buildflags.js";

export function ownUsePlatform(
  env: NodeJS.ProcessEnv = process.env,
  release?: boolean,
): NodeJS.Platform {
  const t = testOnlyEnv(env, "BAOBOO_TEST_OWN_USE_PLATFORM", release);
  return t === "darwin" || t === "win32" ? t : process.platform;
}
