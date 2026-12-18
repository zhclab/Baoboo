// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ASK_CANCEL_EVENT,
  ASK_ID_GATE_DEVICE_CAPABILITY,
  ASK_RULE_DEVICE_CAPABILITY,
  ASK_TICKET_HEADER,
  AskTicketSchema,
  PERSON_CUT_EVENT,
  PersonCutPayloadSchema,
  ticketFromHeader,
} from "../src/ask/wire.js";
import { SessionClaimWakeResponseSchema } from "../src/session/claim.js";

const NONCE = "abcdefghijklmnopqrstuvwxyzAB-_09";
const ID = "0190a6d2-7b1c-7c3d-8e4f-0123456789ab";

describe("ask wire", () => {
  it("names the capability, the header and the two events", () => {
    expect(ASK_RULE_DEVICE_CAPABILITY).toBe("askrule.v1");
    expect(ASK_ID_GATE_DEVICE_CAPABILITY).toBe("idgate.v1");
    expect(ASK_TICKET_HEADER).toBe("baoboo-ask-ticket");
    expect(ASK_CANCEL_EVENT).toBe("wake.cancelled");
    expect(PERSON_CUT_EVENT).toBe("person.cut");
  });

  it("a ticket is exactly 32 base64url characters and nothing else", () => {
    expect(AskTicketSchema.safeParse({ nonce: NONCE }).success).toBe(true);
    expect(AskTicketSchema.safeParse({ nonce: NONCE.slice(1) }).success).toBe(false);
    expect(AskTicketSchema.safeParse({ nonce: NONCE + "a" }).success).toBe(false);
    expect(AskTicketSchema.safeParse({ nonce: NONCE.replace("A", "+") }).success).toBe(false);
    expect(AskTicketSchema.safeParse({ nonce: NONCE, question: "x" }).success).toBe(false);
  });

  it("the header reads a well-formed nonce only", () => {
    expect(ticketFromHeader(NONCE)).toBe(NONCE);
    expect(ticketFromHeader(` ${NONCE} `)).toBe(NONCE);
    expect(ticketFromHeader(undefined)).toBeNull();
    expect(ticketFromHeader([NONCE])).toBeNull();
    expect(ticketFromHeader("short")).toBeNull();
  });

  it("the claim carries the ticket; a claim without one still parses (older server)", () => {
    const base = SessionClaimWakeResponseSchema.shape;
    expect(base.ask_ticket).toBeDefined();
    expect(base.ask_ticket.safeParse({ nonce: NONCE }).success).toBe(true);
    expect(base.ask_ticket.safeParse(undefined).success).toBe(true);
    expect(base.ask_ticket.safeParse({ nonce: "x" }).success).toBe(false);
  });

  it("person.cut names one person and a generation of at least 1", () => {
    expect(PersonCutPayloadSchema.safeParse({ actor_id: ID, cut_gen: 1 }).success).toBe(true);
    expect(PersonCutPayloadSchema.safeParse({ actor_id: ID, cut_gen: 0 }).success).toBe(false);
    expect(PersonCutPayloadSchema.safeParse({ actor_id: "nope", cut_gen: 2 }).success).toBe(false);
    expect(PersonCutPayloadSchema.safeParse({ actor_id: ID, cut_gen: 2, ai: ID }).success).toBe(
      false,
    );
  });
});
