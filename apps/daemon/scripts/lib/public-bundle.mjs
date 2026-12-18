// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { digest, pathDigest, validatedPolicy } from "../../../../tools/boundary/public-policy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "../../../..");
export const nonPublic = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "tools/boundary/non-public.json"), "utf8"),
);

export const publicStubsPlugin = {
  name: "public-stubs",
  setup(b) {
    const base = path.join(here, "public-stubs");
    const compact = nonPublic.version === undefined ? undefined : validatedPolicy(nonPublic);
    const byName =
      compact && new Map(fs.readdirSync(base).map((f) => [digest(f), path.join(base, f)]));
    const stubs = compact
      ? new Map(
          compact.modules.map(({ path: key, stub }) => {
            const file = byName.get(stub);
            if (!file) throw new Error("A public boundary substitute is missing");
            return [key, file];
          }),
        )
      : new Map(
          nonPublic.files.map((f) => [
            path.resolve(repoRoot, f),
            path.join(base, path.basename(f)),
          ]),
        );
    b.onResolve({ filter: /\.js$/ }, (a) => {
      if (!a.resolveDir || !a.path.startsWith(".")) return undefined;
      const real = path.resolve(a.resolveDir, a.path.replace(/\.js$/, ".ts"));
      const stub = stubs.get(compact ? pathDigest(repoRoot, real) : real);
      return stub ? { path: stub } : undefined;
    });
  },
};
