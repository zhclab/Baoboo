// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  OUT_OF_CHAIN_KINDS,
  TRANSCRIPT_KINDS_OBSERVED,
  recordNonConformance,
} from "../src/session-bind/conformance.js";
import { TRAILING_RECORD_TYPES } from "../src/session-bind/turns.js";

const closer = {
  parentUuid: "p",
  isSidechain: false,
  type: "assistant",
  uuid: "u",
  timestamp: "2026-12-17T20:02:34.770Z",
  isApiErrorMessage: false,
  closesQuietTurn: true,
  madeBy: "other",
  userType: "external",
  entrypoint: "cli",
  sessionId: "s",
  version: "2.1.352",
  dataFlowOn: true,
  cwd: "/tmp/x",
  message: {
    id: "msg_quiet_b05a7854-0391-4b28-a301-bcaa58cdde9f",
    container: null,
    model: "<synthetic>",
    role: "assistant",
    stop_reason: "end_turn",
    stop_sequence: "",
    type: "message",
    content: [{ type: "text", text: "No response requested.", citations: null }],
  },
};

describe("an assistant record Claude Code writes itself has no requestId", () => {
  it("the 2.1.352 quiet-turn closer conforms", () => {
    expect(recordNonConformance(closer)).toBeNull();
  });

  it("an API-made assistant record still needs its requestId", () => {
    const apiMade = { ...closer, message: { ...closer.message, model: "claude-x" } };
    expect(recordNonConformance(apiMade)).toMatch(/requestId/);
    expect(recordNonConformance({ ...apiMade, requestId: "req_1" })).toBeNull();
  });

  it("a synthetic record with a requestId of the wrong type is still refused", () => {
    expect(recordNonConformance({ ...closer, requestId: 7 })).toMatch(/requestId/);
  });
});

describe("2.1.352's out-of-chain notes of a started and a declined tool call", () => {
  for (const kind of ["call-started", "declined-call"]) {
    it(`${kind} is recorded, out of the chain and trailing; with a uuid it is refused`, () => {
      expect(TRANSCRIPT_KINDS_OBSERVED.has(kind)).toBe(true);
      expect(OUT_OF_CHAIN_KINDS.has(kind)).toBe(true);
      expect(TRAILING_RECORD_TYPES.has(kind)).toBe(true);
      expect(recordNonConformance({ type: kind, sessionId: "s", timestamp: "t" })).toBeNull();
      expect(recordNonConformance({ type: kind, uuid: "x" })).toMatch(/uuid/);
    });
  }
});
