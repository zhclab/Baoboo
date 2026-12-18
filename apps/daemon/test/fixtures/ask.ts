// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { terminalPairConfirm } from "../../src/commands/pair-confirm.js";
import { askPairToken } from "../../src/commands/pair.js";
import { realUninstallDeps, uninstallCommand } from "../../src/commands/uninstall.js";
import { ConfigStore } from "../../src/core/config.js";

if (process.env.READY_FILE) fs.writeFileSync(process.env.READY_FILE, "ready");
await new Promise((r) => setTimeout(r, Number(process.env.DELAY_MS ?? "800")));
const mode = process.argv[2];
if (mode === "yesno") {
  const confirm = terminalPairConfirm({}, { isTty: true, officialOnly: true, platform: "linux" });
  const yes = await confirm!({ display_name: "Alex Chen", handle: "48271160" });
  console.log(`RESULT connect=${yes}`);
} else if (mode === "yesno-busy") {
  const confirm = terminalPairConfirm({}, { isTty: true, officialOnly: true, platform: "linux" });
  const asked = confirm!({ display_name: "Alex Chen", handle: "48271160" });
  const until = Date.now() + 600;
  while (Date.now() < until);
  console.log(`RESULT connect=${await asked}`);
} else if (mode === "yesno-busy-timer") {
  const confirm = terminalPairConfirm({}, { isTty: true, officialOnly: true, platform: "linux" });
  const asked = confirm!({ display_name: "Alex Chen", handle: "48271160" });
  setTimeout(() => {
    const until = Date.now() + 600;
    while (Date.now() < until);
  }, 5);
  console.log(`RESULT connect=${await asked}`);
} else if (mode === "line") {
  const t = await askPairToken();
  console.log(`RESULT token=[${t ?? ""}]`);
} else if (mode === "uninstall") {
  const home = process.argv[3] as string;
  const userHome = process.argv[4] as string;
  new ConfigStore(home).upsertAgent(
    {
      handle: "11112222",
      actor_id: "01a",
      device_id: "d1",
      driver: "claude-code",
      wake: ["channel"],
      file_roots: [],
    },
    "http://127.0.0.1:9",
  );
  fs.mkdirSync(path.join(home, "agents", "d1"), { recursive: true });
  fs.writeFileSync(path.join(home, "agents", "d1", "device.key"), "KEY");
  await uninstallCommand({
    home,
    deleteKeys: true,
    env: {},
    deps: {
      ...realUninstallDeps(home),
      service: async () => "none" as const,
      stopPid: () => true,
      userHome,
    },
  });
  console.log(`RESULT kept=${fs.existsSync(path.join(home, "agents", "d1", "device.key"))}`);
}
process.exit(0);
