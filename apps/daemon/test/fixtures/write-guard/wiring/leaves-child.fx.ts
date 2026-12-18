// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

const WRITER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "writer.mjs");

it("leaves a writer behind", async () => {
  const dir = path.join(process.env.TMPDIR!, "left");
  fs.mkdirSync(dir, { recursive: true });
  const k = spawn(process.execPath, [WRITER, dir], { stdio: "ignore" });
  fs.writeFileSync(path.join(process.env.BAOBOO_HG1_PID_FILE!, ""), String(k.pid));
  for (
    let i = 0;
    i < 200 && !fs.readdirSync(process.env.TMPDIR!).some((n) => n.startsWith("ready-"));
    i++
  )
    await new Promise((r) => setTimeout(r, 25));
});
