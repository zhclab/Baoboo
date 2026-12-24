// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BAD_SIGNATURE_MESSAGE, fetchSigned } from "../src/core/release-sig.js";
import { failedText } from "../src/core/cli-error.js";
import { UPDATE_LIMITS } from "../src/core/read-capped.js";
import { updateCommand } from "../src/commands/update.js";
import { makeTestReleaseKey } from "./release-test-key.js";

const KEY = makeTestReleaseKey();
const LATEST = Buffer.from(JSON.stringify({ version: "99.0.0", sha256: "a".repeat(64) }));
const GOOD_SIG = KEY.sign("latest.json", LATEST);
type Sig = "lost" | "stall" | "good" | "wrong" | "oversized" | "oversized_said";
let plan: Sig[] = [];
let sigHits = 0;
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/dl/latest.json") return void res.end(LATEST);
    if (req.url !== "/dl/latest.json.sig") return void res.writeHead(404).end();
    const how = plan[Math.min(sigHits++, plan.length - 1)];
    if (how === "lost") {
      res.writeHead(200, { "content-length": String(GOOD_SIG.length) });
      res.write(GOOD_SIG.slice(0, 8), () => setTimeout(() => res.socket?.destroy(), 20));
    } else if (how === "stall") {
      res.writeHead(200, { "content-length": String(GOOD_SIG.length) });
      res.write(GOOD_SIG.slice(0, 8));
    } else if (how === "good") res.end(GOOD_SIG);
    else if (how === "wrong") res.end(KEY.sign("latest.json", Buffer.from("something else")));
    else if (how === "oversized_said") {
      res.writeHead(200, { "content-length": String(UPDATE_LIMITS.noteBytes + 1) });
      res.end("x".repeat(UPDATE_LIMITS.noteBytes + 1));
    } else {
      res.writeHead(200);
      res.end("x".repeat(UPDATE_LIMITS.noteBytes + 1));
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/dl`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  sigHits = 0;
});

const quick = { keys: [KEY.pub], retryWaitsMs: [1, 1], sleep: async () => undefined };
const failure = async (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => {
      throw new Error("accepted");
    },
    (e: unknown) => e,
  );

describe("the signature's body", () => {
  it("lost every time: tried again quietly, then the check-your-internet advice, never 'not signed'", async () => {
    plan = ["lost"];
    const e = await failure(fetchSigned(fetch, base, "latest.json", quick));
    expect(sigHits).toBe(3);
    const said = failedText("Could not check for a new version.", e);
    expect(said).toContain("Check your internet connection, then try again");
    expect(said).not.toContain("not signed");
  });

  it("stalled past the time limit every time: the same advice", async () => {
    plan = ["stall"];
    const e = await failure(fetchSigned(fetch, base, "latest.json", { ...quick, timeoutMs: 300 }));
    expect(sigHits).toBe(3);
    const said = failedText("Could not check for a new version.", e);
    expect(said).toContain("Check your internet connection, then try again");
    expect(said).not.toContain("not signed");
  });

  it("lost once, then whole: accepted", async () => {
    plan = ["lost", "good"];
    const b = await fetchSigned(fetch, base, "latest.json", quick);
    expect(b.equals(LATEST)).toBe(true);
    expect(sigHits).toBe(2);
  });

  it("baoboo update: the same, with the real quiet waits", async () => {
    plan = ["lost"];
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "op032-sig-"));
    const out: string[] = [];
    try {
      const code = await updateCommand({
        home,
        env: { BAOBOO_DL_BASE: base },
        release: false,
        checkOnly: true,
        releaseKeys: [KEY.pub],
        out: (l) => out.push(l),
      });
      expect(code).toBe(1);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
    expect(sigHits).toBe(3);
    expect(out.join("\n")).toContain("Check your internet connection, then try again");
    expect(out.join("\n")).not.toContain("not signed");
  }, 20_000);

  for (const how of ["wrong", "oversized", "oversized_said"] as const) {
    it(`a complete ${how} signature is refused as unsigned at once`, async () => {
      plan = [how];
      const e = await failure(fetchSigned(fetch, base, "latest.json", quick));
      expect(sigHits).toBe(1);
      expect((e as Error).message).toBe(BAD_SIGNATURE_MESSAGE("latest.json"));
    });
  }
});
