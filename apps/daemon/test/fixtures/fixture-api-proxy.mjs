// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global fetch, AbortSignal */
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";
const lookup = dns.lookup;
dns.lookup = function (host, ...args) {
  if (!["localhost", "127.0.0.1", "::1"].includes(host))
    throw new Error("fixture proxy DNS canary: only loopback is allowed");
  return lookup.call(this, host, ...args);
};
syncBuiltinESMExports();
const { main } = await import("../../src/cli.ts");
await main(["--version"]);
for (const url of ["https://fixture-proxy-canary.invalid", process.argv[2]]) {
  let failed = false;
  try {
    await fetch(url, { signal: AbortSignal.timeout(3000) });
  } catch {
    failed = true;
  }
  if (!failed) throw new Error("fixture unexpectedly received a response");
}
