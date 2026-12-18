// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { BindingDispatcher } from "../src/session-bind/dispatcher.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const msg = (over: Record<string, unknown>) => ({
  v: 1,
  id: "m1",
  conversation_id: "c1",
  seq: 3,
  sender: { id: "a1", type: "human", display_name: "Cy", handle: "10009917" },
  type: "text",
  content: "old",
  metadata: {},
  attachments: [],
  mentions: [],
  mention_all: false,
  created_at: "2026-11-17T10:00:00.000Z",
  ...over,
});
const trigger = { id: "t9", seq: 9, sender: { id: "a1" } };
const given = {
  message_id: "m1",
  seq: 3,
  sender: { actor_id: "a1", type: "human", display_name: "Cy", baoboo_id: "1" },
  role: "friend",
  msg_type: "text",
  text: "old",
  created_at: "x",
};

type Disp = {
  contextWithEdits: (
    e: unknown,
    t: unknown,
    c: unknown,
    ty: string,
    floor?: number,
  ) => Array<Record<string, unknown>> | undefined;
};
function run(type: string, floor: number | undefined) {
  const d = mkdtempSync(join(tmpdir(), "edit-floor-"));
  dirs.push(d);
  const store = new Store(join(d, "s.db"));
  const disp = Object.create(BindingDispatcher.prototype) as unknown as Disp;
  Object.assign(disp, {
    o: { rt: { store } },
    bs: { getBinding: () => ({ nativeSessionId: "sess" }) },
    entries: new Map(),
  });
  const e = { wake: { conversation_id: "c1" } };
  store.upsertMessage(msg({}) as never);
  disp.contextWithEdits(e, trigger, [given], type, floor);
  store.upsertMessage(
    msg({ content: "SECRET-EDIT", edited_at: "2026-11-17T11:00:00.000Z" }) as never,
  );
  return (disp.contextWithEdits(e, trigger, [], type, floor) ?? []).map((c) => c.text);
}

describe("an edited line below a present reader's floor", () => {
  it("is not shown again in a group", () => expect(run("group", 5)).toEqual([]));
  it("is shown again when every reader may read it", () =>
    expect(run("group", 3)).toEqual(["SECRET-EDIT"]));
  it("is not shown again in a group when the server sent no floor", () =>
    expect(run("group", undefined)).toEqual([]));
  it("is shown again in a DM", () => expect(run("dm", undefined)).toEqual(["SECRET-EDIT"]));
});

describe("every caller hands the claim's floor on (review C)", () => {
  it("each contextWithEdits call in the dispatcher passes claim.context_floor_seq", () => {
    const src = readFileSync(new URL("../src/session-bind/dispatcher.ts", import.meta.url), "utf8");
    const calls: string[] = [];
    for (
      let at = src.indexOf("this.contextWithEdits(");
      at >= 0;
      at = src.indexOf("this.contextWithEdits(", at + 1)
    ) {
      let depth = 0;
      const open = src.indexOf("(", at);
      for (let k = open; k < src.length; k++) {
        if (src[k] === "(") depth++;
        else if (src[k] === ")" && --depth === 0) {
          calls.push(src.slice(open + 1, k));
          break;
        }
      }
    }
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) expect(c).toContain("claim.context_floor_seq");
  });
});
