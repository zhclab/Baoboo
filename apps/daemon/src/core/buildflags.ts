// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
declare const __BAOBOO_RELEASE__: boolean | undefined;

declare const __BAOBOO_DL_BASE__: string | undefined;
export const bakedDlBase = (): string =>
  typeof __BAOBOO_DL_BASE__ === "string" ? __BAOBOO_DL_BASE__ : "";

declare const __BAOBOO_TEST_STATE_DIR__: string | undefined;
export const bakedTestStateDir = (): string =>
  typeof __BAOBOO_TEST_STATE_DIR__ === "string" ? __BAOBOO_TEST_STATE_DIR__ : "";

declare const __BAOBOO_BUILT_AT__: string | undefined;
export const bakedBuiltAt = (): number | undefined => {
  if (typeof __BAOBOO_BUILT_AT__ !== "string") return undefined;
  const t = Date.parse(__BAOBOO_BUILT_AT__);
  return Number.isFinite(t) ? t : undefined;
};
export const SHIPPED_GRACE_MS = 14 * 24 * 3600_000;

export function shippedStillKnown(
  now: number,
  b: { builtAt: number | undefined; release: boolean },
): boolean {
  if (b.builtAt === undefined) return !b.release;
  return now - b.builtAt <= SHIPPED_GRACE_MS;
}

export function testForgetHost(
  env: NodeJS.ProcessEnv,
  release: boolean = isReleaseBuild(),
): string | undefined {
  const v = testOnlyEnv(env, "BAOBOO_TEST_FORGET_HOST", release);
  return v && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v : undefined;
}

export const isReleaseBuild = (): boolean =>
  typeof __BAOBOO_RELEASE__ !== "undefined" && __BAOBOO_RELEASE__ === true;

declare const __BAOBOO_TEST_ANY_SERVER__: boolean | undefined;

export const officialServerOnly = (release: boolean = isReleaseBuild()): boolean =>
  release &&
  !(typeof __BAOBOO_TEST_ANY_SERVER__ !== "undefined" && __BAOBOO_TEST_ANY_SERVER__ === true);

export const TEST_PAIR_ANSWER_ENV = "BAOBOO_TEST_PAIR_ANSWER";

export function testOnlyEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  release: boolean = isReleaseBuild(),
): string | undefined {
  return release ? undefined : env[name];
}

export function selfEntry(
  env: NodeJS.ProcessEnv,
  argv1: string | undefined = process.argv[1],
  release: boolean = isReleaseBuild(),
): string | undefined {
  return (release ? undefined : env.BAOBOO_ENTRY) || argv1 || undefined;
}

export const isCodeLoadingEnv = (name: string): boolean =>
  /^NODE_/.test(name) || name === "BAOBOO_ENTRY" || name === "BAOBOO_SQLITE_NATIVE";
