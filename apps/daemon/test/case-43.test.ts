// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DELIVERIES } from "@baoboo/protocol";
import { DELIVERY_OUTCOMES, toWireDelivery } from "../src/session-bind/types.js";
import {
  CLAUDE_LOCAL_SETTINGS,
  REPLY_TOOL_RULES,
  removeReplyRules,
  writeReplyRules,
} from "../src/session-bind/effects.js";
import { expectEvery } from "./every.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
  dirs.push(d);
  return d;
};
const read = (w: string) =>
  JSON.parse(fs.readFileSync(path.join(w, CLAUDE_LOCAL_SETTINGS), "utf8"));

describe("reply rules", () => {
  it("allows exactly the reply and read-only Baoboo tools; nothing for edits, shell or other servers", () => {
    expectEvery(REPLY_TOOL_RULES, (r) => r.startsWith("mcp__baoboo__im_"), "reply tool rules");
    expect(REPLY_TOOL_RULES).toContain("mcp__baoboo__im_send_message");
    for (const bad of [
      "send_file",
      "approve_friend",
      "create_group",
      "invite",
      "send_friend_request",
      "schedule",
      "wallet",
      "moment",
    ])
      expect(REPLY_TOOL_RULES.some((r) => r.includes(bad))).toBe(false);
  });
  it("creates the file, then removes it (and the folder it made) on unbind", () => {
    const w = tmp();
    const r = writeReplyRules(w, "claude-code")!;
    expect(r.createdFile).toBe(true);
    expect(read(w).permissions.allow).toEqual([...REPLY_TOOL_RULES]);
    removeReplyRules(r);
    expect(fs.existsSync(path.join(w, ".claude"))).toBe(false);
  });
  it("merges into the owner's own settings and removes only what it added", () => {
    const w = tmp();
    fs.mkdirSync(path.join(w, ".claude"));
    fs.writeFileSync(
      path.join(w, CLAUDE_LOCAL_SETTINGS),
      JSON.stringify({
        model: "haiku",
        permissions: { allow: ["Bash(ls:*)", "mcp__baoboo__im_whoami"], deny: ["Read(.env)"] },
      }),
    );
    const r = writeReplyRules(w, "claude-code")!;
    expect(r.createdFile).toBe(false);
    expect(r.rules).not.toContain("mcp__baoboo__im_whoami");
    const doc = read(w);
    expect(doc.model).toBe("haiku");
    expect(doc.permissions.deny).toEqual(["Read(.env)"]);
    expect(doc.permissions.allow).toContain("Bash(ls:*)");
    removeReplyRules(r);
    expect(read(w)).toEqual({
      model: "haiku",
      permissions: { allow: ["Bash(ls:*)", "mcp__baoboo__im_whoami"], deny: ["Read(.env)"] },
    });
  });
  it("never overwrites a settings file it cannot read; Codex gets nothing", () => {
    const w = tmp();
    fs.mkdirSync(path.join(w, ".claude"));
    fs.writeFileSync(path.join(w, CLAUDE_LOCAL_SETTINGS), "{ not json");
    expect(writeReplyRules(w, "claude-code")).toBeUndefined();
    expect(fs.readFileSync(path.join(w, CLAUDE_LOCAL_SETTINGS), "utf8")).toBe("{ not json");
    expect(writeReplyRules(tmp(), "codex")).toBeUndefined();
  });
  it("is idempotent", () => {
    const w = tmp();
    writeReplyRules(w, "claude-code");
    const again = writeReplyRules(w, "claude-code")!;
    expect(again.rules).toEqual([]);
    expect(read(w).permissions.allow).toEqual([...REPLY_TOOL_RULES]);
  });
});

describe("done reports", () => {
  it("every local delivery outcome maps to a wire delivery the web has a label for (no unlabeled or null delivery on a bound wake)", () => {
    for (const d of DELIVERY_OUTCOMES) expect(DELIVERIES).toContain(toWireDelivery(d));
  });
});
