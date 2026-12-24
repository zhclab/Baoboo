// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { chooseAgent } from "../src/commands/bind.js";
import { AmbiguousPublicAiError, ConfigSchema } from "../src/core/config.js";

const other = {
  handle: "57389126",
  actor_id: "11111111-1111-7111-8111-111111111111",
  device_id: "21111111-1111-7111-8111-111111111111",
};
const intended = {
  handle: "48273915",
  actor_id: "12222222-2222-7222-8222-222222222222",
  device_id: "22222222-2222-7222-8222-222222222222",
};

describe("selecting a paired AI with the ordinary share command", () => {
  it("uses the complete short public Baoboo ID printed by the app", () => {
    const cfg = ConfigSchema.parse({ agents: [other, intended] });
    for (const id of [intended.handle, "4827 3915"]) {
      expect(chooseAgent(cfg, id, {}, "share")).toBe(cfg.agents[1]);
    }
    expect(chooseAgent(cfg, intended.actor_id, {}, "share")).toBe(cfg.agents[1]);
  });

  it("never falls back to an actor ID for a public Baoboo ID", () => {
    const malformed = { ...other, actor_id: intended.handle };
    const cfg = ConfigSchema.parse({ agents: [malformed, intended] });
    expect(chooseAgent(cfg, intended.handle, {}, "share")).toBe(cfg.agents[1]);
    const missing = ConfigSchema.parse({ agents: [malformed] });
    expect(() => chooseAgent(missing, intended.handle, {}, "share")).toThrow(
      /No AI with the Baoboo ID 48273915 is connected on this computer/,
    );
  });

  it("refuses an ambiguous public Baoboo ID rather than choosing whichever AI came first", () => {
    const duplicate = { ...other, handle: intended.handle };
    for (const agents of [
      [duplicate, intended],
      [intended, duplicate],
    ]) {
      const cfg = ConfigSchema.parse({ agents });
      let refused: unknown;
      try {
        chooseAgent(cfg, intended.handle, {}, "share");
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(AmbiguousPublicAiError);
      if (!(refused instanceof AmbiguousPublicAiError)) throw new Error("expected refusal");
      expect(refused.localCliMessage(false)).toBe(
        "More than one AI connected on this computer has that Baoboo ID. Baoboo did not choose an AI. To see which AIs are connected here, run:\n  baoboo ai list --json\nIt shows each one's full ID (actor_id); use that instead. If you cannot tell them apart, ask for help before removing a connection.",
      );
      expect(refused.localCliMessage(true).split("\n").slice(1)).toEqual(
        agents.map(({ actor_id }) => `  ${actor_id}`),
      );
      for (const agent of agents) {
        expect(chooseAgent(cfg, agent.actor_id, {}, "share").device_id).toBe(agent.device_id);
        expect(refused.message).not.toContain(agent.actor_id);
        expect(JSON.stringify(refused)).not.toContain(agent.actor_id);
      }
    }
  });

  it("gives no full selector when the configured IDs cannot safely disambiguate both rows", () => {
    for (const actor_id of ["not-an-id", intended.actor_id]) {
      const otherMatch = { ...other, handle: intended.handle, actor_id };
      const cfg = ConfigSchema.parse({ agents: [otherMatch, intended] });
      let refused: unknown;
      try {
        chooseAgent(cfg, intended.handle, {}, "share");
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(AmbiguousPublicAiError);
      if (!(refused instanceof AmbiguousPublicAiError)) throw new Error("expected refusal");
      expect(refused.localCliMessage(true)).toBe(refused.localCliMessage(false));
      expect(JSON.stringify(refused)).not.toContain(intended.actor_id);
    }
  });
});
