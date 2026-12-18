// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { HOST_FAILURES } from "@baoboo/protocol";
import {
  describeEnded,
  readEndedStatus,
  readLiveStatus,
  rememberLiveStatus,
} from "../src/status/local.js";
import { StatusReporter } from "../src/status/reporter.js";
import type { Store } from "../src/core/store.js";

const memStore = () => {
  const kv = new Map<string, string>();
  return {
    getKv: (k: string) => kv.get(k),
    setKv: (k: string, v: string) => void kv.set(k, v),
  } as unknown as Store;
};
const noSink = { send: async () => ({ ok: true }) } as never;

describe("(6H row 60): an ended request keeps its outcome for baoboo status", () => {
  it("an expiry stays readable, is not 'in progress', and says what to do", () => {
    const store = memStore();
    const r = new StatusReporter({
      wakeId: "w1",
      conversationId: "c1",
      sink: noSink,
      remember: rememberLiveStatus(store),
    } as never);
    r.set({ phase: "unreachable", reason: "host_session_open", detail: "x" });
    r.end();
    expect(Object.keys(readLiveStatus(store))).toEqual([]);
    const ended = readEndedStatus(store);
    expect(ended).toHaveLength(1);
    expect(describeEnded(ended[0]!)).toBe(
      "The request expired. Close the conversation in Codex, then ask again if you still need an answer.",
    );
  });
  it("a normal end leaves nothing, a failure says to check the chat", () => {
    const store = memStore();
    const mk = (id: string) =>
      new StatusReporter({
        wakeId: id,
        conversationId: "c",
        sink: noSink,
        remember: rememberLiveStatus(store),
      } as never);
    const a = mk("a");
    a.set({ phase: "working" });
    a.end();
    expect(readEndedStatus(store)).toEqual([]);
    const b = mk("b");
    b.set({ phase: "error", reason: "host_crashed" });
    b.end();
    expect(describeEnded(readEndedStatus(store)[0]!)).toBe(
      "Baoboo couldn't finish this request. If you can find it in the chat, check for a reply. Otherwise, run this on the AI's computer:\n  baoboo doctor",
    );
  });

  it("a recognised host failure keeps its own step after the neutral sentence", () => {
    const t = describeEnded({ phase: "error", reason: "host_missing" });
    expect(t).toContain("Baoboo couldn't finish this request.");
    expect(t).toContain(HOST_FAILURES.host_missing.ownerFix);
  });
});
