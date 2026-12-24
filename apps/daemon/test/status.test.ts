// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { NOT_SET_UP, statusCommand } from "../src/commands/status.js";
import type { ServiceDeps } from "../src/commands/service.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

it("nothing set up: the first line is the next step, `baoboo setup`; no `baoboo pair <token>`", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-status-"));
  dirs.push(root);
  const home = path.join(root, ".baoboo");
  const userHome = path.join(root, "user");
  fs.mkdirSync(userHome, { recursive: true });
  const none = async () => ({ code: 1, out: "" });
  const service: ServiceDeps = {
    platform: "linux",
    userHome,
    uid: 501,
    launchctl: none,
    systemctl: none,
    loginctl: none,
    env: { XDG_CONFIG_HOME: path.join(userHome, ".config") },
  };
  const lines: string[] = [];
  await statusCommand({ home, out: (l) => lines.push(l), service, env: {}, userHome });
  expect(lines[0]).toBe(NOT_SET_UP);
  expect(NOT_SET_UP).toBe(
    "Baoboo isn't set up on this computer yet. To set it up, run:\n  baoboo setup",
  );
  const text = lines.join("\n");
  expect(text).not.toMatch(/baoboo pair/);
  expect(text).not.toMatch(/Not (paired|connected)/);
  expect(text).not.toMatch(/\b(daemon|roster|wake|bind)\b/i);
});
