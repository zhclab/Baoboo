// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { relocatedHostStateFolders } from "../core/host-config.js";
import { hostContext } from "../core/host-paths.js";
import { isLoginFile } from "../session-bind/guard.js";
import { ASK_SECRET_PATH_RE } from "../session-bind/secret-files.js";
import { closedByIdentity, type VerifiedFile } from "../core/path-identity.js";
import { realpathOrNearest } from "./files.js";

export const OTHERS_FILE_REFUSED =
  "Not sent: this file is closed to the AI when it answers someone other than its owner (a protected place, or a key or sign-in file), so it was not sent. Answer in text, or choose another file in this chat's folder.";
export const OTHERS_FILE_UNKNOWN =
  "Not sent: this file could not be checked against what the AI may read for this chat, so it was not sent. Answer in text.";

export function othersFileRefusal(
  f: VerifiedFile,
  closed: readonly string[] | undefined,
  workspacesDir: string,
  whole?: { closed: readonly string[]; open: readonly string[] },
): string | undefined {
  if (!closed) return OTHERS_FILE_UNKNOWN;
  if (closedByIdentity(f, closed)) return OTHERS_FILE_REFUSED;
  if (whole && closedByIdentity(f, whole.closed) && !closedByIdentity(f, whole.open))
    return OTHERS_FILE_REFUSED;
  const file = f.path;
  const real = realpathOrNearest(file);
  if (ASK_SECRET_PATH_RE.test(real) || ASK_SECRET_PATH_RE.test(file)) return OTHERS_FILE_REFUSED;
  if (isLoginFile(real, hostContext().home, workspacesDir, relocatedHostStateFolders()))
    return OTHERS_FILE_REFUSED;
  return undefined;
}
