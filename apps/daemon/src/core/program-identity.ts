// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";

export function programIdentity(resolved: string): string | undefined {
  try {
    const real = fs.realpathSync(resolved);
    const st = fs.statSync(real);
    if (!st.isFile()) return undefined;
    return `${real}\0${st.dev}\0${st.ino}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}`;
  } catch {
    return undefined;
  }
}
