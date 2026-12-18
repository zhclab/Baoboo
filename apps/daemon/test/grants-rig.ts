// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { v7 as uuidv7 } from "uuid";
import { generateDeviceKey, type DeviceKey } from "../src/core/keys.js";
import {
  approveProposal,
  scriptedApprovalChannel,
  type ApprovalChannel,
} from "../src/session-bind/grants-approve.js";
import type { ApprovalCard, CardHints } from "../src/session-bind/grants-content.js";
import {
  proposeAddAtAsk,
  proposeChange,
  type Installation,
  type Person,
} from "../src/session-bind/grants-propose.js";
import {
  fileAnchorPlace,
  GrantStore,
  type FaultHook,
  type GrantStoreOptions,
} from "../src/session-bind/grants-store.js";
import type { HostLevels } from "@baoboo/protocol";

export const ALL_SUPPORTED: HostLevels = {
  ask: { state: "supported" },
  sandbox: { state: "supported" },
  codrive: { state: "supported" },
};

export const person = (name: string, digits: string): Person => ({
  actor_id: uuidv7(),
  baoboo_id: digits,
  name,
});

export interface GrantRig {
  root: string;
  dir: string;
  keyDir: string;
  outer: string;
  project: string;
  device: DeviceKey;
  db: Database.Database;
  inst: Installation;
  shown: ApprovalCard[];
  answer: { allow: boolean };
  hints: CardHints;
  store(faults?: FaultHook): GrantStore;
  storeWith(o: Partial<GrantStoreOptions>): GrantStore;
  channel: ApprovalChannel;
  add(people: Person[], o?: { conversation_id?: string; store?: GrantStore }): Promise<string>;
  change(
    grantee: string,
    c: Parameters<typeof proposeChange>[3],
    o?: { store?: GrantStore },
  ): Promise<string>;
  cleanup(): void;
}

export function makeGrantRig(): GrantRig {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-grants-")));
  const dir = path.join(root, "agent", "grants");
  const keyDir = path.join(root, "agent");
  const outer = path.join(root, "state", "policy-anchor", "ai.0000");
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  const device = generateDeviceKey().key;
  const db = new Database(":memory:");
  const ai = uuidv7();
  const dev = uuidv7();
  const owner = uuidv7();
  const inst: Installation = {
    ai_id: ai,
    device_id: dev,
    owner_id: owner,
    source: { host: "claude-code", native_session_id: "sess-0001-abcd", project_dir: project },
    project_dir: project,
  };
  const shown: ApprovalCard[] = [];
  const answer = { allow: true };
  const hints: CardHints = { ai_name: "Pip", owner_name: "Zoe", owner_baoboo_id: "11112222" };
  const mk = (faults?: FaultHook, extra: Partial<GrantStoreOptions> = {}) =>
    new GrantStore({
      dir,
      identity: { ai_id: ai, device_id: dev, device_public_key: device.publicKeyB64 },
      anchors: [
        fileAnchorPlace(path.join(dir, "policy.anchor"), "folder"),
        fileAnchorPlace(outer, "outer"),
      ],
      db,
      deviceKey: device,
      keyDir,
      ...(faults ? { faults } : {}),
      ...extra,
    });
  const channel = scriptedApprovalChannel({ answer: () => answer.allow, shown });
  const run = async (store: GrantStore, proposal: ReturnType<typeof proposeChange>) => {
    const r = await approveProposal({ store, proposal, channel, deviceKey: device, keyDir, hints });
    return r.result === "failed" ? `failed:${r.reason}` : r.result;
  };
  return {
    root,
    dir,
    keyDir,
    outer,
    project,
    device,
    db,
    inst,
    shown,
    answer,
    hints,
    store: (f) => mk(f),
    storeWith: (o) => mk(undefined, o),
    channel,
    async add(people, o = {}) {
      const s = o.store ?? mk();
      const p = proposeAddAtAsk(
        s.read(),
        inst,
        people,
        o.conversation_id ? { conversation_id: o.conversation_id } : {},
      );
      if (!p) return "nothing";
      return run(s, p);
    },
    async change(grantee, c, o = {}) {
      const s = o.store ?? mk();
      return run(s, proposeChange(s.read(), inst, grantee, c));
    },
    cleanup() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
