// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  dlBase,
  dlBaseRefused,
  NO_BASE_MESSAGE_RELEASE,
  updateCommand,
} from "../src/commands/update.js";

const OFFICIAL = "https://official.example/dl/token";
const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((h) => fs.rmSync(h, { recursive: true, force: true })));
const homeWith = (saved?: string): string => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "release-address-"));
  homes.push(h);
  if (saved) fs.writeFileSync(path.join(h, "dl-base"), saved, { mode: 0o600 });
  return h;
};

describe("the release update address", () => {
  it("release: the environment and the saved file are ignored; only the baked address is used", () => {
    const h = homeWith("https://saved.example/dl/x");
    expect(dlBase({ BAOBOO_DL_BASE: "https://evil.example/x" }, h, true, OFFICIAL)).toBe(OFFICIAL);
    expect(dlBase({}, h, true, OFFICIAL)).toBe(OFFICIAL);
  });
  it("release without a baked address: no address at all, whatever is configured, and the message does not suggest setting one", async () => {
    const h = homeWith("https://saved.example/dl/x");
    expect(dlBase({ BAOBOO_DL_BASE: "https://evil.example/x" }, h, true, "")).toBeUndefined();
    expect(dlBaseRefused({ BAOBOO_DL_BASE: "https://evil.example/x" }, h, true, "")).toBe(false);
    expect(NO_BASE_MESSAGE_RELEASE).not.toMatch(/BAOBOO_DL_BASE/);
    const said: string[] = [];
    let asked = 0;
    const code = await updateCommand({
      env: { BAOBOO_DL_BASE: "https://evil.example/x" },
      home: h,
      checkOnly: true,
      out: (l) => void said.push(l),
      fetch: (async () => {
        asked++;
        throw new Error("no network");
      }) as never,
      release: true,
      bakedBase: "",
    });
    expect(code).toBe(1);
    expect(asked).toBe(0);
    expect(said.join("\n")).toBe(NO_BASE_MESSAGE_RELEASE);
  });
  it("release: a baked http address is refused (never used even if a build was made with one)", () => {
    expect(dlBase({}, undefined, true, "http://official.example/dl/x")).toBeUndefined();
  });
  it("development build: BAOBOO_DL_BASE, then the saved file, as before", () => {
    const h = homeWith("https://saved.example/dl/x");
    expect(dlBase({ BAOBOO_DL_BASE: "https://dev.example/x" }, h, false, OFFICIAL)).toBe(
      "https://dev.example/x",
    );
    expect(dlBase({}, h, false, OFFICIAL)).toBe("https://saved.example/dl/x");
  });
  it("pack-dist bakes the --base address into the CLI bundle", () => {
    const src = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/pack-dist.mjs"),
      "utf8",
    );
    expect(src).toMatch(/__BAOBOO_DL_BASE__: JSON\.stringify\(base \?\? ""\)/);
  });
});
