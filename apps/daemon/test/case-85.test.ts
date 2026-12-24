// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { INTERNAL_ERROR_TEXT, errorResult } from "../src/mcp/server.js";
import { describeMode } from "../src/session-bind/modes.js";
import { refusalText } from "../src/team/text.js";
import { deliverySentence } from "../src/mcp/delivery-text.js";
import { RESEND_DESCRIPTION } from "../src/mcp/tools/resend.js";
import { switchSentence } from "../src/core/identity.js";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("AI-facing text rows", () => {
  it("an internal error is one fixed sentence, not the raw error", () => {
    expect(INTERNAL_ERROR_TEXT).toMatch(/could not complete this tool call/);
    expect(INTERNAL_ERROR_TEXT).toMatch(/check the chat before retrying/);
  });
  it("describeMode names the saved setting and says each request keeps Baoboo's limits", () => {
    for (const m of ["default", "acceptEdits", "auto", "bypassPermissions"]) {
      const s = describeMode(m);
      expect(s).toMatch(/^Saved setting: /);
      expect(s).toContain("Each request still follows Baoboo's access and run limits.");
      expect(s).not.toMatch(/admitted person/);
    }
  });
  it("team refusals speak of the owner's My team and tell what to do", () => {
    expect(refusalText("session_not_clean")).toContain("owner's My team");
    expect(refusalText("daily_limit")).toContain("100 hand-overs in the last 24 hours");
    expect(refusalText("too_long")).toContain("UTF-16 code units");
  });
  it("conversation_closed says what Baoboo did and that the AI may have seen it", () => {
    const s = deliverySentence({ state: "canceled", reason: "conversation_closed" }, "Aria");
    expect(s).toBe(
      "Baoboo canceled further work for Aria because the chat closed or Aria left it. Aria may already have seen the request. Check the chat before retrying.",
    );
  });
  it("resend description: Baoboo decides, 3 resends, check the chat first", () => {
    expect(RESEND_DESCRIPTION).toContain("up to 3 resends per message and AI");
    expect(RESEND_DESCRIPTION).toContain("Check the chat first");
    expect(RESEND_DESCRIPTION).not.toContain("in plain words");
  });
  it("the switch sentence tells the owner what they can do, not the AI", () => {
    expect(switchSentence({ handle: "11112222" })).toContain("they can ask you to share it");
  });
  it("bind tools: the audited sentences are in the source", () => {
    const b = src("session-bind/bind-tools.ts");
    for (const t of [
      "This requests Stop sharing. Existing access rules still apply until the owner confirms",
      "No share request is waiting. If the owner asks to share, use im_bind_session.",
      "Show saved sharing status: the AI's app, folder, permission snapshot and deliveries in flight.",
      "No connected AI matches that ID. Check the Baoboo ID with the owner.",
      "Explain why Baoboo could not identify this conversation as a connected AI",
      "Call only at the owner's request",
      "For a request waiting on local approval, use the Allow window",
      "If the owner asks to share as this AI",
    ])
      expect(b).toContain(t);
    expect(b).not.toContain("This only ASKS");
  });
  it("the system source note is the same wording as the server's", () => {
    expect(src("mcp/origin.ts")).toContain("This is an automatic Baoboo notice in");
  });
  it("an unexpected error never shows the model the raw error (behavioural pin)", () => {
    const r = JSON.stringify(errorResult(new Error("SECRET-DETAIL ECONNRESET")));
    expect(r).toContain("could not complete this tool call");
    expect(r).not.toContain("SECRET");
    expect(r).not.toContain("ECONNRESET");
  });
  it("the daemon says the same as the server for the same states", () => {
    const u = deliverySentence({ state: "outcome_unknown", reason: null }, "Aria");
    expect(u).toContain("Check the chat before resending");
    expect(u).not.toContain("You can resend it");
    for (const r of [null, "zzz"])
      expect(deliverySentence({ state: "canceled", reason: r }, "Aria")).toBe(
        "Baoboo canceled further work for Aria. Aria may already have seen the request. Check the chat before trying again.",
      );
  });
  it("the daily limit is a rolling 24 hours, never 'today' or 'tomorrow'", () => {
    const s = refusalText("daily_limit");
    expect(s).not.toMatch(/today|tomorrow/);
  });
});
