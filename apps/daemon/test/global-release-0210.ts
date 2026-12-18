// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import type { TestProject } from "vitest/node";
import {
  ensureRelease0210,
  release0210CacheRoot,
  type Release0210Build,
} from "./release-0210-build.js";

declare module "vitest" {
  export interface ProvidedContext {
    release0210: Release0210Build | undefined;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  if (process.env.BAOBOO_RELEASE_0210_TGZ) return project.provide("release0210", undefined);
  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
  project.provide(
    "release0210",
    await ensureRelease0210({ repoRoot, cacheRoot: release0210CacheRoot(repoRoot) }),
  );
}
