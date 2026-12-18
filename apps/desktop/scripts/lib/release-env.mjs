// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { updaterPubkeyProblem } from "./tauri-config.mjs";

const has = (env, k) => typeof env[k] === "string" && env[k].length > 0;

export function releasePlan(env, { allowAdhoc = false, confPath } = {}) {
  const errors = [];
  const warnings = [];
  const updateKey =
    has(env, "TAURI_SIGNING_PRIVATE_KEY") || has(env, "TAURI_SIGNING_PRIVATE_KEY_PATH");
  if (!updateKey)
    errors.push(
      "TAURI_SIGNING_PRIVATE_KEY (or _PATH) is not set: the update archive cannot be signed",
    );
  if (!has(env, "BAOBOO_UPDATER_PUBKEY"))
    errors.push(
      "BAOBOO_UPDATER_PUBKEY (the public update key) is not set: installed apps could not verify updates",
    );
  else {
    const p = updaterPubkeyProblem(env.BAOBOO_UPDATER_PUBKEY, { confPath });
    if (p) errors.push(p);
  }

  const identity = has(env, "APPLE_SIGNING_IDENTITY") && env.APPLE_SIGNING_IDENTITY !== "-";
  const appleId = has(env, "APPLE_ID") && has(env, "APPLE_PASSWORD") && has(env, "APPLE_TEAM_ID");
  const apiKey =
    has(env, "APPLE_API_KEY") && has(env, "APPLE_API_ISSUER") && has(env, "APPLE_API_KEY_PATH");
  const notarize = identity && (appleId || apiKey);
  if (!identity) {
    (allowAdhoc ? warnings : errors).push(
      "APPLE_SIGNING_IDENTITY is not set: the build would be ad-hoc signed and Gatekeeper refuses downloaded copies" +
        (allowAdhoc
          ? " (continuing: --allow-adhoc)"
          : " (use --allow-adhoc for a private-beta build)"),
    );
  } else if (!notarize) {
    (allowAdhoc ? warnings : errors).push(
      "notarisation credentials are missing (APPLE_ID + APPLE_PASSWORD + APPLE_TEAM_ID, or APPLE_API_KEY + APPLE_API_ISSUER + APPLE_API_KEY_PATH)",
    );
  }
  return {
    errors,
    warnings,
    signing: identity ? "developer-id" : "adhoc",
    notarize,
    updateKey,
  };
}
