// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST_RULES_DOMAIN, HostRulesStore } from "../src/session-bind/host-rules.js";
import { fetchHostRulesOnce } from "../src/core/host-rules-update.js";

const SERVER_NOW = new Date("2026-11-15T12:00:00.000Z");
const day = (n: number) => new Date(SERVER_NOW.getTime() + n * 86_400_000).toISOString();
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const der = publicKey.export({ format: "der", type: "spki" });
const PUB = der.subarray(der.length - 32).toString("base64");
const signed = (body: unknown) => {
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .sign(null, Buffer.from(HOST_RULES_DOMAIN + payload, "utf8"), privateKey)
    .toString("base64url");
  return JSON.stringify({ payload, sig });
};
const file = signed({
  format: "baoboo-host-rules/2",
  serial: 1,
  issued_at: day(0),
  expires_at: day(1),
  entries: [
    {
      platform: "linux",
      host: "claude-code",
      version: "2.1.350",
      rules: ["registry"],
      levels: ["codrive"],
    },
  ],
  remove: [],
});

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const run = async (localNow: Date, dateHeader: string | undefined) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "host-rules-"));
  dirs.push(home);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(localNow);
  const store = new HostRulesStore(home, { publicKeys: [PUB], platform: "linux" });
  const f = (async () =>
    new Response(file, {
      status: 200,
      headers: dateHeader ? { date: dateHeader } : {},
    })) as unknown as typeof fetch;
  return fetchHostRulesOnce({ home, server: () => "https://srv.example", fetch: f, store });
};

describe("the clock a signed rules file is judged against", () => {
  it("an old Date header never keeps an expired file valid (a clock 5 days fast still refuses)", async () => {
    const out = await run(
      new Date(SERVER_NOW.getTime() + 5 * 86_400_000),
      SERVER_NOW.toUTCString(),
    );
    expect(out.kind).toBe("refused");
  });
  it("a reply claiming an old date cannot widen: file expired on this clock stays refused", async () => {
    const old = new Date(SERVER_NOW.getTime() - 400 * 86_400_000).toUTCString();
    const out = await run(new Date(SERVER_NOW.getTime() + 2 * 86_400_000), old);
    expect(out.kind).toBe("refused");
  });
  it("a Date header later than this clock makes the check stricter: a valid file is still taken on a slow clock", async () => {
    expect(await run(new Date(SERVER_NOW.getTime() - 60_000), SERVER_NOW.toUTCString())).toEqual({
      kind: "applied",
      serial: 1,
    });
  });
  it("a Date header past the file's end refuses even when this clock says it is valid", async () => {
    const late = new Date(SERVER_NOW.getTime() + 3 * 86_400_000).toUTCString();
    const out = await run(SERVER_NOW, late);
    expect(out.kind).toBe("refused");
  });
  it("no usable Date header: this computer's clock, as before (a fast clock sees the file expired)", async () => {
    const out = await run(new Date(SERVER_NOW.getTime() + 5 * 86_400_000), undefined);
    expect(out.kind).toBe("refused");
    const bad = await run(new Date(SERVER_NOW.getTime() + 5 * 86_400_000), "not a date");
    expect(bad.kind).toBe("refused");
  });
  it("an injected clock still wins", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "host-rules-"));
    dirs.push(home);
    const store = new HostRulesStore(home, { publicKeys: [PUB], platform: "linux" });
    const f = (async () =>
      new Response(file, {
        status: 200,
        headers: { date: SERVER_NOW.toUTCString() },
      })) as unknown as typeof fetch;
    const out = await fetchHostRulesOnce({
      home,
      server: () => "https://srv.example",
      fetch: f,
      store,
      now: () => new Date(SERVER_NOW.getTime() + 5 * 86_400_000),
    });
    expect(out.kind).toBe("refused");
  });
});
