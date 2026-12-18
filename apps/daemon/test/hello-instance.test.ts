// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { randomBytes } from "node:crypto";
import { HelloFrameSchema } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { maskOutgoingFrame, maskStrings } from "../src/api/outgoing.js";
import { PROCESS_INSTANCE } from "../src/core/process-instance.js";

const LOOKS_MADE_UP = [
  "4P0sxFM3OSestX-enBLqtA",
  "KRHW5W5e9VtC1-6jg-iNvg",
  "BW6sFQsU64h-_YxdsjJPbQ",
];
const SECRET = "password=hunter2hunter2";

const hello = (client: Record<string, unknown>) => ({
  t: "hello",
  v: 1,
  token: "tok",
  device_id: "0190f2a4-0000-7000-8000-000000000001",
  last_inbox_seq: 0,
  client: {
    name: "baoboo-daemon",
    version: "0.3.0",
    platform: "darwin",
    role: "engine",
    ...client,
  },
  capabilities: [],
});
const sentClient = (f: Record<string, unknown>) =>
  maskOutgoingFrame(f).client as Record<string, unknown>;

describe("the run id in the hello leaves this computer as it is", () => {
  it("an id the masker would hide as text is kept, and the server accepts the hello", () => {
    for (const id of LOOKS_MADE_UP) {
      expect(maskStrings(id)).not.toBe(id);
      const sent = maskOutgoingFrame(hello({ instance: id }));
      expect((sent.client as Record<string, unknown>).instance).toBe(id);
      expect(HelloFrameSchema.safeParse(sent).success).toBe(true);
    }
  });

  it("every id drawn the daemon's way is kept (2000 draws) and this process's own id too", () => {
    const lost: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const id = randomBytes(16).toString("base64url");
      if (sentClient(hello({ instance: id })).instance !== id) lost.push(id);
    }
    expect(lost).toEqual([]);
    expect(sentClient(hello({ instance: PROCESS_INSTANCE })).instance).toBe(PROCESS_INSTANCE);
  });

  it("an instance that is not an id's shape is masked like any text; the other client fields are still masked", () => {
    expect(sentClient(hello({ instance: SECRET })).instance).not.toBe(SECRET);
    const c = sentClient(hello({ instance: LOOKS_MADE_UP[0], platform: SECRET }));
    expect(c.platform).not.toBe(SECRET);
    expect(c.instance).toBe(LOOKS_MADE_UP[0]);
  });

  it("only the hello's client keeps it: the same field in another frame is masked", () => {
    const f = maskOutgoingFrame({ t: "ack", client: { instance: LOOKS_MADE_UP[0] } });
    expect((f.client as Record<string, unknown>).instance).not.toBe(LOOKS_MADE_UP[0]);
  });
});
