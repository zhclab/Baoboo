// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pairCommand } from "../../src/commands/pair.js";

const a = JSON.parse(process.argv[2]!) as {
  home: string;
  server: string;
  token: string;
  end: "wait" | "kill";
};
const realNow = Date.now.bind(Date);
let ahead = 0;
Date.now = () => realNow() + ahead;
let offline = false;
await pairCommand({
  home: a.home,
  server: a.server,
  token: a.token,
  pollMs: 5,
  confirmOwner: async () => true,
  out: (l) => {
    if (l.includes("Waiting")) offline = true;
  },
  fetch: (async (url: string, init?: RequestInit) => {
    if (!offline) return fetch(url, init);
    if (a.end === "kill") process.kill(process.pid, "SIGKILL");
    ahead = 11 * 60_000;
    throw new TypeError("fetch failed (offline)");
  }) as typeof fetch,
}).then(
  () => process.exit(0),
  (e: { code?: string }) => process.exit(e.code === "pair_unconfirmed" ? 3 : 1),
);
