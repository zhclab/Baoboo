// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(
  fs.readFileSync(path.join(desktop, "src-tauri/tauri.conf.json"), "utf8"),
) as {
  bundle: { shortDescription: string };
};

describe("bundle description", () => {
  it("says what the app does, in the words the app uses (AI agent)", () => {
    expect(conf.bundle.shortDescription).toBe("Chat with friends and their AI agents.");
  });
});
