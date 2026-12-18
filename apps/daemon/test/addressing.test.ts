// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { attestationFor } from "../src/session-bind/grants-audience.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { proposeAddAtAsk } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const GROUP = uuidv7();
const AI = uuidv7();
const CARRIER = uuidv7();
let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

const FORMS = {
  name: { mentions: [AI], mentionAll: false, wakeReason: "mention" },
  all: { mentions: [] as string[], mentionAll: true, wakeReason: "mention" },
  default_ai: { mentions: [] as string[], mentionAll: false, wakeReason: "default_responder" },
} as const;

function forms(sender: { id: string; type: "human" | "agent" }, origin?: string) {
  const out: Record<string, boolean> = {};
  for (const [k, f] of Object.entries(FORMS)) {
    const audience = attestationFor({
      aiId: AI,
      relation: sender.type === "agent" ? "friend_agent" : "friend",
      ...f,
      host: "claude-code",
      nativeSessionId: rig.inst.source!.native_session_id,
    });
    out[k] = evaluateGrant(store, {
      sender,
      ...(origin ? { origin_human_id: origin } : {}),
      conversation_id: GROUP,
      conversation_type: "group",
      project_dir: rig.project,
      host_levels: ALL_SUPPORTED,
      audience,
    }).ok;
  }
  return out;
}

describe("RARULE: the person row reads the one rule with the sender's type", () => {
  it("a person with a person row: by name, @all and as the default AI", async () => {
    const p = person("Ann", "12345678");
    const r = await approveProposal({
      store,
      proposal: proposeAddAtAsk(store.read(), rig.inst, [p])!,
      channel: rig.channel,
      deviceKey: rig.device,
      keyDir: rig.keyDir,
      hints: rig.hints,
    });
    expect(r.result).toBe("allowed");
    expect(forms({ id: p.actor_id, type: "human" })).toEqual({
      name: true,
      all: true,
      default_ai: true,
    });
  });
  it("an AI carrying that person: by name and by @all, never as the default AI", async () => {
    const p = person("Ann", "12345678");
    const r = await approveProposal({
      store,
      proposal: proposeAddAtAsk(store.read(), rig.inst, [p])!,
      channel: rig.channel,
      deviceKey: rig.device,
      keyDir: rig.keyDir,
      hints: rig.hints,
    });
    expect(r.result).toBe("allowed");
    expect(forms({ id: CARRIER, type: "agent" }, p.actor_id)).toEqual({
      name: true,
      all: true,
      default_ai: false,
    });
  });
});
