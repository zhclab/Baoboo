// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { outsideAnchorFolder, stateFolder } from "../core/host-paths.js";
import { assertTestStateFolder } from "../core/test-state-guard.js";
import path from "node:path";
import { bakedTestStateDir, testOnlyEnv } from "../core/buildflags.js";

export interface RosterAnchor {
  readonly name: string;
  read(): number | undefined;
  write(counter: number): void;
}

const parseMark = (s: string | undefined): number | undefined => {
  const n = Number(String(s ?? "").trim());
  return Number.isSafeInteger(n) && n >= 0 && String(s ?? "").trim() !== "" ? n : undefined;
};

export function fileAnchor(file: string, name = "file"): RosterAnchor {
  return {
    name,
    read() {
      try {
        return parseMark(fs.readFileSync(file, "utf8"));
      } catch {
        return undefined;
      }
    },
    write(counter) {
      try {
        const cur = this.read();
        if (cur !== undefined && cur >= counter) return;
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, `${counter}\n`, { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch {
      }
    },
  };
}

export { stateFolder };

let rootOverride: string | undefined;
export function relocateAnchorRootForTests(dir: string | undefined): void {
  rootOverride = dir ? path.resolve(dir) : undefined;
}

export function anchorRoot(
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): string | undefined {
  if (rootOverride) return rootOverride;
  const env = o.env ?? process.env;
  const injected = testOnlyEnv(env, "BAOBOO_TEST_STATE_DIR");
  if (injected) return path.resolve(injected);
  if (!o.home) assertTestStateFolder(process.env, explicitTestStateFolder(env));
  return outsideAnchorFolder({ ...o, env });
}

export function explicitTestStateFolder(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return (
    rootOverride || testOnlyEnv(env, "BAOBOO_TEST_STATE_DIR") || bakedTestStateDir() || undefined
  );
}

export function defaultAnchors(
  storeFile: string,
  id: string,
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): RosterAnchor[] {
  if (storeFile === ":memory:") return [];
  const out = [fileAnchor(path.join(path.dirname(storeFile), "roster.hwm"))];
  const root = anchorRoot(o);
  if (!root) return out;
  const name = id.toLowerCase().replace(/[^a-z0-9.-]/g, "_");
  out.push(fileAnchor(path.join(root, "roster-hwm", name), "state-folder"));
  return out;
}
