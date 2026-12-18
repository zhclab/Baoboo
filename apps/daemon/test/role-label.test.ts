// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { roleLabel } from "../src/session-bind/types.js";
import { buildEnvelope } from "../src/session-bind/envelope.js";
import { askPrompt } from "../src/tasks/ask-claude.js";
import { sandboxPrompt } from "../src/tasks/sandbox-claude.js";
import { agyPrompt } from "../src/tasks/agy-task.js";

const base = {
  marker: "[m]",
  taskId: "t1",
  chatId: "c1",
  fromName: "Eli",
  fromBaobooId: "12345678",
  role: "friend" as const,
  flagged: false,
  text: "hi",
  context: [] as string[],
};
const header = (p: string) => p.split("\n").find((l) => l.startsWith("[Baoboo"))!;

describe("truthful role labels", () => {
  it("a group member admitted as such is a group_member; a friend stays a friend; the owner and AIs keep theirs", () => {
    expect(roleLabel("friend", "group_member")).toBe("group_member");
    expect(roleLabel("friend", "friend")).toBe("friend");
    expect(roleLabel("friend", "owner")).toBe("friend");
    expect(roleLabel("owner_account", "group_member")).toBe("owner_account");
    expect(roleLabel("friend_agent", "group_member")).toBe("friend_agent");
  });

  it("the session header says role=group_member for a member, role=admitted_person without a label", () => {
    const e = {
      nonce: "n".repeat(32),
      chatId: "c1",
      chatName: "Team",
      fromName: "Eli",
      fromBaobooId: "12345678",
      role: "friend" as const,
      mode: "collaborate" as const,
      flagged: false,
      text: "hi",
    };
    expect(buildEnvelope({ ...e, label: "group_member" }).split("\n")[0]).toContain(
      "· role=group_member · mode=collaborate]",
    );
    expect(buildEnvelope(e).split("\n")[0]).toContain("· role=admitted_person · mode=collaborate]");
  });

  it("the Ask, Sandbox and task prompts say role=group_member for a member", () => {
    expect(header(askPrompt({ ...base, label: "group_member" }))).toMatch(
      /· sender kind=group_member\]$/,
    );
    expect(header(askPrompt(base))).toMatch(/· sender kind=person\]$/);
    expect(header(sandboxPrompt({ ...base, label: "group_member" }))).toMatch(
      /· sender kind=group_member\]$/,
    );
    expect(
      header(
        agyPrompt({ ...base, level: "ask", label: "group_member" } as Parameters<
          typeof agyPrompt
        >[0]),
      ),
    ).toMatch(/· sender kind=group_member\]$/);
  });
});
