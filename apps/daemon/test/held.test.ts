// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/core/store.js";
import { BindStore } from "../src/session-bind/bind-store.js";

const CHAT = "0193a5c2-7b1e-7000-8000-0000000c0001";
const OTHER = "0193a5c2-7b1e-7000-8000-0000000c0002";
const MARKS = ["MARK-TEXT", "MARK-NAME", "MARK-FILE", "MARK-WHO", "MARK-SHA"];

let dir: string;
let store: Store;
let bs: BindStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "erase2-"));
  store = new Store(path.join(dir, "store.db"));
  bs = new BindStore(store);
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function hold(id: string, chat = CHAT, state?: "asked" | "allowed"): void {
  bs.addHeld({
    id,
    wake_id: `wake-${id}`,
    chat_id: chat,
    conversation_id: chat,
    kind: "secret",
    text: `MARK-TEXT ${id}`,
    file_path: `/work/MARK-FILE-${id}.txt`,
    reply_to: null,
    detail: `An answer for MARK-NAME ${id}`,
    mentions: ["MARK-WHO"],
    content_sha: "MARK-SHA",
  });
  if (state) bs.updateHeld(id, { state, request_id: `req-${id}` });
}
const rows = (table: string): string =>
  JSON.stringify(store.db.prepare(`SELECT * FROM ${table}`).all());
const onDisk = (): string =>
  ["store.db", "store.db-wal"]
    .map((f) => path.join(dir, f))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, "latin1"))
    .join("");
const found = (where: string): string[] => MARKS.filter((m) => where.includes(m));

const ends: Array<[string, "asked" | "allowed" | undefined, () => void]> = [
  ["refused or expired", "asked", () => void bs.transitionHeld("h1", ["asked"], "denied")],
  ["sent", "allowed", () => bs.updateHeld("h1", { state: "sent" })],
  ["given up", undefined, () => bs.updateHeld("h1", { state: "denied" })],
  ["ended by stop sharing", "asked", () => bs.denyOpenHeld()],
  ["from an earlier share", undefined, () => void bs.denyHeldBefore("2999-01-01T00:00:00.000Z")],
  ["its run was cancelled", "asked", () => bs.dropHeldForWake("wake-h1")],
];

describe("a held reply that ended", () => {
  it.each(ends)("%s: keeps no text and no names", (_name, state, end) => {
    hold("h1", CHAT, state);
    expect(found(rows("bind_held"))).toEqual(MARKS);
    end();
    expect(found(rows("bind_held"))).toEqual([]);
    expect(found(onDisk())).toEqual([]);
    expect(bs.allHeld()).toHaveLength(1);
  });

  it("an open one keeps what the owner is asked about", () => {
    hold("h1", CHAT, "asked");
    expect(bs.allHeld()[0]).toMatchObject({ text: "MARK-TEXT h1", mentions: ["MARK-WHO"] });
  });
});

describe("dropping the chat", () => {
  it("removes its held rows, keeps the other chats', and still closes its open card", () => {
    hold("h1", CHAT, "asked");
    hold("h2", CHAT);
    hold("h3", OTHER);
    store.dropConversation(CHAT);
    expect(bs.allHeld().map((h) => h.id)).toEqual(["h3"]);
    expect(rows("bind_held")).not.toContain("h1");
    expect(onDisk()).not.toContain("MARK-TEXT h1");
    expect(bs.orphanCards()).toEqual(["req-h1"]);
    bs.orphanCardClosed("req-h1");
    expect(bs.orphanCards()).toEqual([]);
  });

  it("works on a store that never held anything", () => {
    const bare = new Store(":memory:");
    expect(() => bare.dropConversation(CHAT)).not.toThrow();
    bare.close();
  });
});

describe("a relayed message that was dealt with", () => {
  it.each(["written", "failed", "abandoned"] as const)("%s: keeps no text", (to) => {
    bs.relayPut("r1", "sess", "MARK-TEXT relayed");
    if (to === "abandoned") expect(bs.relayAbandon("r1")).toBe(true);
    else {
      expect(bs.relayClaim("r1")).toBe(true);
      bs.relayMark("r1", to);
    }
    expect(rows("bind_relay")).not.toContain("MARK-TEXT");
    expect(onDisk()).not.toContain("MARK-TEXT");
    expect(bs.relayState("r1")?.state).toBe(to);
    if (to === "written") expect(bs.relayWriterFor("sess", "MARK-TEXT relayed")).toBe(process.pid);
    expect(rows("bind_relay")).toContain("sess");
  });
});
