// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import { inject } from "vitest";
import { reportNotMeasured } from "./realhost.js";
import type { Release0210Build } from "./release-0210-build.js";

export const RELEASE_0210_SHA256 =
  "b0b2156d7bae3f5a50fc2d3a39fdaa53ce971a7a59072f2cbf911565cf7ef967";

export function release0210Candidates(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.BAOBOO_RELEASE_0210_TGZ].filter((p): p is string => !!p);
}

export function release0210Tgz(
  env: NodeJS.ProcessEnv = process.env,
  built: Release0210Build | undefined = inject("release0210"),
): string {
  const named = release0210Candidates(env)[0];
  if (named) {
    if (!fs.existsSync(named))
      throw new Error(`BAOBOO_RELEASE_0210_TGZ names ${named}, which does not exist`);
    const sum = crypto.createHash("sha256").update(fs.readFileSync(named)).digest("hex");
    if (sum !== RELEASE_0210_SHA256)
      throw new Error(`${named} is not the released 0.2.10 tarball (sha256 ${sum})`);
    return named;
  }
  if (built?.ok) return built.tgz;
  const why = `the 0.2.10 fixture could not be built: ${built?.reason ?? "its setup step did not run"}`;
  reportNotMeasured("release-0.2.10", why);
  throw new Error(`NOT MEASURED: ${why}`);
}
