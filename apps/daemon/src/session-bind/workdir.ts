// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { userHome } from "../core/host-paths.js";
import path from "node:path";
import { realpathOrNearest } from "../mcp/files.js";
import { escapesUp } from "../core/paths.js";

export function isUnsafeWorkdir(workdir: string, home: string = userHome()): boolean {
  if (!workdir) return true;
  const wd = realpathOrNearest(path.resolve(workdir));
  const h = realpathOrNearest(path.resolve(home));
  if (wd === path.parse(wd).root) return true;
  if (wd === h) return true;
  const rel = path.relative(wd, h);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
}
