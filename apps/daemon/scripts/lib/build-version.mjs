// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function buildVersion({ repo, paths }) {
  const version = JSON.parse(
    fs.readFileSync(path.join(repo, "apps/daemon/package.json"), "utf8"),
  ).version;
  const git = (a) =>
    execFileSync("git", a, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  let commit = "unknown";
  try {
    if (fs.realpathSync(git(["rev-parse", "--show-toplevel"])) === fs.realpathSync(repo)) {
      commit = git(["rev-parse", "--short=10", "HEAD"]);
      if (git(["status", "--porcelain", "--untracked-files=all", "--", ...paths]))
        commit += "+dirty";
    }
  } catch {
  }
  return { version, commit };
}
