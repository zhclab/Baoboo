// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HeldChain, pinRoots } from "../src/core/path-identity.js";
import { listFolderHooks, listPinnedProjectFolder } from "../src/tasks/list-folder.js";
import { onlyOn } from "./platform-skip.js";

let fixture: string | undefined;
afterEach(() => {
  listFolderHooks.nativeRead = undefined;
  listFolderHooks.beforeList = undefined;
  listFolderHooks.beforeRecheck = undefined;
  vi.restoreAllMocks();
  if (fixture) fs.rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

function setup() {
  listFolderHooks.nativeRead = async () => ({ kind: "missing" });
  fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "list-final-retry-")));
  const folder = path.join(fixture, "sub");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "report.txt"), "ordinary");
  return pinRoots([fixture])[0];
}

function refuseAt(when: "beforeList" | "beforeRecheck", remaining: number) {
  let validations = 0;
  let next = false;
  listFolderHooks[when] = () => {
    validations++;
    next = remaining-- > 0;
  };
  const actual = HeldChain.prototype.holds;
  vi.spyOn(HeldChain.prototype, "holds").mockImplementation(function (this: HeldChain) {
    if (!next) return actual.call(this);
    next = false;
    return false;
  });
  return () => validations;
}

it.skipIf(onlyOn(["darwin"], "the macOS held-folder final validation"))(
  "retries a final refusal with fresh rows and returns only the second result",
  async () => {
    const pin = setup();
    const attempts = refuseAt("beforeRecheck", 1);
    const readNames = vi.spyOn(fsp, "readdir");
    const r = await listPinnedProjectFolder(pin, "sub");
    expect(r.ok, r.ok ? undefined : r.why).toBe(true);
    expect(attempts()).toBe(2);
    expect(readNames).toHaveBeenCalledTimes(2);
    expect(r.ok && r.text).toContain("Folder sub: 1 entry");
    expect(r.ok && r.text && r.text.match(/report\.txt/g)).toHaveLength(1);
  },
);

it.skipIf(onlyOn(["darwin"], "the macOS held-folder final validation"))(
  "repeated final refusals stop without returning buffered rows",
  async () => {
    const pin = setup();
    const attempts = refuseAt("beforeRecheck", Infinity);
    const r = await listPinnedProjectFolder(pin, "sub");
    expect(attempts()).toBe(3);
    expect(r).toEqual({
      ok: false,
      why: "the project folder was moved or replaced while it was being listed, so it cannot be listed.",
    });
  },
);

it.skipIf(onlyOn(["darwin"], "the macOS held-folder final validation"))(
  "a refusal before enumeration returns immediately",
  async () => {
    const pin = setup();
    const attempts = refuseAt("beforeList", 1);
    const names = vi.spyOn(fsp, "readdir");
    const r = await listPinnedProjectFolder(pin, "sub");
    expect(attempts()).toBe(1);
    expect(r.ok).toBe(false);
    expect(names).not.toHaveBeenCalled();
  },
);
