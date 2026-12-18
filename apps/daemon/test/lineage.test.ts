// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionLineage, startedFrom } from "../src/team/lineage.js";
import { bringsOthersText } from "../src/team/taint.js";
import { TeamLink } from "../src/team/link.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});
const lineage = (now = { t: Date.parse("2026-11-16T10:00:00.000Z") }) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "lineage-"));
  const l = new SessionLineage(path.join(d, "x", "lineage.db"), { now: () => now.t });
  cleanups.push(() => {
    l.close();
    fs.rmSync(d, { recursive: true, force: true });
  });
  return { l, now, file: path.join(d, "x", "lineage.db") };
};
const rec = (sessionId: string, at: string) => ({ type: "user", sessionId, timestamp: at });

describe("the lineage record", () => {
  it("clean only when seen born; tainted for good; never seen is unknown", () => {
    const { l } = lineage();
    expect(l.state("s1", [])).toEqual({ clean: false, why: "history_unknown" });
    l.observe("s1", { transcriptExists: false });
    expect(l.state("s1", [rec("s1", "2026-11-16T10:00:05.000Z")])).toEqual({ clean: true });
    l.taint("s1", "others_text");
    l.observe("s1", { transcriptExists: false });
    expect(l.state("s1", [])).toEqual({ clean: false, why: "others_text" });
    l.observe("s2", { transcriptExists: true });
    expect(l.state("s2", [])).toEqual({ clean: false, why: "history_unknown" });
  });

  it("history older than the birth, or records of another session, are copied history", () => {
    const { l } = lineage();
    l.observe("s1", { transcriptExists: false });
    expect(l.state("s1", [rec("s1", "2026-11-15T00:00:00.000Z")])).toEqual({
      clean: false,
      why: "copied_history",
    });
    expect(l.state("s1", [rec("other", "2026-11-16T10:00:05.000Z")])).toEqual({
      clean: false,
      why: "copied_history",
    });
    expect(l.state("s1", null)).toEqual({ clean: false, why: "cannot_read" });
  });

  it("a fork inherits: of a clean parent it is clean (its parent's copied records allowed); of a tainted one, tainted, also later", () => {
    const { l } = lineage();
    l.observe("p", { transcriptExists: false });
    l.observe("f", { transcriptExists: false, from: "p" });
    expect(
      l.state("f", [rec("p", "2026-11-16T09:00:00.000Z"), rec("f", "2026-11-16T10:00:01.000Z")]),
    ).toEqual({ clean: true });
    l.taint("p", "others_text");
    expect(l.state("f", [])).toEqual({ clean: false, why: "others_text" });
    l.observe("g", { transcriptExists: false, from: "never-seen" });
    expect(l.state("g", [])).toEqual({ clean: false, why: "history_unknown" });
    l.observe("h", { transcriptExists: false, from: "unknown" });
    expect(l.state("h", [])).toEqual({ clean: false, why: "history_unknown" });
  });

  it("append-only; a missing or unopenable record answers tainted for everything", () => {
    const { l, file } = lineage();
    l.observe("s1", { transcriptExists: false });
    l.taint("s9", "others_text");
    const db = (l as unknown as { db: { exec(s: string): void } }).db;
    expect(() => db.exec("DELETE FROM born")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM taint")).toThrow(/append-only/);
    l.close();
    fs.rmSync(path.dirname(file), { recursive: true });
    const again = new SessionLineage(file);
    expect(again.state("s1", [])).toEqual({ clean: false, why: "history_unknown" });
    again.close();
    fs.writeFileSync(path.join(os.tmpdir(), `lineage-blocker-${process.pid}`), "x");
    const blocked = new SessionLineage(
      path.join(os.tmpdir(), `lineage-blocker-${process.pid}`, "lineage.db"),
    );
    expect(blocked.state("s1", [])).toEqual({ clean: false, why: "cannot_read" });
    fs.rmSync(path.join(os.tmpdir(), `lineage-blocker-${process.pid}`));
  });

  it("what a host was started from, by its own argv", () => {
    expect(startedFrom(["claude"])).toBeUndefined();
    expect(startedFrom(["claude", "--resume", "abc"])).toBeUndefined();
    expect(startedFrom(["claude", "--resume", "abc", "--fork-session"])).toBe("abc");
    expect(startedFrom(["claude", "--resume=abc", "--fork-session"])).toBe("abc");
    expect(startedFrom(["claude", "--fork-session"])).toBe("unknown");
    for (const f of ["--continue", "-c", "--from-pr", "--teleport"])
      expect(startedFrom(["claude", f])).toBe("unknown");
    expect(startedFrom(undefined)).toBe("unknown");
  });
});

describe("what a tool result brings into the session", () => {
  const who = { owner: "OWNER", self: "SELF" };
  const msg = (id: string) => ({ sender: { id } });
  it("im_get_messages: any message taints, the owner's and this AI's included; an empty pull does not", () => {
    expect(
      bringsOthersText("im_get_messages", { messages: [msg("owner"), msg("self")] }, who),
    ).toBe(true);
    expect(bringsOthersText("im_get_messages", { messages: [msg("owner"), msg("bob")] }, who)).toBe(
      true,
    );
    expect(bringsOthersText("im_get_messages", { messages: [] }, { self: "SELF" })).toBe(false);
    expect(
      bringsOthersText("im_get_messages", { messages: [msg("owner")] }, { self: "SELF" }),
    ).toBe(true);
    expect(bringsOthersText("im_get_messages", {}, who)).toBe(true);
  });
  it("every tool that reads from the server taints; only the tools that answer from this computer do not", () => {
    for (const t of [
      "im_download_file",
      "im_check_unread",
      "im_get_profile",
      "im_list_friend_requests",
      "im_get_group",
      "im_some_new_tool",
      "im_whoami",
      "im_send_message",
      "im_mark_handled",
      "im_react",
    ])
      expect(bringsOthersText(t, {}, who)).toBe(true);
    for (const t of ["im_team_handover", "im_team_result", "im_binding_status"])
      expect(bringsOthersText(t, {}, who)).toBe(false);
  });
});

describe("the tool process's registered link", () => {
  it("registers once, sends the secret with every request, registers again after the connection closes", async () => {
    const calls: Array<[string, unknown]> = [];
    let closeIt: (() => void) | undefined;
    let n = 0;
    const connect = (async () => {
      const id = ++n;
      return {
        ok: true,
        client: {
          version: "1",
          request: async (cmd: string, args: unknown) => {
            calls.push([cmd, args]);
            return cmd === "team_register" ? { ok: true, secret: `secret-${id}` } : { ok: true };
          },
          on: () => undefined,
          onClose: (f: () => void) => void (closeIt = f),
          close: () => undefined,
        },
      };
    }) as never;
    const link = new TeamLink("/nowhere", { connect, retryMs: 60_000 });
    cleanups.push(() => link.stop());
    expect(await link.request("team_handover", { to: "1", text: "x" }, 1000)).toEqual({ ok: true });
    expect(calls).toEqual([
      ["team_register", {}],
      ["team_handover", { to: "1", text: "x", secret: "secret-1" }],
    ]);
    closeIt!();
    await link.request("team_result", { task_id: "t" }, 1000);
    expect(calls.slice(2)).toEqual([
      ["team_register", {}],
      ["team_result", { task_id: "t", secret: "secret-2" }],
    ]);
  });

  it("no background program: a plain answer, nothing handed over", async () => {
    const link = new TeamLink("/nowhere", {
      connect: (async () => ({ ok: false, why: "none" })) as never,
      retryMs: 60_000,
    });
    cleanups.push(() => link.stop());
    expect(await link.request("team_handover", {}, 1000)).toMatchObject({
      ok: false,
      reason: "member_offline",
    });
  });
});
