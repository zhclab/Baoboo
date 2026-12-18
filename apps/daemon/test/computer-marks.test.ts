// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPUTER_MARKS_MIN_VERSION,
  COMPUTER_MARKS_SCHEMA,
  MASK,
  MASKED_SECRETS_KEY,
  OWNER_DEVICE_ANSWER_SCHEMA,
  maskedSecretsCount,
} from "@baoboo/protocol";
import { ApiClient } from "../src/api/client.js";
import { maskOutgoing } from "../src/api/outgoing.js";
import { versionInfo } from "../src/version.js";
import { outgoingReply } from "../src/mcp/handlers.js";

const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const C1 = "0193a5c2-7b1e-7000-8000-0000000c0001";
const PATH = `/v1/conversations/${C1}/messages`;
type Out = { content?: string; metadata?: Record<string, unknown> };
const send = (body: Record<string, unknown>, o: Parameters<typeof maskOutgoing>[3] = {}) =>
  maskOutgoing("POST", PATH, { v: 1, type: "text", ...body }, o) as Out;

describe("masked_secrets is said by the computer only", () => {
  it("a secret this step hides: the message says how many, in metadata only this program writes", () => {
    const out = send({ content: `the token is ${TOKEN}` });
    expect(out.content).toContain(MASK);
    expect(out.metadata).toEqual({ schema: COMPUTER_MARKS_SCHEMA, [MASKED_SECRETS_KEY]: 1 });
  });
  it("the AI's own metadata keeps its schema and keys, with the count added", () => {
    const out = send({
      content: `the token is ${TOKEN}`,
      metadata: { schema: "acme/task@1", step: 2 },
    });
    expect(out.metadata).toEqual({ schema: "acme/task@1", step: 2, [MASKED_SECRETS_KEY]: 1 });
  });
  it("an AI that types the mark and sets masked_secrets itself: both leave as text, the count is removed", () => {
    const out = send({
      content: `nothing secret here ${MASK}`,
      metadata: { schema: "acme/task@1", [MASKED_SECRETS_KEY]: 3 },
    });
    expect(out.content).toBe(`nothing secret here ${MASK}`);
    expect(out.metadata).toEqual({ schema: "acme/task@1" });
    expect(maskedSecretsCount(out.metadata)).toBe(0);
  });
  it("an AI that uses the computer's own schemas: its metadata is dropped", () => {
    for (const md of [
      { schema: COMPUTER_MARKS_SCHEMA, [MASKED_SECRETS_KEY]: 1 },
      { schema: OWNER_DEVICE_ANSWER_SCHEMA, state: "allowed", device_name: "Mac", code: "123 456" },
    ])
      expect(send({ content: "Not allowed on your computer.", metadata: md }).metadata).toEqual({});
  });
  it("im_send_message masked first (outgoingReply): the count it hid travels as maskedBefore", () => {
    const notes: string[] = [];
    const text = `a ${TOKEN} and ${MASK}`;
    const content = outgoingReply(text, false, notes);
    expect(content).not.toBe(text);
    const out = send({ content }, { maskedBefore: 1 });
    expect(out.metadata).toEqual({ schema: COMPUTER_MARKS_SCHEMA, [MASKED_SECRETS_KEY]: 1 });
  });
  it("the owner's own text is sent as written and says nothing was hidden", () => {
    const out = send(
      { content: `my token ${TOKEN}`, metadata: { schema: "x@1", [MASKED_SECRETS_KEY]: 1 } },
      { ownersText: true },
    );
    expect(out.content).toContain(TOKEN);
    expect(out.metadata).toEqual({ schema: "x@1" });
  });
  it("an ordinary message with no metadata gets none", () => {
    expect(send({ content: "hello" }).metadata).toBeUndefined();
  });
  it("this program's own owner-device answer keeps its metadata (computerMarks)", () => {
    const md = {
      schema: OWNER_DEVICE_ANSWER_SCHEMA,
      state: "allowed",
      device_name: "Mac",
      code: "123 456",
    };
    expect(send({ content: "Done.", metadata: md }, { computerMarks: true }).metadata).toEqual(md);
  });
});

describe("the owner-device answer carries the computer's metadata", () => {
  const src = fs.readFileSync(
    path.join(import.meta.dirname, "..", "src", "session-bind", "dispatcher.ts"),
    "utf8",
  );
  const fn = src.slice(
    src.indexOf("private async ownerDeviceRequest("),
    src.indexOf("private ownerTurnInTime("),
  );
  it("allowed names the device and its code; declined says so; every answer is marked as written by this program", () => {
    const flat = fn.replace(/\s+/g, " ");
    expect(flat).toContain(
      'answer = { ...answer, state: "allowed", device_name: r.device.name, code: r.code };',
    );
    expect(flat).toContain('answer = { ...answer, state: "declined" };');
    expect(flat).toContain("metadata: answer,");
    expect(flat).toContain("computerMarks: true,");
  });
  it("the answer is attached to its own request with reply_to, and leaves this computer with it", () => {
    expect(fn.replace(/\s+/g, " ")).toContain("reply_to: trigger.id,");
    const out = maskOutgoing(
      "POST",
      PATH,
      {
        v: 1,
        type: "text",
        content: "Done.",
        reply_to: "0193a5c2-7b1e-7000-8000-00000000a001",
        metadata: { schema: OWNER_DEVICE_ANSWER_SCHEMA, state: "declined" },
      },
      { computerMarks: true },
    ) as { reply_to?: string };
    expect(out.reply_to).toBe("0193a5c2-7b1e-7000-8000-00000000a001");
  });
});

describe("the server keeps the marks only from this program at COMPUTER_MARKS_MIN_VERSION or later", () => {
  it("every request says which program and version sent it, and this version is new enough", async () => {
    const seen: (string | null)[] = [];
    const api = new ApiClient({
      baseUrl: "http://server.invalid",
      tokens: {
        getToken: async () => ({ accessToken: "t", expiresAt: Date.now() + 60_000 }),
      } as never,
      fetch: (async (_u: URL, init: RequestInit) => {
        seen.push(new Headers(init.headers).get("baoboo-client"));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });
    await api.request("POST", PATH, {
      body: {
        v: 1,
        type: "text",
        content: "Done.",
        metadata: { schema: OWNER_DEVICE_ANSWER_SCHEMA, state: "declined" },
      },
      computerMarks: true,
    });
    const version = versionInfo().version;
    expect(seen).toEqual([`baoboo-daemon/${version}`]);
    const [a = 0, b = 0, c = 0] = version.split(".").map((x) => Number.parseInt(x, 10));
    const [x = 0, y = 0, z = 0] = COMPUTER_MARKS_MIN_VERSION.split(".").map((v) =>
      Number.parseInt(v, 10),
    );
    expect(a * 1e6 + b * 1e3 + c).toBeGreaterThanOrEqual(x * 1e6 + y * 1e3 + z);
  });
});
