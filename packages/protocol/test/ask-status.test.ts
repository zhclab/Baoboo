// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DELIVERY_LIMITS } from "../src/delivery/limits.js";
import { ASK_EVERYONE_NOTE } from "../src/session/everyone-note.js";
import { describe, expect, it } from "vitest";
import type { AskDecision, AskReason } from "../src/ask/decide.js";
import { ASK_HINTS } from "../src/ask/decide.js";
import {
  ASK_TEXT,
  REFUSED_LINE_TEXTS,
  NOTE_ACTIONS,
  PUBLIC_ASK_REASONS,
  QUEUE_SECONDS,
  WHO_CAN_ASK,
  actionFor,
  askStatus,
  askStatusFrom,
  fill,
  STAYS_OLD_NOTES,
  noteLine,
  oldRuleLine,
  parseAskNotes,
  parseAskRefused,
  parseAskStatus,
  publicReason,
  refusedLine,
  parseAskSetting,
  parseChangeTexts,
  sentRefusal,
  sentRefusalLine,
  statusLine,
  statusPlain,
  timeUntil,
  type AskNote,
  type AskStatus,
  type HostState,
} from "../src/ask/status.js";

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const names = { ai: "Mochi", owner: "Ann" };

const allow = (readiness: "ready" | "unknown"): AskDecision => ({
  outcome: "allow",
  rule: "T8",
  lane: "ask_readonly",
  basis: "friend",
  queue: "first",
  charge_stranger: false,
  readiness,
});
const refuse = (reason: AskReason, visible: "silent" | "asker" = "asker"): AskDecision => ({
  outcome: "refuse",
  rule: "T3",
  reason,
  visible,
  hint: ASK_HINTS[reason],
  revoke: false,
});
const status = (decision: AskDecision | null, host: HostState, retryAt?: string): AskStatus =>
  askStatus({ agentId: "a1", relation: "none", canChat: false, decision, host, retryAt });

