// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../../daemon/src/core/store.js";
import { OWNER_PIN_KEY } from "../../daemon/src/core/owner-pin.js";
import { readOwnerPin } from "../sidecar/owner-pin.js";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "owner-pin-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("readOwnerPin", () => {
  it("reads the pin in lower case and leaves the store as it was", () => {
    const dir = tmp();
    const s = new Store(path.join(dir, "store.db"));
    s.setKv(OWNER_PIN_KEY, "0193A5C2-7B1E-7000-8000-00000000A001");
    s.close();
    const before = fs.readFileSync(path.join(dir, "store.db"));
    expect(readOwnerPin(dir)).toBe("0193a5c2-7b1e-7000-8000-00000000a001");
    expect(fs.readFileSync(path.join(dir, "store.db")).equals(before)).toBe(true);
  });

  it("no store, or a store with no pin (or an emptied one), names nobody", () => {
    expect(readOwnerPin(path.join(tmp(), "none"))).toBeUndefined();
    const dir = tmp();
    const s = new Store(path.join(dir, "store.db"));
    expect(readOwnerPin(dir)).toBeUndefined();
    s.setKv(OWNER_PIN_KEY, "");
    s.close();
    expect(readOwnerPin(dir)).toBeUndefined();
  });
});
