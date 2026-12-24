// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../src/core/store.js";
import { BindStore } from "../src/session-bind/bind-store.js";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

const NONE = "no message text:";
const CHAT_DROP = "removed with its chat (store.dropConversation)";

const RULES: Record<string, string> = {
  messages: `${CHAT_DROP}; recall, revoke and an erased sender rewrite it`,
  events: `${CHAT_DROP}; goes with the inbox retention; revoke, edit and erase scrub it`,
  conversations: CHAT_DROP,
  wake_runs: "the error text is cleared with its chat",
  bind_held: "scrubbed when the reply ends (held-erase.ts); removed with its chat",
  bind_relay: "replaced or emptied once dealt with; emptied after a day if no session took it",
  kv: "answers and posts waiting for the server (reply_outbox, bind.pending_posts, wake.pending_done) are kept a day",

  baoboo_lock_probe: `${NONE} empty`,
  bind_delivery: `${NONE} ids, states and folders`,
  bind_nonce: `${NONE} one-time tags`,
  born: `${NONE} session ids`,
  grant_audit: `${NONE} the owner's append-only record of sharing changes`,
  handover: `${NONE} ids and counts`,
  owner_perm_used: `${NONE} request ids`,
  owner_turn_used: `${NONE} ids`,
  permission_map: `${NONE} request ids`,
  received_files: `${NONE} paths; a recall removes the saved copy`,
  roster_audit: `${NONE} the owner's append-only record of friend list changes`,
  runtime: `${NONE} ids and times`,
  sandbox_copy: `${NONE} ids and commit hashes`,
  sessions: `${NONE} session ids`,
  taint: `${NONE} session ids and a reason code`,
  task: `${NONE} ids, numbers and a reason code`,
  task_admission: `${NONE} ids and counts`,
  task_changes: `${NONE} the owner's record of a file change (files, and who asked for it)`,
  task_fork: `${NONE} ids`,
  team_handover_witness: `${NONE} ids and times`,
  team_session_taint: `${NONE} session ids and a reason code`,
  usage_outbox: `${NONE} usage numbers`,
  wake_files: `${NONE} paths a run changed`,
};

function tablesInSource(): string[] {
  const names = new Set<string>();
  for (const f of fs.readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!f.endsWith(".ts")) continue;
    const text = fs.readFileSync(path.join(SRC, f), "utf8");
    for (const m of text.matchAll(
      /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/g,
    ))
      names.add(m[1]!);
  }
  return [...names].sort();
}

describe("what removes message text from each table on the computer", () => {
  it("has a rule for every table", () => {
    expect(tablesInSource()).toEqual(Object.keys(RULES).sort());
  });
});

describe("a relayed message no session ever took", () => {
  let dir: string;
  let store: Store;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "erase2-"));
    store = new Store(path.join(dir, "store.db"));
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rows = () =>
    store.db.prepare("SELECT id, state, text FROM bind_relay ORDER BY id").all() as Array<{
      id: string;
      state: string;
      text: string;
    }>;
  const age = (id: string, hours: number) =>
    store.db
      .prepare("UPDATE bind_relay SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - hours * 3_600_000).toISOString(), id);

  it("loses its text after a day, waiting or half written", () => {
    const bs = new BindStore(store);
    bs.relayPut("a-waiting", "s1", "MARK waiting");
    bs.relayPut("b-writing", "s1", "MARK writing");
    bs.relayPut("c-recent", "s1", "recent");
    expect(bs.relayClaim("b-writing")).toBe(true);
    age("a-waiting", 25);
    age("b-writing", 25);
    age("c-recent", 23);

    new BindStore(store);

    expect(rows()).toEqual([
      { id: "a-waiting", state: "abandoned", text: "" },
      { id: "b-writing", state: "abandoned", text: "" },
      { id: "c-recent", state: "pending", text: "recent" },
    ]);
  });
});
