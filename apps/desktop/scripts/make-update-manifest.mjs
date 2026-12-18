// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR, bundleDir } from "./lib/paths.mjs";
import { manifestProblems, stageRelease } from "./lib/update-manifest.mjs";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? undefined : process.argv[i + 1];
};

const check = arg("check");
if (check) {
  const problems = manifestProblems(JSON.parse(fs.readFileSync(check, "utf8")));
  console.log(problems.length ? `INVALID:\n- ${problems.join("\n- ")}` : "manifest ok");
  process.exit(problems.length ? 1 : 0);
}

const version = arg("version");
if (!version) {
  console.error("usage: make-update-manifest.mjs --version X.Y.Z [--bundle ...] [--out ...]");
  process.exit(2);
}
const r = stageRelease({
  version,
  bundleDir: path.resolve(arg("bundle") ?? bundleDir(true)),
  out: path.resolve(DESKTOP_DIR, arg("out") ?? "dist/release"),
});
console.log(`staged ${r.dir}\n  ${r.staged.join("\n  ")}`);
console.log(
  "No update feed (latest.json): it comes only from the release build, after it has checked that the app is notarised.",
);