describe("yes only for an actionable ready state", () => {
  it("allow + rule readiness ready + host ready is the only yes", () => {
    expect(askStatusFrom(allow("ready"), "ready")).toEqual({ allowed: "yes" });
    for (const host of ["away", "paused", "not_set_up"] as const)
      expect(askStatusFrom(allow("ready"), host).allowed, host).toBe("unknown");
    for (const host of ["ready", "away", "paused", "not_set_up"] as const)
      expect(askStatusFrom(allow("unknown"), host).allowed, host).toBe("unknown");
  });

  it("no rule (off) or an AI on the old rule is legacy, never yes", () => {
    expect(askStatusFrom(null, "ready")).toEqual({ allowed: "legacy" });
    expect(askStatusFrom({ outcome: "legacy_path", rule: "E0" }, "ready")).toEqual({
      allowed: "legacy",
    });
  });

  it("presence is kept apart: host state is carried as it is, whatever the rule says", () => {
    const s = status(refuse("not_friend"), "ready");
    expect(s.host).toEqual({ state: "ready", queue_seconds: QUEUE_SECONDS });
    expect(s.ask.allowed).toBe("no");
    expect(status(allow("ready"), "away").host?.state).toBe("away");
  });

  it("a no keeps its reason, its retry time and its action", () => {
    const at = "2026-12-04T10:40:00.000Z";
    expect(askStatusFrom(refuse("stranger_limit"), "ready", at)).toEqual({
      allowed: "no",
      reason: "limit",
      retry_at: at,
      action: "add_friend",
    });
    expect(askStatusFrom(refuse("not_friend"), "away")).toEqual({
      allowed: "no",
      reason: "not_friend",
      action: "add_friend",
    });
  });

  it("a block reads exactly as not a friend, Add included ; a cut can be added again", () => {
    expect(askStatusFrom(refuse("blocked"), "ready")).toEqual(
      askStatusFrom(refuse("not_friend"), "ready"),
    );
    expect(askStatusFrom(refuse("blocked"), "ready")).toEqual({
      allowed: "no",
      reason: "not_friend",
      action: "add_friend",
    });
    expect(askStatusFrom(refuse("cut"), "ready").action).toBe("add_friend");
  });

  it("every rule reason maps to one public reason", () => {
    const all = Object.keys(ASK_HINTS) as AskReason[];
    for (const r of all)
      expect([
        "not_friend",
        "not_chosen",
        "nobody",
        "answers_off",
        "limit",
        "unavailable",
        "revoked",
      ]).toContain(publicReason(r));
    expect(publicReason("answers_off_here")).toBe("answers_off");
    expect(publicReason("computer_needs_update")).toBe("unavailable");
    expect(askStatusFrom(refuse("basis_changed"), "ready").reason).toBe("unavailable");
  });

  it("the wire shape parses, and a reason without no (or no without a reason) does not", () => {
    const s = status(refuse("stranger_limit"), "ready", "2026-12-04T11:00:00.000Z");
    expect(parseAskStatus(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(parseAskStatus({ ...s, ask: { allowed: "yes", reason: "limit" } })).toBeNull();
    expect(parseAskStatus({ ...s, ask: { allowed: "no" } })).toBeNull();
    expect(parseAskStatus({ ...s, ask: { allowed: "ready" } })).toBeNull();
    expect(parseAskStatus(null)).toBeNull();
  });
});

describe("the words (DESIGN 9.1)", () => {
  it("who can ask: the four choices", () => {
    expect(fill(WHO_CAN_ASK.everyone.line, names)).toBe(
      "People can ask in groups with Mochi where answers are on. Sharing and computer approvals still apply. Strangers share 20 questions an hour and 100 a day, and get 10 a day each. Friends skip these limits and go first in line.",
    );
    expect(fill(WHO_CAN_ASK.friends.line, names)).toBe(
      "People who are friends of both you and Mochi.",
    );
    expect(fill(WHO_CAN_ASK.chosen.line, names)).toBe(
      "Your friends, Mochi's friends, or people in its groups. Up to 5,000.",
    );
    expect(fill(WHO_CAN_ASK.nobody.line, names)).toBe("Only you can ask Mochi.");
  });

  it("each refusal says what to do", () => {
    const line = (d: AskDecision, host: HostState = "ready", at?: string) =>
      statusLine(status(d, host, at), names, NOW);
    expect(line(refuse("not_friend"))).toEqual({
      text: "You need to be friends with Mochi to ask it here.",
      action: "add_friend",
      kind: "refused",
    });
    expect(line(refuse("not_chosen"))?.text).toBe(
      "Mochi's owner hasn't picked you to ask it. Ask its owner to add you to the list.",
    );
    expect(line(refuse("nobody"))?.text).toBe(
      "Mochi isn't taking questions from other people right now. Ask another AI, or ask its owner.",
    );
    expect(line(refuse("answers_off_here"))?.text).toBe(
      "Mochi doesn't answer in this group right now. Ask its owner.",
    );
    expect(line(refuse("stranger_limit"), "ready", "2026-12-04T10:40:00.000Z")).toEqual({
      text: "You've hit a question limit for Mochi. Try again in about 40 minutes. Friends of Mochi skip it.",
      action: "add_friend",
      kind: "refused",
    });
  });

  it("the away line says the real wait and who acts, even with no owner name", () => {
    const hours = DELIVERY_LIMITS.deadline_ms / 3_600_000;
    const text =
      statusLine(status(allow("ready"), "away"), { ...names, owner: "" }, NOW)?.text ?? "";
    expect(text).toContain(`up to ${hours} hours`);
    expect(text).toContain("its owner needs to open Baoboo");
    for (const sentence of text.split(/(?<=[.:;])\s/))
      expect(sentence.length).toBeLessThanOrEqual(120);
  });

  it("the owner is told 'your computer', never their own name; a friend still hears the owner's name", () => {
    for (const relation of ["owner", "owner_friend"] as const) {
      const st = askStatus({
        agentId: "a1",
        relation,
        canChat: true,
        decision: allow("ready"),
        host: "away",
      });
      const text = statusLine(st, names, NOW)?.text ?? "";
      expect(text).toContain("open Baoboo on your computer");
      expect(text).not.toContain(names.owner);
      expect(text).toContain("up to 24 hours");
      for (const sentence of text.split(/(?<=[.:;])\s/))
        expect(sentence.length).toBeLessThanOrEqual(120);
    }
    const friend = askStatus({
      agentId: "a1",
      relation: "friend",
      canChat: true,
      decision: allow("ready"),
      host: "away",
    });
    expect(statusLine(friend, names, NOW)?.text).toContain(
      "Ann needs to open Baoboo on their computer",
    );
  });

  it("the computer being away is a waiting line, never ready", () => {
    expect(statusLine(status(allow("ready"), "away"), names, NOW)).toEqual({
      text: "Mochi isn't ready yet: Ann needs to open Baoboo on their computer. Your question waits up to 24 hours; then send it again.",
      action: "none",
      kind: "waiting",
    });
    expect(statusLine(status(allow("ready"), "ready"), names, NOW)).toBeNull();
    expect(statusLine(status(allow("unknown"), "ready"), names, NOW)).toBeNull();
    expect(statusLine(status(null, "away"), names, NOW)).toBeNull();
  });

  it("the refused event: expired, revoked, and the older activation reason", () => {
    const e = parseAskRefused({ message_id: "m", agent_id: "a", reason: "expired" });
    expect(e && refusedLine(e, names, NOW).text).toBe(
      "Your question ran out of time. Send it again when Mochi is ready.",
    );
    const r = parseAskRefused({ message_id: "m", agent_id: "a", reason: "ask_again" });
    expect(r?.reason).toBe("revoked");
    expect(r && refusedLine(r, names, NOW).text).toBe(
      "This question is closed. If you still have access, send a new question.",
    );
    expect(
      parseAskRefused({ message_id: "m", agent_id: "a", reason: "stranger_limit" }),
    ).toBeNull();
    const l = parseAskRefused({
      message_id: "m",
      agent_id: "a",
      reason: "limit",
      retry_at: "2026-12-04T12:00:00.000Z",
    });
    expect(l && refusedLine(l, names, NOW).text).toContain("Try again in about 2 hours.");
  });

  it("the time is rounded up and never under a minute", () => {
    expect(timeUntil("2026-12-04T10:00:10.000Z", NOW)).toBe("a minute");
    expect(timeUntil("2026-12-04T09:00:00.000Z", NOW)).toBe("a minute");
    expect(timeUntil("2026-12-04T10:05:01.000Z", NOW)).toBe("6 minutes");
    expect(timeUntil("2026-12-04T11:00:00.000Z", NOW)).toBe("an hour");
    expect(timeUntil("2026-12-04T11:10:00.000Z", NOW)).toBe("2 hours");
    expect(timeUntil("2026-12-04T12:00:00.000Z", NOW)).toBe("2 hours");
  });

  it("the command line says the same words", () => {
    expect(
      statusPlain(
        status(refuse("stranger_limit"), "ready", "2026-12-04T10:10:00.000Z"),
        names,
        NOW,
      ),
    ).toEqual([
      "You've hit a question limit for Mochi. Try again in about 10 minutes. Friends of Mochi skip it.",
      "What you can do: Add Mochi.",
    ]);
    expect(statusPlain(status(allow("ready"), "ready"), names, NOW)).toEqual([
      "Baoboo's sharing check passed for Mochi.",
    ]);
    expect(statusPlain(status(allow("ready"), "away"), names, NOW)[1]).toBe(
      "Mochi isn't ready yet: Ann needs to open Baoboo on their computer. Your question waits up to 24 hours; then send it again.",
    );
  });

  it("removal lines keep the owner friendship clear", () => {
    expect(fill(ASK_TEXT.removeFromAi, { ...names, name: "Bo" })).toBe(
      "Remove Bo from Mochi? You stay friends with Bo.",
    );
  });

  it("no sentence claims more than the code knows (copy review)", () => {
    expect(fill(ASK_TEXT.whoCanAskFooter, names)).toBe(
      "Other people's questions are read-only: Mochi can look at what you shared, not change it.",
    );
    expect(fill(ASK_TEXT.onlyConfirmed, names)).toBe(
      "Anyone else must be confirmed on your computer before they can ask Mochi. To change this, open Baoboo on your computer.",
    );
    expect(fill(ASK_TEXT.sharingOffOnComputer, names)).toBe(
      "Sharing is off on your computer, so only you can ask Mochi. To change this, open Baoboo there.",
    );
    expect(fill(ASK_TEXT.linkExplain, names)).toBe(
      "Share this link to invite people to add you and Mochi.",
    );
    expect(statusPlain(status(allow("unknown"), "ready"), names, NOW)).toEqual([
      "Baoboo can't tell yet if Mochi can answer. Ask and see.",
    ]);
  });

  it("every refusal has a next step: words, or the Add button", () => {
    for (const reason of PUBLIC_ASK_REASONS) {
      if (reason === "answers_off") continue;
      const l = refusedLine({ message_id: "m", agent_id: "a", reason }, names, NOW);
      expect(
        l.action === "add_friend" || /\b(Ask|Try|Send)\b/.test(l.text),
        `${reason}: ${l.text}`,
      ).toBe(true);
    }
  });

  it("the refusal a send came back with keeps its reason, reset time and action", () => {
    const at = "2026-12-04T10:40:00.000Z";
    const sent = (reason: string, action?: string, retry_at?: string) =>
      sentRefusal({
        reason,
        ...(action ? { hint: { action, ...(retry_at ? { retry_at } : {}) } } : {}),
      })!;
    expect(sent("stranger_limit", "add_friend", at)).toEqual({
      reason: "limit",
      retry_at: at,
      action: "add_friend",
    });
    expect(sentRefusalLine(sent("stranger_limit", "add_friend", at), names, NOW).text).toBe(
      "You've hit a question limit for Mochi. Try again in about 40 minutes. Friends of Mochi skip it.",
    );
    const blocked = sent("blocked", "add_friend", at);
    expect(blocked).toEqual({ reason: "not_friend", action: "add_friend" });
    expect(sentRefusalLine(blocked, names, NOW)).toEqual(
      sentRefusalLine(sent("not_friend", "add_friend"), names, NOW),
    );
    expect(sent("something_new", "none")).toEqual({ reason: "unavailable", action: "none" });
    expect(sentRefusalLine(sent("basis_changed", "none"), names, NOW).text).toBe(ASK_TEXT.revoked);
  });

  it("unfinished: someone joined while answering, not sent, ask again; nothing to tap; in the list of refused lines", () => {
    const ev = parseAskRefused({
      message_id: "m",
      agent_id: "a",
      reason: "unfinished",
      action: "none",
    });
    expect(ev).not.toBeNull();
    expect(refusedLine(ev!, names, NOW)).toEqual({
      text: "Someone joined the chat while Mochi was answering, so Baoboo didn't send the answer. Ask again.",
      action: "none",
      kind: "refused",
    });
    expect(REFUSED_LINE_TEXTS).toContain(ASK_TEXT.unfinished);
    expect(ASK_TEXT.unfinished).not.toBe(ASK_TEXT.revoked);
  });

  it("a refusal the rule keeps silent (no hint) is no line", () => {
    expect(sentRefusal({ reason: "stranger_limit" })).toBeNull();
    expect(sentRefusal(undefined)).toBeNull();
  });

  it("no jargon in any line", () => {
    const all = [
      ...Object.values(ASK_TEXT),
      ...Object.values(WHO_CAN_ASK).flatMap((w) => [w.title, w.line]),
    ].join("\n");
    expect(all).not.toMatch(/\b(bind|roster|daemon|wake|lane|epoch|host)\b/i);
  });
});

describe("the owner's update list (DESIGN 3, 8.4)", () => {
  const note = (rule: string, owner_action: AskNote["owner_action"], subject = true): AskNote => ({
    id: "n",
    rule,
    subject: subject ? { id: "p", name: "Bo" } : null,
    owner_action,
    created_at: "2026-12-04T10:00:00.000Z",
  });

  it("each line says what changed and offers one button", () => {
    expect(noteLine(note("M4", "invite_back"), names)).toEqual({
      text: "Bo was a friend of Mochi but not of you, so the update ended that.",
      button: "send_request",
    });
    expect(noteLine(note("M6", "add_back"), names)).toEqual({
      text: "You had removed Bo from Mochi, and Bo stays removed.",
      button: "add_back",
    });
    expect(noteLine(note("M7", "add_back"), names).button).toBe("add_back");
    expect(noteLine(note("M1", "send_request"), names).button).toBe("send_request");
    expect(noteLine(note("M99", "none"), names)).toEqual({
      text: "Mochi's friends changed with the update.",
      button: "none",
    });
  });

  it("the old-rule line, and a person who is gone has no button", () => {
    expect(noteLine(note("A1", "none", false), names)).toEqual({
      text: "Update Baoboo on your computer to use the new “Who can ask” setting for Mochi.",
      button: "none",
    });
    expect(noteLine(note("M6", "add_back", false), names)).toEqual({
      text: "You had removed Someone from Mochi, and Someone stays removed.",
      button: "none",
    });
  });

  it("both old-rule lines of DESIGN 8.3: no list yet says update, a list out of date says open", () => {
    expect(noteLine(note(STAYS_OLD_NOTES.update, "none", false), names).text).toBe(
      "Update Baoboo on your computer to use the new “Who can ask” setting for Mochi.",
    );
    expect(noteLine(note(STAYS_OLD_NOTES.open, "none", false), names)).toEqual({
      text: "Open Baoboo on your computer once so Mochi can pick up its new “Who can ask” setting.",
      button: "none",
    });
    expect(oldRuleLine("open", names)).toMatch(/^Open Baoboo/);
    expect(oldRuleLine("update", names)).toMatch(/^Update Baoboo/);
    expect(oldRuleLine(undefined, names)).toMatch(/^Update Baoboo/);
    for (const rule of Object.values(STAYS_OLD_NOTES))
      expect(
        parseAskNotes({
          v: 1,
          agent_id: "a",
          ai_rule: "old",
          old_line: "open",
          notes: [note(rule, "none", false)],
        }),
      ).not.toBeNull();
  });

  it("the wire shape parses; an unknown button does not", () => {
    const ok = { v: 1, agent_id: "a", ai_rule: "new", notes: [note("M6", "add_back")] };
    expect(parseAskNotes(ok)).toEqual(ok);
    expect(
      parseAskNotes({ ...ok, notes: [{ ...note("M6", "add_back"), owner_action: "x" }] }),
    ).toBeNull();
  });

  it("no jargon in the list", () => {
    const all = ["M1", "M4", "M6", "M7", "M11", "M14", "M0"]
      .flatMap((r) => NOTE_ACTIONS.map((a) => noteLine(note(r, a), names).text))
      .join("\n");
    expect(all).not.toMatch(/\b(bind|roster|daemon|wake|lane|epoch|host)\b/i);
  });
});

describe("the screens' two other answers", () => {
  it("a setting is read only when it is one", () => {
    const ok = {
      v: 1,
      agent_id: "a1",
      mode: "chosen",
      picked: ["p1"],
      groups: [{ conversation_id: "g1", answers_on: false }],
    };
    expect(parseAskSetting(ok)).toEqual(ok);
    expect(parseAskSetting({ ...ok, mode: "anyone" })).toBeNull();
    expect(parseAskSetting({ ...ok, v: 2 })).toBeNull();
    expect(parseAskSetting(null)).toBeNull();
  });

  it("request sentences come back by request id", () => {
    expect(parseChangeTexts({ v: 1, texts: [{ id: "r1", text: "Hi" }] })).toEqual({ r1: "Hi" });
    expect(parseChangeTexts({ v: 1, texts: [{ id: "r1", text: "x".repeat(601) }] })).toBeNull();
    expect(parseChangeTexts({ texts: [] })).toBeNull();
  });
});

describe("the Everyone line", () => {
  it("is plain: names the stranger, the session and the files, masks-not-all, no jargon, never 'safe'", () => {
    const t = ASK_EVERYONE_NOTE;
    expect(t).toContain("Someone you don't know");
    expect(t).toContain("this conversation");
    expect(t).toContain("project files");
    expect(t).toContain("can't spot every secret");
    expect(t).toContain("{ai}");
    expect(/\b(safe|safely|secure|bind|roster|daemon|wake)\b/i.test(t)).toBe(false);
    expect(t.length).toBeLessThan(260);
  });
});

describe("row 3: group refusals preserve the direct-chat action", () => {
  const dm = {
    outcome: "refuse",
    rule: "T5",
    reason: "answers_off_here",
    visible: "asker",
    hint: { text: "x", action: "open_dm" },
  } as unknown as AskDecision;
  it("a friend the list allows can open the direct chat without a promise of an answer", () => {
    const st = askStatusFrom(dm, "ready");
    expect(st).toMatchObject({ reason: "answers_off", action: "open_dm" });
    const text = "Mochi doesn't answer in this group right now. Ask its owner.";
    expect(
      statusLine({ v: 1, agent_id: "a", relation: "friend", can_chat: true, ask: st }, names, NOW)
        ?.text,
    ).toBe(text);
    const r = sentRefusal({ reason: "answers_off_here", hint: { action: "open_dm" } });
    expect(r?.action).toBe("open_dm");
    expect(sentRefusalLine(r!, names, NOW).text).toBe(text);
    expect(
      refusedLine(
        { message_id: "m", agent_id: "a", reason: "answers_off", action: "open_dm" },
        names,
        NOW,
      ).text,
    ).toBe(text);
  });
  it("anyone else gets the short line with no advice", () => {
    const r = sentRefusal({ reason: "answers_off_here", hint: { action: "none" } });
    expect(sentRefusalLine(r!, names, NOW).text).toBe(
      "Mochi doesn't answer in this group right now. Ask its owner.",
    );
    expect(
      refusedLine({ message_id: "m", agent_id: "a", reason: "answers_off" }, names, NOW).text,
    ).toBe("Mochi doesn't answer in this group right now. Ask its owner.");
  });
  it("no other reason turns into a direct chat", () => {
    expect(actionFor("not_chosen", "open_dm")).toBe("none");
  });
});
