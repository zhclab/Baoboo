// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { BindingDispatcher } from "../src/session-bind/dispatcher.js";
import { buildEnvelope } from "../src/session-bind/envelope.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const msg = (over: Record<string, unknown>) => ({
  v: 1,
  id: "m1",
  conversation_id: "c1",
  seq: 1,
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

function setup() {
  const d = mkdtempSync(join(tmpdir(), "erf22b-"));
  dirs.push(d);
  const store = new Store(join(d, "s.db"));
  const disp = Object.create(BindingDispatcher.prototype) as unknown as {
    contextWithEdits: (
      e: unknown,
      t: unknown,
      c: unknown,
      ty: string,
    ) => Array<Record<string, unknown>> | undefined;
  };
  Object.assign(disp, {
    o: { rt: { store } },
    bs: { getBinding: () => ({ nativeSessionId: "sess" }) },
    entries: new Map(),
  });
  const e = { wake: { conversation_id: "c1" } };
  return { store, disp, e };
}

describe("bound session: edited since it was given the message", () => {
  it("shows the edit again once, only for a message it was given", () => {
    const { store, disp, e } = setup();
    store.upsertMessage(msg({}) as never);
    store.upsertMessage(msg({ id: "m2", seq: 2, content: "never given" }) as never);
    const claimLine = {
      message_id: "m1",
      seq: 1,
      sender: { actor_id: "a1", type: "human", display_name: "Cy", baoboo_id: "10009917" },
      role: "friend",
      msg_type: "text",
      text: "old",
      created_at: "x",
    };
    expect(disp.contextWithEdits(e, trigger, [claimLine], "group")).toHaveLength(1);
    store.upsertMessage(msg({ content: "new", edited_at: "2026-11-17T11:00:00.000Z" }) as never);
    store.upsertMessage(
      msg({
        id: "m2",
        seq: 2,
        content: "edited too",
        edited_at: "2026-11-17T11:00:00.000Z",
      }) as never,
    );
    const out = disp.contextWithEdits(e, trigger, [], "dm")!;
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ message_id: "m1", text: "new", reread: true });
    expect(disp.contextWithEdits(e, trigger, [], "dm") ?? []).toHaveLength(0);
  });
  it("a recalled message is not shown again", () => {
    const { store, disp, e } = setup();
    store.upsertMessage(msg({}) as never);
    disp.contextWithEdits(
      e,
      trigger,
      [
        {
          message_id: "m1",
          seq: 1,
          sender: { actor_id: "a1", type: "human", display_name: "Cy", baoboo_id: "1" },
          role: "friend",
          msg_type: "text",
          text: "old",
          created_at: "x",
        },
      ],
      "group",
    );
    store.upsertMessage(
      msg({
        content: "new",
        edited_at: "2026-11-17T11:00:00.000Z",
        revoked_at: "2026-11-17T12:00:00.000Z",
      }) as never,
    );
    const out = disp.contextWithEdits(e, trigger, [], "group") ?? [];
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ message_id: "m1", retracted: true });
    expect(JSON.stringify(out)).not.toContain("old");
    expect(JSON.stringify(out)).not.toContain("new");
    expect(disp.contextWithEdits(e, trigger, [], "group") ?? []).toHaveLength(0);
  });
  it("the envelope says it was edited since the session read it", () => {
    const t = buildEnvelope({
      nonce: "n1",
      chatId: "c1",
      chatName: "G",
      fromName: "Bob",
      fromBaobooId: "10306254",
      role: "friend",
      mode: "collaborate",
      flagged: false,
      text: "hi",
      context: [
        {
          message_id: "m1",
          seq: 1,
          sender: { actor_id: "a1", type: "human", display_name: "Cy", baoboo_id: "10009917" },
          role: "friend",
          msg_type: "text",
          text: "new",
          created_at: "x",
          edited_at: "y",
          reread: true,
        },
      ],
    } as never);
    expect(t).toContain("[earlier, edited since you read it] ");
    expect(t).toContain("new");
  });
});

describe("the server cannot set `reread`", () => {
  it("the claim schema drops a `reread` flag from the wire", async () => {
    const { ContextMessageSchema } = await import("@baoboo/protocol");
    const p = ContextMessageSchema.parse({
      message_id: "0193a5c2-7b1e-7000-8000-000000000001",
      seq: 1,
      sender: {
        actor_id: "0193a5c2-7b1e-7000-8000-00000000d001",
        type: "human",
        display_name: "Dave",
        baoboo_id: "55512345",
      },
      role: "group_member",
      msg_type: "text",
      text: "x",
      created_at: "2026-11-10T00:00:00.000Z",
      reread: true,
    });
    expect("reread" in p).toBe(false);
  });
  it("a server line carrying reread:true is treated as an ordinary line (no filter is skipped)", () => {
    const { disp, e } = setup();
    Object.assign(disp, { groupContext: (_e: unknown, _t: unknown, c: unknown) => c });
    const out = disp.contextWithEdits(
      e,
      trigger,
      [
        {
          message_id: "m5",
          seq: 5,
          sender: { actor_id: "a2", type: "human", display_name: "Dee", baoboo_id: "1" },
          role: "group_member",
          msg_type: "text",
          text: "hi",
          created_at: "x",
          reread: true,
        },
      ],
      "group",
    )!;
    expect(out[0]!.reread).toBe(false);
  });
});
